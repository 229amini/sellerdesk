"""The poll loop: turns API state into alerts and keeps the dashboard snapshot fresh."""

from __future__ import annotations

import json
import logging
import os
import queue
import threading
import time
from dataclasses import replace

from .channels import DONE_PREFIX, Alert, Channel
from .config import Settings
from .deadline import Stage, format_remaining, repeat_interval, stage_for
from .eldorado import Order

log = logging.getLogger("sellerdesk")

# The order polls already cover these two, so the notification feed skips them.
COVERED_EVENTS = {"OrderCreated", "OrderDisputed"}
# The kinds of alert a person can switch on or off, and the ones that start off.
ALERT_KINDS = ("order", "deadline", "handover", "dispute", "boosting", "news", "connection", "other")
DEFAULT_OFF = ("boosting", "news", "connection", "other")
# A hand-over alarm's ack id: the order's own id is taken by its new-order alarm on the Windows app.
HANDOVER_PREFIX = "h-"
HANDOVER_HEADLINE = "Hand over"
HANDOVER_KEEP = 86400   # an order Delivered longer ago than this never rings
# The Windows widget's tick publishes "done-<order id>" on the ack topic: the same as Done in the dashboard.
HANDOVER_RESEND = 3600   # a list that isn't empty goes out again this often, so a PC started later finds it
HANDOVER_MAX_BYTES = 3500   # ntfy turns a message over 4096 bytes into an attachment
# Channels that forward to another alert app, which has its own switches, get every alert.
FORWARDERS = {"webhook"}


def alert_kind(alert: Alert) -> str | None:
    """Which switchable kind an alert is. None for the one alert that must always get through: SellerDesk
    took the account offline, which only the person can undo."""
    if alert.kind == "order" and alert.headline == HANDOVER_HEADLINE:
        return "handover"
    if alert.kind == "order":
        return "order" if (alert.headline or alert.title).startswith("New order") else "deadline"
    if alert.kind == "dispute":
        return "dispute"
    if alert.kind == "system":
        return None if alert.title == "SellerDesk took you offline" else "connection"
    event = alert.event or ""
    if "Dispute" in event:
        return "dispute"
    if event == "Custom":
        return "news"
    if event.startswith("Boosting"):
        return "boosting"
    return "other"


def clean_prefs(raw) -> dict:
    """The alert switches as the desktop app sends them. Raises ValueError with a message for the app."""
    if not isinstance(raw, dict):
        raise ValueError("send a JSON object")
    paused = raw.get("paused", False)
    off = raw.get("off", list(DEFAULT_OFF))
    if not isinstance(paused, bool):
        raise ValueError("paused must be true or false")
    if not isinstance(off, list) or any(kind not in ALERT_KINDS for kind in off):
        raise ValueError("off must list kinds from: " + ", ".join(ALERT_KINDS))
    return {"paused": paused, "off": sorted(set(off))}
SALES_REFRESH_SECONDS = 300
DAY = 86400


def load_state(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as file:
            state = json.load(file)
        return state if isinstance(state, dict) else {}
    except FileNotFoundError:
        return {}
    except ValueError:
        # A damaged file (power cut, full disk) must not keep the alarm from starting: set it aside, start fresh.
        aside = f"{path}.bad-{int(time.time())}"
        try:
            os.replace(path, aside)
        except OSError:
            pass
        log.warning("state file was damaged, moved to %s", aside)
        return {}


def save_state(path: str, state: dict) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(f"{path}.tmp", "w", encoding="utf-8") as file:
        json.dump(state, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(f"{path}.tmp", path)


class Engine:
    def __init__(self, api, channels: list[Channel], settings: Settings, state=None, clock=time.time, stock=None):
        self.api = api
        self.stock = stock      # Stock, or None: which game account each order comes from
        self.team = None        # Team, or None: the offers whose orders ring your team, and who took them
        self.buyer_ids = None       # BuyerIds, set by run: whom to trade with in the game
        self.channels = channels
        self.settings = settings
        self.clock = clock
        self.state = state if state is not None else {}
        self.state.setdefault("alarms", {})     # order id -> alarm record
        self.state.setdefault("disputes", [])
        self.state.setdefault("notices", [])
        self.state.setdefault("requests", {})   # boosting request id -> what the buyer wrote ("" = not found)
        self.state.setdefault("requests_full", {})   # the same from the request's details page, every field
        # Orders you marked Delivered, until you press Done (you handed it over in the game) or they leave
        # Delivered. order id -> record; see _watch_handover.
        self.state.setdefault("handover", {})
        self.state.setdefault("handed", {})   # Done said before the order was seen as Delivered: order id -> when
        self.done_now: set[str] = set()       # Done pressed, not yet taken by the poll thread
        self.handover_sent: tuple[str, float] | None = None   # the list last published and when
        self.commands: queue.SimpleQueue = queue.SimpleQueue()  # filled by the dashboard thread
        self.wake = threading.Event()
        self.health = {channel.name: {"ok": None, "error": ""} for channel in channels}
        self.recent: list[dict] = []
        self.sales = {"day": None, "week": None, "day_count": 0, "week_count": 0}
        self.sales_checked = 0.0
        self.open_orders: list[Order] = []
        self.last_poll = None
        self.last_error = ""
        self.snapshot: dict = self._build_snapshot()

    # ---- commands from the dashboard ----

    def acknowledge(self, order_id: str) -> None:
        self.commands.put(("ack", order_id))
        self.wake.set()

    def handover_done(self, order_id: str) -> bool:
        """Done pressed on a PC. False when the order isn't waiting to be handed over."""
        record = self.state["handover"].get(order_id)
        if not record or record.get("done"):
            return False
        self.done_now.add(order_id)
        self.commands.put(("done", order_id))
        self.wake.set()
        return True

    def handover_view(self) -> dict:
        orders = [o for o in self.snapshot.get("handover", []) if o["id"] not in self.done_now]
        return {"minutes": self.settings.handover_minutes, "orders": orders}

    def go_online(self) -> None:
        self.commands.put(("online", ""))
        self.wake.set()

    def alert_prefs(self) -> dict:
        """Which alerts reach the person: all of SellerDesk on or off, and each kind on or off."""
        prefs = self.state.get("alert_prefs") or {"paused": False, "off": list(DEFAULT_OFF)}
        return {**prefs, "kinds": list(ALERT_KINDS)}

    def set_alert_prefs(self, raw) -> dict:
        prefs = clean_prefs(raw)
        self.commands.put(("prefs", prefs))     # the poll thread owns the state
        self.wake.set()
        return {**prefs, "kinds": list(ALERT_KINDS)}

    def _wanted(self, kind: str | None) -> bool:
        prefs = self.alert_prefs()
        return not prefs["paused"] and kind not in prefs["off"]

    # ---- one poll ----

    def tick(self) -> None:
        now = self.clock()
        self._take_commands()
        self._take_acks()
        self._watch_notices()   # first, so a request order can name what the buyer asked for
        self._watch_orders(self._with_requests(self.api.orders("Paid")), now)
        self._watch_disputes()
        self._watch_handover(now)
        self._watch_stock()
        self._publish_handover(now)
        self._watch_sales(now)
        self._deadman(now)
        self.state["started"] = True
        self.last_poll = now
        self.last_error = ""
        self.snapshot = self._build_snapshot()

    def _take_commands(self):
        while not self.commands.empty():
            command, value = self.commands.get()
            if command == "ack":
                self._ack(value)
            elif command == "done":
                self._done(value)
            elif command == "online":
                try:
                    self.api.switch_online()
                except Exception as error:
                    log.warning("could not switch online: %s", error)
                    self.last_error = f"Could not switch you online: {error}"
                    self._dispatch(Alert("system", 3, "Still offline",
                                         "SellerDesk couldn't switch you back online. Try again, or go online on Eldorado."))
                    continue
                self.state["deadman_tripped"] = False
                self._dispatch(Alert("system", 3, "You are online", "SellerDesk switched you back online."))
            elif command == "prefs":
                self.state["alert_prefs"] = value

    def _take_acks(self):
        for channel in self.channels:
            try:
                for order_id in channel.poll_acks():
                    self._ack(order_id, channel)
            except Exception as error:
                log.warning("%s ack poll failed: %s", channel.name, error)
        if self.team is not None:
            try:
                self.team.apply()
            except Exception as error:      # the books must never stop the alarm
                log.warning("team claims wait for the next check: %s", error)
            for job in (self.team.learn, self.team.share_names):
                try:
                    job()
                except Exception as error:
                    log.warning("team %s waits for the next check: %s", job.__name__, error)

    def _ack(self, order_id, origin=None):
        if order_id.startswith(DONE_PREFIX):
            self._done(order_id[len(DONE_PREFIX):])
            return
        if order_id.startswith(HANDOVER_PREFIX):
            self._snooze(order_id[len(HANDOVER_PREFIX):], origin)
            return
        alarm = self.state["alarms"].get(order_id)
        if alarm and alarm.get("acked_stage") is None:
            alarm["acked_stage"] = alarm["stage"]
            log.info("order %s acknowledged", order_id)
            # Answered on one device: every other place still ringing it stops too.
            for channel in self.channels:
                if channel is origin:
                    continue
                try:
                    channel.acked(order_id)
                except Exception as error:
                    log.warning("%s ack relay failed: %s", channel.name, error)

    def _watch_orders(self, orders: list[Order], now: float):
        settings, alarms = self.settings, self.state["alarms"]
        self.open_orders = orders
        for order in orders:
            remaining = None if order.deadline is None else order.deadline - now
            stage = stage_for(remaining, order.window, settings.hurry_at, settings.critical_at)
            alarm = alarms.get(order.id)
            if alarm is None:
                alarms[order.id] = {"first": now, "last": now, "stage": int(stage), "stage_since": now,
                                    "acked_stage": None}
                log.info("new order %s: %s", order.id, order.summary)
                self._dispatch(self._with_team(order, self._order_alert(order, "New order", remaining,
                                                                        source=self._source(order))))
                continue

            advanced = stage > alarm["stage"]
            if advanced:
                alarm.update(stage=int(stage), stage_since=now)
            acked = alarm["acked_stage"]
            # An ack buys silence until the order turns critical, then the alarm comes back once.
            if acked is not None:
                if stage >= Stage.CRITICAL and stage > acked:
                    alarm["acked_stage"] = None
                else:
                    continue
            over_budget = now - alarm["stage_since"] >= settings.stage_budget_minutes * 60
            due = now - alarm["last"] >= repeat_interval(stage, settings.repeat_seconds)
            if advanced or (due and not over_budget):
                alarm["last"] = now
                self._dispatch(self._with_team(order, self._order_alert(
                    order, self._headline(stage), remaining, repeat=not advanced, source=self._source(order))))

        open_ids = {order.id for order in orders}
        for order_id in [known for known in alarms if known not in open_ids]:
            del alarms[order_id]
            self._closed(order_id)

    # ---- hand over: Delivered on Eldorado, not yet given in the game ----

    def _watch_handover(self, now: float):
        """An order you marked Delivered waits here until you press Done. If Done doesn't come within
        handover_minutes it pops up a plain notification (not the new-order ring), again every handover_minutes
        until Got it; Got it buys another handover_minutes. The buyer clicking Received (or anything else that
        moves it out of Delivered) takes it off the list."""
        minutes = self.settings.handover_minutes
        records = self.state["handover"]
        if minutes <= 0:
            for order_id in [k for k, r in records.items() if r.get("ringing")]:
                self._closed(HANDOVER_PREFIX + order_id)
            records.clear()
            return
        since = self.state.setdefault("handover_since", now)   # orders delivered before this never ring
        orders = self._with_requests(self.api.orders("Delivered"))
        present = {o.id for o in orders}
        for order_id in [k for k in records if k not in present]:
            # A team member may be asked for their Done on the alert server; this ends that question too.
            if records[order_id].get("ringing") or (not records[order_id].get("done") and self._taken_by(order_id)):
                self._closed(HANDOVER_PREFIX + order_id)
            del records[order_id]
        wait = minutes * 60
        for order in orders:
            record = records.get(order.id)
            if record is None:
                delivered = order.delivered_at or now
                if delivered < since or now - delivered > HANDOVER_KEEP:
                    continue
                record = records[order.id] = {"delivered": delivered, "due": delivered + wait,
                                              "done": self.state["handed"].pop(order.id, None),
                                              "ringing": None, "last": None}
            record.update(title=order.title, buyer=order.buyer, quantity=order.quantity, url=order.url,
                          summary=order.summary, picture=order.picture)
            if record["done"]:
                continue
            record["source"] = self._source(order)      # only orders still to hand over take stock
            if self.buyer_ids is not None:
                form, written = self.buyer_ids.of(order.id)     # empty again after a restart, so what is known stays
                record.update({k: v for k, v in (("buyer_id", form), ("buyer_chat_id", written)) if v})
            if now - record["delivered"] > HANDOVER_KEEP:   # a day on: it stays on the list, the alarm stops
                if record["ringing"] is not None:
                    record["ringing"] = None
                    self._closed(HANDOVER_PREFIX + order.id)
                continue
            if record["ringing"] is None:
                if now >= record["due"]:
                    record.update(ringing=now, last=now)
                    self._dispatch(self._handover_alert(order.id, record, now))
            elif now - record["last"] >= wait:     # a reminder, not an alarm: pops up again only every wait
                record["last"] = now
                self._dispatch(self._handover_alert(order.id, record, now, repeat=True))

    def _taken_by(self, order_id: str) -> str:
        return self.team.taken_by(order_id) if self.team is not None else ""

    def _handover_alert(self, order_id: str, record: dict, now: float, repeat=False) -> Alert:
        waited = max(1, int((now - record["delivered"]) // 60))
        taken = self._taken_by(order_id)
        body = f"{record['summary']}\nTaken by {taken}" if taken else record["summary"]
        # level 4: ntfy shows a heads-up popup without the "keep alerting" loop, the alert hub a plain notification
        return Alert("order", 4, f"{HANDOVER_HEADLINE}: Delivered {waited} min ago, not done", body,
                     record["url"], HANDOVER_PREFIX + order_id, repeat, headline=HANDOVER_HEADLINE)

    def _snooze(self, order_id: str, origin=None):
        record = self.state["handover"].get(order_id)
        if not record or record.get("ringing") is None:
            return
        record.update(ringing=None, due=self.clock() + self.settings.handover_minutes * 60)
        log.info("hand-over alarm for %s answered", order_id)
        for channel in self.channels:
            if channel is not origin:
                try:
                    channel.acked(HANDOVER_PREFIX + order_id)
                except Exception as error:
                    log.warning("%s ack relay failed: %s", channel.name, error)

    def _done(self, order_id: str):
        record = self.state["handover"].get(order_id)
        if record and not record.get("done"):
            record.update(done=self.clock(), ringing=None)
            log.info("order %s handed over", order_id)
            self._closed(HANDOVER_PREFIX + order_id)
        elif not record:
            handed = self.state["handed"]
            handed[order_id] = self.clock()
            for old in list(handed)[:-200]:
                del handed[old]
        self.done_now.discard(order_id)

    def _publish_handover(self, now: float):
        """Sends the orders waiting to be handed over, oldest first, when the list changes (and once after a start,
        so a widget left showing an old list closes). Short keys keep a long list inside one ntfy message."""
        rows = sorted(((order_id, r) for order_id, r in self.state["handover"].items()
                       if not r.get("done") and order_id not in self.done_now), key=lambda item: item[1]["delivered"])
        orders = []
        for order_id, r in rows:
            taken = self._taken_by(order_id)    # a member hands over from their own stock, so your account is no use then
            note = f"Taken by {taken}" if taken else r.get("source")    # the widget shows it as it is, under the title
            form, written = r.get("buyer_id", ""), r.get("buyer_chat_id", "")
            buyer = form or written
            orders.append({"i": order_id, "t": r.get("title", ""), "q": r.get("quantity", 1), "p": r.get("picture", ""),
                           "d": int(r["delivered"]), **({"f": note} if note else {}),
                           **({"b": buyer} if buyer else {}),
                           **({"c": written} if written and written.lower() != buyer.lower() else {})})
        base = next((r["url"].rsplit("/order/", 1)[0] for _, r in rows if "/order/" in r.get("url", "")), "")
        payload = {"minutes": self.settings.handover_minutes, "base": base, "orders": orders, "more": 0}
        text = json.dumps(payload, separators=(",", ":"))
        while len(text.encode()) > HANDOVER_MAX_BYTES and payload["orders"]:
            payload["orders"].pop()
            payload["more"] += 1
            text = json.dumps(payload, separators=(",", ":"))
        if self.handover_sent is not None:
            last, at = self.handover_sent
            if text == last and (not orders or now - at < HANDOVER_RESEND):
                return
        failed = False
        for channel in self.channels:
            try:
                channel.handover_list(text)
            except Exception as error:   # the list must not stop the alarm
                failed = True
                log.warning("%s hand-over list failed: %s", channel.name, error)
        if not failed:   # a failed send goes again on the next poll
            self.handover_sent = (text, now)

    @staticmethod
    def _headline(stage: Stage) -> str:
        return {Stage.CALM: "Order waiting", Stage.HURRY: "Deliver soon",
                Stage.CRITICAL: "Deadline close", Stage.LATE: "Order is late"}[stage]

    @staticmethod
    def _order_alert(order: Order, headline: str, remaining, repeat=False, source: str = "") -> Alert:
        if remaining is None:
            title = headline
        elif remaining > 0:
            title = f"{headline}: {format_remaining(remaining)} left"
        else:
            title = f"{headline}: {format_remaining(remaining)} over"
        body = f"{order.summary}\n{source}" if source else order.summary
        return Alert("order", 5, title, body, order.url, order.id, repeat, order.deadline, order.window, headline)

    def _with_team(self, order: Order, alert: Alert) -> Alert:
        if self.team is None:
            return alert
        try:
            return replace(alert, team=self.team.ring(order))
        except Exception as error:      # your own alarm goes out whatever happens to the team's
            log.warning("team check failed for %s: %s", order.id, error)
            return alert

    def _with_requests(self, orders: list[Order]) -> list[Order]:
        """Request orders carry only "Custom Request"; the buyer's words come from the request itself.

        The request's details page has every field; the notification is the fallback when that read fails.
        """
        full = self.state["requests_full"]
        for request_id in list(dict.fromkeys(o.request_id for o in orders if o.request_id and o.request_id not in full))[:10]:
            try:
                full[request_id] = self.api.request_details(request_id)
            except Exception as error:  # a title must not stop the alarm
                log.warning("request details failed: %s", error)
                break
        for request_id in list(full)[:-1000]:
            del full[request_id]
        known = self.state["requests"]
        missing = [o.request_id for o in orders if o.request_id and o.request_id not in known and not full.get(o.request_id)]
        if missing:
            try:
                found = self.api.find_requests(missing)
            except Exception as error:  # a title must not stop the alarm
                log.warning("request lookup failed: %s", error)
                found = None
            if found is not None:
                for request_id in missing:
                    known[request_id] = found.get(request_id, "")
                self._trim_requests()
        return [o.with_request(full.get(o.request_id) or known.get(o.request_id, "")) if o.request_id else o
                for o in orders]

    def _trim_requests(self, keep: int = 1000):
        known = self.state["requests"]
        for request_id in list(known)[:-keep]:
            del known[request_id]

    # Seen ids are kept in arrival order and trimmed from the oldest end. Ids are random UUIDs: trimming a
    # sorted list dropped every new id that sorted low, so an unread notice alerted again on every poll.
    def _watch_disputes(self):
        order_seen = self.state["disputes"]
        seen = set(order_seen)
        for order in self._with_requests(self.api.orders("Disputed")):
            if order.id not in seen:
                seen.add(order.id)
                order_seen.append(order.id)
                self._dispatch(Alert("dispute", 4, "Order disputed", order.summary, order.url))
        self.state["disputes"] = order_seen[-1000:]

    def _watch_notices(self):
        first_run = not self.state.get("started")
        order_seen = self.state["notices"]
        seen = set(order_seen)
        for notice in self.api.unread_notices():
            if notice.id in seen:
                continue
            seen.add(notice.id)
            order_seen.append(notice.id)
            if notice.request_id and notice.request:
                self.state["requests"][notice.request_id] = notice.request
                self._trim_requests()
            # The first poll records the backlog without pushing it to your phone.
            if not first_run and notice.event not in COVERED_EVENTS:
                self._dispatch(Alert("notice", 3, notice.title, notice.text or notice.event, notice.url,
                                     event=notice.event))
        self.state["notices"] = order_seen[-2000:]

    def _watch_sales(self, now):
        if now - self.sales_checked < SALES_REFRESH_SECONDS:
            return
        self.sales_checked = now
        try:
            rows = self.api.sales_since(7 * DAY)
        except Exception as error:  # a chart must not stop the alarm
            log.warning("sales refresh failed: %s", error)
            return
        day = [net for when, net in rows if now - when <= DAY]
        self.sales = {"day": round(sum(day), 2), "week": round(sum(net for _, net in rows), 2),
                      "day_count": len(day), "week_count": len(rows)}

    def _deadman(self, now):
        settings = self.settings
        if not settings.deadman_enabled or self.state.get("deadman_tripped"):
            return
        # With order alarms switched off nobody is asked to answer, so silence must not take the account offline.
        if not self._wanted("order") and not self._wanted("deadline"):
            return
        limit = settings.deadman_minutes * 60
        ignored = [a for a in self.state["alarms"].values()
                   if a["acked_stage"] is None and now - a["first"] >= limit]
        if ignored:
            self.api.switch_offline()
            self.state["deadman_tripped"] = True
            self._dispatch(Alert("system", 5, "SellerDesk took you offline",
                                 f"An alarm went unanswered for {settings.deadman_minutes} minutes. "
                                 "Buyers can't place new orders until you go online again."))

    # ---- delivery ----

    # ---- stock: which game account an order comes from ----

    def _source(self, order: Order) -> str:
        """"From Main 3" for an order, planned once; "" without Stock or a tied inventory item, and for an order a
        team member took: they hand it over from their own stock, so it takes nothing from your accounts."""
        if self.stock is None or not order.item:
            return ""
        try:
            if self._taken_by(order.id):
                self.stock.forget(order.id)
                return ""
            return self.stock.describe(self.stock.plan(order.id, order.offer_id, order.item, order.quantity, order.pack))
        except Exception as error:      # Stock must never stop the alarm
            log.warning("stock plan failed for %s: %s", order.id, error)
            return ""

    def _watch_stock(self):
        """Orders no longer paid and not waiting for a hand-over free their units (once the inventory catches up)."""
        if self.stock is None:
            return
        try:
            self.stock.refresh()        # also keeps the gain/loss history current with no dashboard open
        except Exception as error:
            log.warning("stock refresh failed: %s", error)
        still = {o.id for o in self.open_orders}
        still |= {k for k, r in self.state["handover"].items() if not r.get("done")}
        try:
            for order_id in [k for k, r in list(self.stock.data["reserved"].items()) if not r.get("closed")]:
                if order_id not in still:
                    self.stock.closed(order_id)
        except Exception as error:
            log.warning("stock release failed: %s", error)

    def _closed(self, order_id):
        for channel in self.channels:
            try:
                channel.closed(order_id)
            except Exception as error:
                log.warning("%s close failed: %s", channel.name, error)

    def _dispatch(self, alert: Alert):
        wanted = self._wanted(alert_kind(alert))
        self.recent = [{"at": self.clock(), "title": alert.title, "body": alert.body, "kind": alert.kind,
                        "muted": not wanted}] + self.recent[:29]
        for channel in self.channels:
            if alert.repeat and not channel.wants_repeats:
                continue
            if not wanted and channel.name not in FORWARDERS:
                continue
            try:
                channel.send(alert)
                self.health[channel.name] = {"ok": True, "error": ""}
            except Exception as error:  # one broken channel must not silence the others
                self.health[channel.name] = {"ok": False, "error": str(error)[:200]}
                log.warning("%s send failed: %s", channel.name, error)

    def _build_snapshot(self) -> dict:
        alarms = self.state["alarms"]
        orders = []
        for order in self.open_orders:
            alarm = alarms.get(order.id, {})
            orders.append({"id": order.id, "title": order.title, "quantity": order.quantity,
                           "price": order.price, "currency": order.currency, "buyer": order.buyer,
                           "url": order.url, "deadline": order.deadline, "window": order.window,
                           "acked": alarm.get("acked_stage") is not None, "source": self._source(order)})
        orders.sort(key=lambda o: (o["deadline"] is None, o["deadline"] or 0))
        handover = sorted(({"id": order_id, "title": r.get("title", ""), "buyer": r.get("buyer", ""),
                            "quantity": r.get("quantity", 1), "url": r.get("url", ""), "delivered": r["delivered"],
                            "due": r["due"], "ringing": r["ringing"] is not None, "source": r.get("source", ""),
                            "taken": self._taken_by(order_id)}
                           for order_id, r in self.state["handover"].items() if not r.get("done")),
                          key=lambda o: o["delivered"])
        return {"handover": handover,"now": self.clock(), "last_poll": self.last_poll, "last_error": self.last_error,
                "poll_seconds": self.settings.poll_seconds, "orders": orders, "sales": self.sales,
                "hurry_at": self.settings.hurry_at, "critical_at": self.settings.critical_at,
                "channels": [{"name": name, **status} for name, status in self.health.items()],
                "recent": self.recent[:8],
                "deadman": {"enabled": self.settings.deadman_enabled,
                            "minutes": self.settings.deadman_minutes,
                            "tripped": bool(self.state.get("deadman_tripped"))}}

    # ---- forever ----

    def run(self, save=None) -> None:
        settings = self.settings
        last_ok, warned = self.clock(), False
        self._dispatch(Alert("system", 2, "SellerDesk is on watch", f"Checking orders every {settings.poll_seconds} s."))
        while True:
            try:
                self.tick()
                if save:
                    save(self.state)
                last_ok = self.clock()
                if warned:
                    warned = False
                    self._dispatch(Alert("system", 3, "SellerDesk recovered", "Order checks work again."))
            except Exception as error:
                log.error("poll failed: %s", error)
                self.last_error = str(error)[:300]
                self.snapshot = self._build_snapshot()
                # A silent watcher means missed orders, so say so once, at full volume.
                if not warned and self.clock() - last_ok > settings.unhealthy_after_seconds:
                    warned = True
                    minutes = settings.unhealthy_after_seconds // 60
                    self._dispatch(Alert("system", 5, "SellerDesk can't reach Eldorado",
                                         f"No successful check for {minutes} minutes: {error}"))
            self.wake.wait(settings.poll_seconds)
            self.wake.clear()
