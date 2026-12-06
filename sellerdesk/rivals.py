"""Rival watch: a list of seller shops read every hour, and what their stock says about items to add or reprice.

A shop's offers are public only while the seller is online, so "listed now" is the online signal. Sales are
estimated from stock falls between two passes in which the seller was listed; a rise is a restock and counts
nothing. Stock above FAKE_STOCK is a placeholder (some shops list 31M of an item) and its moves are ignored.

The list fills two ways: shops you add by name or profile link, and the top shops of each item type in the
order buyers see it, read every few hours. A shop once added stays on the list while offline, until you
remove it; a removed shop is never added back on its own. Your own shop is read too, as the control and for
your own sales per item.

A starred shop is read every few minutes instead of every hour, and its fake-stock offers count too: between
two close reads a small fall is a sale, while a rise or a jump is the seller retyping the number. Its sales are
also kept per offer, so the app can show what that shop sells most. Shops you add yourself start starred.

It has its own token-free call gate (public reads only), so it never slows the alarm loop or the market hub.
"""

from __future__ import annotations

import copy
import json
import logging
import math
import os
import re
import statistics
import threading
import time
from datetime import datetime, timedelta, timezone

from .market import (BIGGEST_FALL, MarketError, Offer, bundle_size, inner, iso, items, money, part, picture_of,
                     results, text, whole)

log = logging.getLogger("sellerdesk")

GAME_ID = "319"  # ARC Raiders
CATEGORY = "CustomItem"
PAGE_SIZE = 50
MAX_SELLER_PAGES = 20  # 1,000 offers; the biggest shop seen had 572
SELLER_GAP_SECONDS = 2.0  # on top of the 1.5 s call gate; the server shares one IP with the hub
TOP_EVERY_HOURS = 6
TOP_PER_KIND = 20
TOP_PAGES = 3
MAX_SELLERS = 300  # the top read stops adding here; shops you add yourself always go in
FAKE_STOCK = 5000
STAR_FALL = 200     # a starred fake-stock offer falling more than this between two close reads was retyped
SHOP_TOP = 30       # items per starred shop in the report
KEEP_DAYS = 14
WINDOW_DAYS = 7
TEHRAN = timezone(timedelta(hours=3, minutes=30))
NAME = re.compile(r"^[A-Za-z0-9_.\-]{1,40}$")

# What the advice compares; a price this far under the cheapest rival is money left on the table.
RAISE_BELOW = 0.9   # ours under 90% of their lowest -> raise
RAISE_TO = 0.97     # to 97% of their lowest: still the cheapest
ADD_AT = 0.9        # a new offer at 90% of what the item really sold for
LOWER_ABOVE = 1.05  # ours over 105% of the sold price while they sell and we don't -> lower
LOWER_TO = 0.99
MIN_SHOPS_TO_RAISE = 2
OUTLIER_SHARE = 0.1  # a price under a tenth of the middle one is a misread bundle or a placeholder, not a rival


def new_data() -> dict:
    return {"sellers": {}, "stock": {}, "names": {}, "days": {}, "self": "", "checked": None,
            "topChecked": None, "starChecked": None, "passes": 0, "problem": None}


def offer_price(each: float, size: int) -> float:
    """The price of one offer unit, rounded down the way Eldorado takes it: 2 decimals, 5 under 0.01."""
    total = each * max(1, size)
    places = 2 if total >= 0.01 else 5
    return math.floor(total * 10 ** places + 1e-9) / 10 ** places


def parse_name(value: str) -> str:
    """A username from "RaidSupply", "@RaidSupply" or a profile link such as https://www.eldorado.gg/users/RaidSupply/shop."""
    value = (value or "").strip()
    found = re.search(r"/users/([^/?#\s]+)", value)
    if found:
        value = found.group(1)
    value = value.lstrip("@").strip()
    if not NAME.match(value):
        raise ValueError("Type a seller's username or paste their Eldorado profile link.")
    return value


def read_row(row: dict) -> dict:
    """One public listing row, as the watch keeps it."""
    offer = inner(row)
    values = items(offer, "tradeEnvironmentValues")
    title = text(offer, "offerTitle")
    name = text(values[-1], "value") if values else title
    return {
        "id": text(offer, "id"),
        "title": title,
        # A bundle carries only its item type, so its own title is the only thing that tells two apart.
        "named": len(values) > 1,
        "key": (text(values[-1], "id") if values else "") or text(offer, "standardizedProductKey") or title,
        "kind": text(values[0], "value") if len(values) > 1 else "",
        "name": name,
        "size": bundle_size(title, name if values else ""),
        "qty": whole(offer, "quantity"),
        "price": money(offer, "pricePerUnitInUSD"),
        "picture": picture_of(part(offer, "mainOfferImage"), "smallImage"),
    }


def advise(row: dict) -> tuple[str, float | None]:
    """("add" | "raise" | "lower" | "keep" | "", suggested price per single item) for one item row."""
    sold_each = row["soldEach"]
    low = row["low"]
    ours = row["ours"]
    if ours is None:
        return ("add", sold_each * ADD_AT) if sold_each else ("", None)
    # One shop's price is too thin to raise on: a bundle size its title hides makes it look many times dearer.
    if low is not None and row["shops"] >= MIN_SHOPS_TO_RAISE and ours["each"] < low * RAISE_BELOW:
        return "raise", low * RAISE_TO
    if sold_each and not row["mineUnits"] and ours["each"] > sold_each * LOWER_ABOVE:
        return "lower", min(sold_each, low if low is not None else sold_each) * LOWER_TO
    return "keep", None


class RivalWatch:
    def __init__(self, api, path: str, ours=lambda: [], pass_minutes: int = 60, now=lambda: datetime.now(timezone.utc),
                 sleep=time.sleep, star_minutes: int = 10):
        self.api = api
        self.path = path
        self.ours = ours
        self.pass_seconds = max(5, int(pass_minutes)) * 60
        self.star_seconds = max(2, int(star_minutes)) * 60
        self._next_star: datetime | None = None   # None: due now
        self._poke = threading.Event()
        self._now = now
        self._sleep = sleep
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._running = False
        self._data = self._load()

    # --- persistence ---

    def _load(self) -> dict:
        data = new_data()
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except (OSError, ValueError) as error:
            log.warning("rivals: could not read %s (%s), starting fresh", self.path, error)
            return data
        if isinstance(saved, dict):
            for key, value in data.items():
                if key in saved and (isinstance(saved[key], type(value)) or value is None):
                    data[key] = saved[key]
        return data

    def _save(self) -> None:
        try:
            with self._lock:
                body = json.dumps(self._data, separators=(",", ":"))
            directory = os.path.dirname(self.path)
            if directory:
                os.makedirs(directory, exist_ok=True)
            fresh = self.path + ".new"
            with open(fresh, "w", encoding="utf-8") as file:
                file.write(body)
                file.flush()
                os.fsync(file.fileno())
            os.replace(fresh, self.path)
        except OSError as error:
            log.warning("rivals: could not save %s: %s", self.path, error)

    # --- the list ---

    def _put(self, uid: str, name: str, by: str) -> dict:
        """Adds a shop under the lock. A shop already on the list keeps its record."""
        sellers = self._data["sellers"]
        seller = sellers.get(uid)
        if seller is None:
            seller = sellers[uid] = {"id": uid, "name": name, "by": by, "added": iso(self._now()), "removed": False,
                                     "starred": False, "ratings": 0, "score": None, "offers": 0, "lastOnline": None}
        seller["name"] = name or seller["name"]
        return seller

    def add(self, value: str, starred: bool = True) -> dict:
        """Adds a shop by username or profile link, starred unless told otherwise. Raises ValueError for a name
        Eldorado doesn't know."""
        name = parse_name(value)
        try:
            profile = self.api.user_by_name(name)
        except MarketError as error:
            if error.status in (400, 404):
                raise ValueError(f"Eldorado has no seller named {name}.") from None
            raise
        uid = text(profile, "id")
        if not uid:
            raise ValueError(f"Eldorado has no seller named {name}.")
        with self._lock:
            if uid == self._data["self"]:
                raise ValueError("That is your own shop.")
            seller = self._put(uid, text(profile, "username") or name, "you")
            if seller["removed"]:
                seller["removed"] = False
                seller["by"] = "you"
            if starred:
                seller["starred"] = True
                self._next_star = None
            result = dict(seller)
        self._save()
        if starred:
            self._poke.set()
        return result

    def star(self, uid: str, starred: bool) -> dict:
        """Stars or unstars a shop on the list. A starred shop is read every few minutes."""
        with self._lock:
            seller = self._data["sellers"].get(uid)
            if seller is None or seller.get("removed"):
                raise KeyError(uid)
            seller["starred"] = bool(starred)
            if starred:
                self._next_star = None
            result = dict(seller)
        self._save()
        if starred:
            self._poke.set()
        return result

    def remove(self, uid: str) -> dict:
        with self._lock:
            seller = self._data["sellers"].get(uid)
            if seller is None:
                raise KeyError(uid)
            seller["removed"] = True
            seller["starred"] = False
            self._data["stock"].pop(uid, None)
        self._save()
        return {"ok": True}

    # --- reading ---

    def _offers_of(self, uid: str) -> tuple[list[dict], dict | None]:
        rows, info, page = [], None, 1
        while True:
            # userOrderInfo (ratings, score) comes back only with the delivery medians.
            reply = self.api.listing({"gameId": GAME_ID, "category": CATEGORY, "userId": uid,
                                      "pageSize": str(PAGE_SIZE), "pageIndex": str(page),
                                      "includeDeliveryMedians": "true"})
            found = results(reply)
            for row in found:
                if info is None and part(row, "userOrderInfo"):
                    info = part(row, "userOrderInfo")
                # The filter has been seen to fall back to the whole listing for an unknown id; never take
                # another shop's offers as this one's.
                user = part(row, "user")
                if user and text(user, "id") and text(user, "id") != uid:
                    continue
                rows.append(read_row(row))
            if not found or page >= min(whole(reply, "totalPages"), MAX_SELLER_PAGES):
                return rows, info
            page += 1
            self._sleep(SELLER_GAP_SECONDS)

    def _take(self, uid: str, rows: list[dict], info: dict | None) -> None:
        """Folds one shop's read in: online counts, ratings, and stock falls since its last listed pass."""
        now = self._now()
        day = now.strftime("%Y-%m-%d")
        mine = uid == self._data["self"]
        with self._lock:
            record = self._data["days"].setdefault(day, {"items": {}, "mine": {}, "sellers": {}})
            counted = record["sellers"].setdefault(uid, {"seen": 0, "on": 0, "units": 0, "usd": 0.0, "hours": [0] * 24})
            counted["seen"] += 1
            seller = self._data["sellers"].get(uid)
            if seller is None and mine:
                seller = self._put(uid, "", "self")
            if seller is None or seller.get("removed"):
                return  # removed while this pass ran
            if info:
                seller["ratings"] = whole(info, "ratingCount")
                score = info.get("feedbackScore")
                seller["score"] = round(float(score), 1) if isinstance(score, (int, float)) else None
            if not rows:
                return  # offline: keep the last listed stock, so the next listed pass compares with it
            counted["on"] += 1
            counted["hours"][now.astimezone(TEHRAN).hour] += 1
            seller["lastOnline"] = iso(now)
            seller["offers"] = len(rows)
            before = self._data["stock"].get(uid) or {}
            target = record["mine" if mine else "items"]
            starred = bool(seller.get("starred")) and not mine
            shop = None if mine else record.setdefault("shops", {}).setdefault(uid, {})
            stock = {}
            for row in rows:
                stock[row["id"]] = [row["qty"], row["price"], row["key"], row["size"]]
                self._data["names"][row["key"]] = [row["kind"], row["name"], row["picture"]]
                own = row["key"] if row["named"] else "t:" + row["title"].strip().casefold()
                if not row["named"]:
                    self._data["names"][own] = [row["kind"], row["title"].strip(), row["picture"]]
                old = before.get(row["id"])
                if not old:
                    continue
                qty0, price0, _, size0 = old
                fell = qty0 - row["qty"]
                if fell <= 0 or fell > BIGGEST_FALL or price0 <= 0:
                    continue
                if qty0 > FAKE_STOCK and not (starred and fell <= STAR_FALL):
                    continue
                units, usd = fell * size0, fell * price0
                counted["units"] += units
                counted["usd"] = round(counted["usd"] + usd, 6)
                sums = target.setdefault(row["key"], [0, 0.0])
                sums[0] += units
                sums[1] = round(sums[1] + usd, 6)
                if shop is not None:
                    mine_sums = shop.setdefault(own, [0, 0, 0.0])   # offer units, items, dollars
                    mine_sums[0] += fell
                    mine_sums[1] += units
                    mine_sums[2] = round(mine_sums[2] + usd, 6)
            self._data["stock"][uid] = stock

    def _learn_self(self) -> None:
        for offer in self.ours():
            if offer.seller_id:
                with self._lock:
                    self._data["self"] = offer.seller_id
                return

    def _read(self, ids: list[str], between=None) -> int | None:
        """Reads these shops once; None when stopped. One shop's failure doesn't stop the rest."""
        failed = 0
        for uid in ids:
            if self._stop.is_set():
                return None
            if between:
                between()
            try:
                rows, info = self._offers_of(uid)
            except MarketError as error:
                failed += 1
                log.warning("rivals: reading %s failed: %s", uid, error)
                if self.api.holding:
                    break  # Eldorado asked for fewer calls; the rest waits for the next pass
                continue
            self._take(uid, rows, info)
            self._sleep(SELLER_GAP_SECONDS)
        return failed

    def _starred(self) -> list[str]:
        with self._lock:
            return [uid for uid, s in self._data["sellers"].items()
                    if s.get("starred") and not s.get("removed") and uid != self._data["self"]]

    def star_due(self) -> bool:
        return bool(self._starred()) and (self._next_star is None or self._now() >= self._next_star)

    def star_pass(self) -> None:
        """Reads the starred shops once."""
        self._next_star = self._now() + timedelta(seconds=self.star_seconds)
        ids = self._starred()
        failed = self._read(ids)
        if failed is None:
            return
        with self._lock:
            self._data["starChecked"] = iso(self._now())
            if failed:
                self._data["problem"] = f"{failed} of {len(ids)} starred shops could not be read."

    def watch_pass(self) -> None:
        """Reads every unstarred shop on the list once, and the starred ones whenever they fall due meanwhile:
        a full pass over a few hundred shops takes the best part of an hour."""
        self._learn_self()
        with self._lock:
            ids = [uid for uid, s in self._data["sellers"].items()
                   if not s.get("removed") and s.get("by") != "self" and not s.get("starred")]
            if self._data["self"]:
                ids.append(self._data["self"])
        failed = self._read(ids, between=lambda: self.star_pass() if self.star_due() else None)
        if failed is None:
            return
        with self._lock:
            self._trim()
            self._data["checked"] = iso(self._now())
            self._data["passes"] += 1
            self._data["problem"] = f"{failed} of {len(ids)} shops could not be read." if failed else None

    def _trim(self) -> None:
        oldest = (self._now() - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
        for day in [d for d in self._data["days"] if d < oldest]:
            del self._data["days"][day]
        # Names only for keys still listed or still in the kept days: retyped bundle titles would grow it forever.
        used = {entry[2] for stock in self._data["stock"].values() for entry in stock.values() if len(entry) > 2}
        for record in self._data["days"].values():
            used.update(record.get("items") or {})
            used.update(record.get("mine") or {})
            for keys in (record.get("shops") or {}).values():
                used.update(keys)
        self._data["names"] = {key: name for key, name in self._data["names"].items() if key in used}

    def top_pass(self) -> None:
        """Adds the first TOP_PER_KIND shops of each item type, in the order buyers see them."""
        library = self.api.library(GAME_ID, CATEGORY)
        kinds = [(text(e, "id"), text(e, "value")) for e in items(library, "tradeEnvironments")
                 if not e.get("parentId") and text(e, "name") in ("Item type", "")]
        found: dict[str, str] = {}
        for kind_id, kind in kinds:
            if self._stop.is_set():
                return
            here: list[str] = []
            for page in range(1, TOP_PAGES + 1):
                reply = self.api.listing({"gameId": GAME_ID, "category": CATEGORY, "pageIndex": str(page),
                                          "pageSize": str(PAGE_SIZE), "tradeEnvironmentId": kind_id,
                                          "tradeEnvironmentValue0": kind})
                for row in results(reply):
                    user = part(row, "user")
                    uid = text(user, "id") if user else ""
                    if uid and uid not in here and len(here) < TOP_PER_KIND:
                        here.append(uid)
                        found.setdefault(uid, text(user, "username"))
                if len(here) >= TOP_PER_KIND or page >= whole(reply, "totalPages") or not results(reply):
                    break
                self._sleep(SELLER_GAP_SECONDS)
            self._sleep(SELLER_GAP_SECONDS)
        with self._lock:
            sellers = self._data["sellers"]
            for uid, name in found.items():
                if uid == self._data["self"]:
                    continue
                if uid in sellers:
                    sellers[uid]["name"] = name or sellers[uid]["name"]
                    continue
                if sum(1 for s in sellers.values() if not s.get("removed")) >= MAX_SELLERS:
                    break
                self._put(uid, name, "top")
            self._data["topChecked"] = iso(self._now())

    # --- the report ---

    def snapshot(self) -> dict:
        with self._lock:
            data = copy.deepcopy(self._data)
            running = self._running
        ours = [o for o in self.ours() if o.game_id == GAME_ID and o.category == CATEGORY and o.item_id]
        days = sorted(data["days"])[-WINDOW_DAYS:]
        me = data["self"]

        sellers = []
        for uid, seller in data["sellers"].items():
            if uid == me:
                continue
            seen = on = units = 0
            usd = 0.0
            hours = [0] * 24
            for day in days:
                c = data["days"][day]["sellers"].get(uid)
                if c:
                    seen, on, units, usd = seen + c["seen"], on + c["on"], units + c["units"], usd + c["usd"]
                    hours = [a + b for a, b in zip(hours, c["hours"])]
            busiest = [h for h, n in sorted(enumerate(hours), key=lambda hn: -hn[1]) if n][:4] if on < seen else []
            entry = {**seller, "starred": bool(seller.get("starred")), "seen": seen,
                     "online": round(100 * on / seen) if seen else None, "busiest": busiest, "units": units,
                     "usd": round(usd, 2)}
            if entry["starred"]:
                entry["items"] = self._shop_items(data, uid, days)
            sellers.append(entry)
        sellers.sort(key=lambda s: (s["removed"], not s["starred"], -s["usd"], -(s["ratings"] or 0)))

        sold: dict[str, list] = {}
        mine_sold: dict[str, list] = {}
        for day in days:
            for target, source in ((sold, data["days"][day]["items"]), (mine_sold, data["days"][day]["mine"])):
                for key, (units, usd) in source.items():
                    sums = target.setdefault(key, [0, 0.0])
                    sums[0] += units
                    sums[1] += usd
        prices: dict[str, list[float]] = {}
        shops: dict[str, set] = {}
        for uid, stock in data["stock"].items():
            if uid == me or data["sellers"].get(uid, {}).get("removed"):
                continue
            for qty, price, key, size in stock.values():
                if price > 0 and qty > 0:
                    prices.setdefault(key, []).append(price / max(1, size))
                    shops.setdefault(key, set()).add(uid)
        mine_by_key: dict[str, dict] = {}
        for offer in ours:
            size = bundle_size(offer.title, offer.environment_values[-1] if offer.environment_values else "")
            each = offer.price / size
            best = mine_by_key.get(offer.item_id)
            if best is None or (offer.is_listed, -each) > (best["listed"], -best["each"]):
                mine_by_key[offer.item_id] = {"offer": offer.id, "title": offer.title, "price": offer.price,
                                              "each": round(each, 6), "size": size, "state": offer.state,
                                              "quantity": offer.quantity, "listed": offer.is_listed,
                                              "name": offer.environment_values[-1] if offer.environment_values else "",
                                              "kind": offer.environment_values[0] if len(offer.environment_values) > 1 else ""}

        rows = []
        for key in set(sold) | set(prices) | set(mine_by_key):
            kind, name, picture = data["names"].get(key) or ["", "", ""]
            ours_row = mine_by_key.get(key)
            if ours_row and not name:
                kind, name = ours_row["kind"], ours_row["name"]
            units, usd = sold.get(key, [0, 0.0])
            each = sorted(prices.get(key, []))
            if len(each) >= 3:
                middle = statistics.median(each)
                each = [p for p in each if p >= middle * OUTLIER_SHARE] or each
            row = {"key": key, "kind": kind, "name": name, "picture": picture, "units": units, "usd": round(usd, 2),
                   "soldEach": round(usd / units, 6) if units else None, "shops": len(shops.get(key, ())),
                   "low": round(each[0], 6) if each else None,
                   "median": round(statistics.median(each), 6) if each else None,
                   "mineUnits": mine_sold.get(key, [0, 0.0])[0], "mineUsd": round(mine_sold.get(key, [0, 0.0])[1], 2),
                   "ours": ours_row}
            action, suggest_each = advise(row)
            row["action"] = action
            row["suggestEach"] = round(suggest_each, 6) if suggest_each else None
            size = ours_row["size"] if ours_row else 1
            row["suggest"] = offer_price(suggest_each, size) if suggest_each else None
            if row["suggest"] == 0:
                row["action"], row["suggest"], row["suggestEach"] = "", None, None
            rows.append(row)
        rows.sort(key=lambda r: (-r["usd"], -r["units"], r["name"]))
        return {"sellers": sellers, "items": rows, "days": len(days), "checked": data["checked"],
                "topChecked": data["topChecked"], "starChecked": data["starChecked"], "passes": data["passes"],
                "problem": data["problem"], "running": running, "self": me,
                "starMinutes": self.star_seconds // 60, "passMinutes": self.pass_seconds // 60}

    @staticmethod
    def _shop_items(data: dict, uid: str, days: list[str]) -> list[dict]:
        """What one shop sold in these days, best earner first: one row per item, or per bundle title."""
        sums: dict[str, list] = {}
        for day in days:
            for key, (offers, units, usd) in (data["days"][day].get("shops") or {}).get(uid, {}).items():
                total = sums.setdefault(key, [0, 0, 0.0])
                total[0] += offers
                total[1] += units
                total[2] += usd
        listed: dict[str, float] = {}
        for qty, price, key, size in (data["stock"].get(uid) or {}).values():
            if price > 0:
                listed[key] = min(listed.get(key, price), price)
        rows = []
        for key, (offers, units, usd) in sums.items():
            kind, name, picture = data["names"].get(key) or ["", "", ""]
            rows.append({"key": key, "kind": kind, "name": name or key, "picture": picture, "offers": offers,
                         "units": units, "usd": round(usd, 2), "each": round(usd / offers, 4) if offers else None,
                         "bundle": key.startswith("t:")})
        rows.sort(key=lambda r: (-r["usd"], -r["offers"], r["name"]))
        return rows[:SHOP_TOP]

    # --- the loop ---

    def _guarded(self, name, work) -> None:
        with self._lock:
            self._running = True
        try:
            work()
        except MarketError as error:
            log.warning("rivals %s: %s", name, error)
            with self._lock:
                self._data["problem"] = str(error)
        except Exception as error:  # never take the process down
            log.exception("rivals %s stopped: %s", name, error)
            with self._lock:
                self._data["problem"] = f"Rival {name} failed: {error}"
        finally:
            with self._lock:
                self._running = False
        self._save()

    def _top_due(self) -> bool:
        last = self._data.get("topChecked")
        if not last:
            return True
        try:
            then = datetime.strptime(last[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        except ValueError:
            return True
        return self._now() - then >= timedelta(hours=TOP_EVERY_HOURS)

    def run(self) -> None:
        self._stop.wait(60)  # let the market hub's first pass find your offers and your shop id
        next_pass = 0.0
        while not self._stop.is_set():
            if time.monotonic() >= next_pass:
                started = time.monotonic()
                if self._top_due():
                    self._guarded("top", self.top_pass)
                self._guarded("pass", self.watch_pass)
                next_pass = started + self.pass_seconds
            if self.star_due():
                self._guarded("star", self.star_pass)
            wait = next_pass - time.monotonic()
            if self._next_star is not None and self._starred():
                wait = min(wait, (self._next_star - self._now()).total_seconds())
            self._poke.wait(max(30.0, wait))
            self._poke.clear()

    def start(self) -> threading.Thread:
        thread = threading.Thread(target=self.run, daemon=True, name="rival watch")
        thread.start()
        log.info("rival watch: shops every %d min, starred every %d min, top shops every %d h",
                 self.pass_seconds // 60, self.star_seconds // 60, TOP_EVERY_HOURS)
        return thread

    def stop(self) -> None:
        self._stop.set()
        self._poke.set()
