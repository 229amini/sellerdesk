"""Thank-you messages in the order chat.

Two moments: the buyer clicks Received (a thank-you), and an order sits Delivered for an hour without Received (a
thank-you that asks the buyer to confirm). Each order gets each message once. Orders delivered or received before
the switch went on get nothing, so turning it on never messages old buyers.

So it doesn't read like a bot: a buyer who just got a message gets no second one of the same kind for their other
orders (repeatMinutes), and a buyer who ordered from us before gets the "Back" version of the text. Who ordered
before comes from the Completed orders, read in full once and then a page an hour.

Eldorado's chat is TalkJS. The seller token buys a chat token, and the helper in talk/ (TalkJS sends only through its
own SDK) reads the chat and sends with it.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request

from .deadline import parse_time

log = logging.getLogger("sellerdesk")

ORDERS = "/api/v1/orders/me/seller/orders"
CHAT_TOKEN = "/api/v1/conversations/me/conversations/auth-token"

PASS_SECONDS = 120
# A message that missed its moment (server or chat down) is dropped, never sent late: a thank-you hours after the
# chat ended reads like a bot, and after an outage the whole backlog would go out at once.
RECEIVED_WITHIN = 30 * 60      # a Received older than this is left alone
CONFIRM_LATE = 3600            # the confirm nudge goes only within this long after confirmMinutes
QUIET_SECONDS = 15 * 60        # a chat this fresh is still a conversation: the nudge waits
MAX_SENDS = 5                  # per pass, so a surprise can't flood buyers
MAX_TRIES = 3
KEEP_DAYS = 14
HISTORY_PAGES = 20             # Completed orders read the first time (50 a page)
HISTORY_EVERY = 3600           # then the newest page this often

TEXT_LIMIT = 1000
TEXTS = ("greeting", "received", "confirm", "greetingBack", "receivedBack", "confirmBack")
BACK = {"greeting": "greetingBack", "received": "receivedBack", "confirm": "confirmBack"}


def default_settings() -> dict:
    return {
        "enabled": False,
        "greeting": "Hey!",
        "received": "Thanks a ton for the order 🙌 Hope to see you again!",
        "confirm": "Your order's all set 🙌 If everything looks good, a quick click on \"Received\" would help us a lot. Thanks!",
        "greetingBack": "Oh hi again!",
        "receivedBack": "Glad to see you back, my friend 🙌 Thanks for ordering again!",
        "confirmBack": "All done on your order 🙌 When you get a sec, a click on \"Received\" would be great. Thanks again!",
        "confirmMinutes": 60,
        "repeatMinutes": 60,
    }


def clean_settings(raw, base: dict) -> dict:
    """The settings as the desktop app sends them, over the current ones. Raises ValueError with a message."""
    if not isinstance(raw, dict):
        raise ValueError("send a JSON object")
    out = dict(base)
    if "enabled" in raw:
        if not isinstance(raw["enabled"], bool):
            raise ValueError("enabled must be true or false")
        out["enabled"] = raw["enabled"]
    for key in TEXTS:
        if key in raw:
            value = raw[key]
            if not isinstance(value, str) or len(value) > TEXT_LIMIT:
                raise ValueError(f"{key} must be text up to {TEXT_LIMIT} characters")
            out[key] = value.strip()
    for key in ("received", "confirm"):
        if not out[key]:
            raise ValueError(f"{key} can't be empty")
    if "confirmMinutes" in raw:
        minutes = raw["confirmMinutes"]
        if isinstance(minutes, bool) or not isinstance(minutes, (int, float)) or not 10 <= minutes <= 720:
            raise ValueError("confirmMinutes must be 10 to 720")
        out["confirmMinutes"] = int(minutes)
    if "repeatMinutes" in raw:
        minutes = raw["repeatMinutes"]
        if isinstance(minutes, bool) or not isinstance(minutes, (int, float)) or not 0 <= minutes <= 1440:
            raise ValueError("repeatMinutes must be 0 to 1440")
        out["repeatMinutes"] = int(minutes)
    return out


def compose(settings: dict, kind: str, last_at: float | None, now: float, back: bool = False) -> str:
    """The message: the greeting first, but only in an empty chat. A chat that already has messages is a
    conversation, finished or not, and a fresh "hi" there reads like a bot.

    A returning buyer gets the Back text; an empty Back text means the usual one.
    """
    body = (back and settings.get(BACK[kind])) or settings[kind]
    greeting = (back and settings.get("greetingBack")) or settings.get("greeting", "")
    if greeting and last_at is None:
        return f"{greeting} {body}"
    return body


def moment(order: dict, state: str) -> float | None:
    """When the order entered this state, from its state log."""
    found = [parse_time(log_.get("createdDate")) for log_ in order.get("stateLogs") or []
             if isinstance(log_, dict) and log_.get("state") == state]
    found = [t for t in found if t is not None]
    if found:
        return max(found)
    current = order.get("state") or {}
    if isinstance(current, dict) and current.get("state") == state:
        return parse_time(current.get("createdDate"))
    return None


def buyer_of(order: dict) -> str:
    name = order.get("buyerUsername")
    return name.strip().lower() if isinstance(name, str) else ""


def placed(order: dict) -> float | None:
    """When the buyer placed the order."""
    return parse_time(order.get("createdDate")) or moment(order, "Paid")


def claims_of(token: str) -> dict:
    """appId (iss), userId (sub) and expiry (exp) from the chat token. Not verified: only Eldorado can."""
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    except (IndexError, ValueError):
        return {}


def http_post(url: str, body: dict, timeout: float = 30) -> dict:
    request = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read() or b"{}").get("error") or ""
        except ValueError:
            message = ""
        raise RuntimeError(f"chat helper: {error.code} {message}".strip()) from error


class ChatAuth:
    """The chat token Eldorado gives the seller, kept until shortly before it runs out."""

    def __init__(self, api, clock=time.time):
        self.api = api
        self.clock = clock
        self._chat: dict = {}

    def get(self) -> dict:
        now = self.clock()
        if self._chat.get("exp", 0) - 600 > now:
            return self._chat
        reply = self.api.signed_read(CHAT_TOKEN)
        token = reply.get("token") if isinstance(reply, dict) else None
        claims = claims_of(token or "")
        if not token or not claims.get("iss") or not claims.get("sub"):
            raise RuntimeError("Eldorado gave no usable chat token")
        self._chat = {"appId": claims["iss"], "userId": claims["sub"], "token": token,
                      "exp": float(claims.get("exp") or now + 1800)}
        return self._chat


class ThankYou:
    def __init__(self, api, path: str, talk_url: str, clock=time.time, post=http_post):
        self.api = api
        self.path = path
        self.talk_url = talk_url.rstrip("/")
        self.clock = clock
        self.post = post
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._chat = ChatAuth(api, clock)
        self.problem = ""
        self.last_pass = None
        self.data = self._load()

    # --- storage ---

    def _load(self) -> dict:
        # buyers: lower-cased name -> when their first known order was placed. lastTo: name -> {kind: sent at}.
        # history: when the Completed orders were last read (None: never, so read them in full).
        data = {"settings": default_settings(), "since": None, "sent": {}, "tries": {},
                "buyers": {}, "lastTo": {}, "history": None}
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except (OSError, ValueError) as error:
            log.error("thanks: could not read %s (%s); starting with messages off", self.path, error)
            return data
        if isinstance(saved, dict):
            try:
                data["settings"] = clean_settings(saved.get("settings") or {}, default_settings())
            except ValueError as error:
                log.error("thanks: saved settings refused (%s); using the defaults", error)
            if isinstance(saved.get("since"), (int, float)):
                data["since"] = saved["since"]
            for key in ("sent", "tries", "buyers", "lastTo"):
                if isinstance(saved.get(key), dict):
                    data[key] = saved[key]
            if isinstance(saved.get("history"), (int, float)):
                data["history"] = saved["history"]
        if not data["settings"]["enabled"]:
            data["since"] = None
        return data

    def _save(self) -> None:
        directory = os.path.dirname(self.path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        oldest = self.clock() - KEEP_DAYS * 86400
        # A mark is the send time, or minus the time it was given up on: both age out the same way.
        self.data["sent"] = {k: v for k, v in self.data["sent"].items()
                             if isinstance(v, dict) and max((abs(t) for t in v.values()
                                                             if isinstance(t, (int, float))), default=0) >= oldest}
        self.data["tries"] = dict(list(self.data["tries"].items())[-500:])
        self.data["lastTo"] = {name: marks for name, marks in self.data["lastTo"].items()
                               if isinstance(marks, dict) and max((t for t in marks.values()
                                                                   if isinstance(t, (int, float))), default=0) >= oldest}
        fresh = self.path + ".new"
        with open(fresh, "w", encoding="utf-8") as file:
            json.dump(self.data, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.replace(fresh, self.path)

    # --- for the dashboard ---

    def view(self) -> dict:
        with self._lock:
            now = self.clock()
            day = [t for marks in self.data["sent"].values() for t in marks.values()
                   if isinstance(t, (int, float)) and t > 0 and now - t <= 86400]
            return {"available": True, "settings": dict(self.data["settings"]), "since": self.data["since"],
                    "sentToday": len(day), "lastPass": self.last_pass, "problem": self.problem}

    def save_settings(self, raw) -> dict:
        with self._lock:
            settings = clean_settings(raw, self.data["settings"])
            if settings["enabled"] and not self.data["settings"]["enabled"]:
                self.data["since"] = self.clock()     # from now on: no message for what happened before
            elif not settings["enabled"]:
                self.data["since"] = None
            self.data["settings"] = settings
            self._save()
        self._wake.set()
        return self.view()

    # --- one pass ---

    def _rows(self, state: str, pages: int = 1) -> list[dict]:
        found, cursor = [], ""
        for _ in range(pages):
            query = {"orderState": state, "pageSize": 50}
            if cursor:
                query.update(pageDirection="Next", cursorValue=cursor)
            reply = self.api.signed_read(ORDERS, query)
            rows = reply.get("results") if isinstance(reply, dict) else None
            found.extend(r for r in rows or [] if isinstance(r, dict) and r.get("id"))
            cursor = reply.get("nextPageCursor") if isinstance(reply, dict) else ""
            if not rows or not cursor:
                break
        return found

    def _orders(self, state: str) -> list[dict]:
        orders = [r for r in self._rows(state) if r.get("talkJsConversationId")]
        self._learn(orders)
        return orders

    def _learn(self, orders: list[dict]) -> None:
        """Keeps each buyer's first known order time."""
        with self._lock:
            buyers = self.data["buyers"]
            for order in orders:
                name, when = buyer_of(order), placed(order)
                if name and when and (not isinstance(buyers.get(name), (int, float)) or when < buyers[name]):
                    buyers[name] = when

    def _history(self, now: float) -> None:
        """Reads Completed orders: all of them the first time, then the newest page once an hour."""
        last = self.data["history"]
        if last is not None and now - last < HISTORY_EVERY:
            return
        try:
            rows = self._rows("Completed", HISTORY_PAGES if last is None else 1)
        except Exception as error:   # without it everyone looks new; the messages still go
            log.warning("thanks: could not read past orders: %s", error)
            return
        self._learn(rows)
        with self._lock:
            self.data["history"] = now
            self._save()

    def _returning(self, order: dict) -> bool:
        """The buyer placed another order with us before this one."""
        first, when = self.data["buyers"].get(buyer_of(order)), placed(order)
        return isinstance(first, (int, float)) and when is not None and first < when

    def _recently_told(self, buyer: str, kind: str, now: float, settings: dict) -> bool:
        """This buyer got this kind of message within repeatMinutes (for another order)."""
        window = settings.get("repeatMinutes", 60) * 60
        last = self.data["lastTo"].get(buyer, {}).get(kind) if buyer else None
        return bool(window) and isinstance(last, (int, float)) and 0 <= now - last < window

    def _due(self, now: float) -> list[tuple[str, dict, float]]:
        """(kind, order, when) for every message that should go now, oldest first."""
        settings, since, sent = self.data["settings"], self.data["since"], self.data["sent"]
        due = []
        for order in self._orders("Received"):
            when = moment(order, "Received")
            if when and when >= since and now - when <= RECEIVED_WITHIN and "received" not in sent.get(order["id"], {}):
                due.append(("received", order, when))
        wait = settings["confirmMinutes"] * 60
        for order in self._orders("Delivered"):
            when = moment(order, "Delivered")
            if (when and when >= since and wait <= now - when <= wait + CONFIRM_LATE
                    and "confirm" not in sent.get(order["id"], {})):
                due.append(("confirm", order, when))
        return sorted(due, key=lambda d: d[2])

    def run_pass(self) -> int:
        """Sends what is due. Returns how many went."""
        with self._lock:
            settings = dict(self.data["settings"])
            since = self.data["since"]
        if not settings["enabled"] or since is None:
            return 0
        now = self.clock()
        self._history(now)
        due = self._due(now)
        sent_now = 0
        for kind, order, _ in due:
            if sent_now >= MAX_SENDS:
                break
            buyer = buyer_of(order)
            if self._recently_told(buyer, kind, now, settings):
                self._mark(order["id"], kind, -now)   # their other order just got it: never this one
                log.info("thanks: %s message skipped for order %s, same buyer got one already", kind, order["id"])
                continue
            auth = self._chat.get()
            chat = {k: auth[k] for k in ("appId", "userId", "token")}
            chat["conversationId"] = order["talkJsConversationId"]
            seen = self.post(f"{self.talk_url}/chat", chat)
            if not seen.get("participant"):
                self._mark(order["id"], kind, -now)   # not our chat: never try again
                continue
            last_at = seen["lastAt"] / 1000 if isinstance(seen.get("lastAt"), (int, float)) else None
            if kind == "confirm" and last_at is not None and now - last_at < QUIET_SECONDS:
                continue                              # they are still talking; next pass
            back = self._returning(order)
            text = compose(settings, kind, last_at, now, back)
            # Marked and saved before sending: a crash mid-send must not send it twice.
            self._mark(order["id"], kind, now, buyer)
            try:
                self.post(f"{self.talk_url}/send", {**chat, "text": text})
            except Exception:
                self._unmark(order["id"], kind, buyer)
                raise
            sent_now += 1
            log.info("thanks: %s message sent for order %s%s", kind, order["id"], " (returning buyer)" if back else "")
        return sent_now

    def _mark(self, order_id: str, kind: str, when: float, buyer: str = "") -> None:
        with self._lock:
            self.data["sent"].setdefault(order_id, {})[kind] = when
            if buyer and when > 0:
                self.data["lastTo"].setdefault(buyer, {})[kind] = when
            self._save()

    def _unmark(self, order_id: str, kind: str, buyer: str = "") -> None:
        """A send that failed: try again on a later pass, up to MAX_TRIES times."""
        with self._lock:
            if buyer:
                self.data["lastTo"].get(buyer, {}).pop(kind, None)
            key = f"{order_id}:{kind}"
            tries = self.data["tries"].get(key, 0) + 1
            self.data["tries"][key] = tries
            if tries < MAX_TRIES:
                marks = self.data["sent"].get(order_id, {})
                marks.pop(kind, None)
                if not marks:
                    self.data["sent"].pop(order_id, None)
            else:
                self.data["sent"].setdefault(order_id, {})[kind] = -self.clock()
                log.warning("thanks: gave up on the %s message for order %s", kind, order_id)
            self._save()

    # --- forever ---

    def start(self) -> threading.Thread:
        def run():
            while True:
                try:
                    self.run_pass()
                    self.problem = ""
                except Exception as error:   # a message must never take the server down
                    self.problem = str(error)[:200]
                    log.warning("thanks: pass failed: %s", error)
                self.last_pass = self.clock()
                self._wake.wait(PASS_SECONDS)
                self._wake.clear()

        thread = threading.Thread(target=run, daemon=True, name="thanks")
        thread.start()
        return thread
