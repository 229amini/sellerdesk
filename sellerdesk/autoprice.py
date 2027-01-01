"""Auto price: keeps chosen offers one cent under the cheapest seller who holds real stock.

Eldorado takes 5 decimals below a cent, so against a seller at $0.01 or less the step is a fraction of a cent.

A seller with only a few units is left out on purpose: they sell out fast, and a price pinned under them
would leave you at the bottom once they are gone. "Real stock" is a bar you set per offer (default: 100
units; more for items sold in bulk). Huge, never-ending stocks count like any other: if you sit
above them, you are never the one buyers see.

Rivals count at the price Eldorado itself shows under "Cheapest first". Their titles are never read for a pack
size: sellers write anything there ("x150 ducks=1.05M"), and one misread title would pull your price to its floor.

The price moves both ways, never under your floor, your cost or Eldorado's smallest order ($0.05 for
the minimum quantity), and stays put when no seller clears the bar.
"""

from __future__ import annotations

import copy
import json
import logging
import math
import os
import re
import threading
import time
from datetime import datetime, timezone

from .market import (MINE, MarketError, filter_of, inner, iso, money, part, results, text,
                     whole)

log = logging.getLogger("sellerdesk")

STEP = 0.01             # how far under the reference seller you go; see step_under for prices of a cent or less
SMALLEST_ORDER = 0.05   # Eldorado refuses an offer whose price x minimum quantity is under this
BAR = 100               # "real stock" when the offer has no bar of its own
PAGES = 6               # listing pages read per offer (300 rows), cheapest first
KEEP_LOG = 200
WAKE_DELAY = 5          # seconds after a rule change before the pass that applies it
LOOK_SECONDS = 15       # between passes: how often to look for an offer that went live again
RETRY_SECONDS = 60      # an offer Eldorado didn't answer for gets one more try after this


def item_name(title: str) -> str:
    """The item's name from an offer title: "Snowball x1 | ARC Raiders | Fast Delivery" -> "Snowball"."""
    name = (title or "").split("|")[0]
    name = re.sub(r"^\s*(?:x\s*\d+|\d+\s*[x×*])\s*", "", name, flags=re.I)
    name = re.sub(r"\s*(?:x\s*\d+|\d+\s*[x×*]|[x×]\s*\d+)\s*$", "", name, flags=re.I)
    return name.strip()


def names_item(title: str, name: str) -> bool:
    return bool(name) and re.search(r"(?<![A-Za-z])" + re.escape(name) + r"s?(?![A-Za-z])", title or "", re.I) is not None


_MARKED_SIZE = re.compile(r"(?<![\w.])(?:[x×]\s?(\d{1,5})(?![\d.,])|(\d{1,5})\s?[x×](?![a-z]))", re.I)


def pack_size(title: str, name: str) -> int:
    """How many items one unit of your own offer holds, read only from a clear marker: "x30", "30x", "30 Snowball".

    Stricter than market.bundle_size on purpose ("comp3 or silencer 3" is not a pack of 3).
    """
    title = title or ""
    match = _MARKED_SIZE.search(title)
    if match:
        return max(1, int(match.group(1) or match.group(2)))
    if name:
        match = re.search(r"(?<![\w.])(\d{1,5})\s+" + re.escape(name), title, re.I)
        if match:
            return max(1, int(match.group(1)))
    return 1


def step_under(price: float) -> float:
    """How far under this price to go. A whole cent off $0.01 leaves nothing, so cheap items move in finer steps."""
    if price >= 2 * STEP - 1e-9:
        return STEP
    return 0.0001 if price >= 0.001 - 1e-9 else 0.00001


def price_down(value: float) -> float:
    """Rounded down to what Eldorado takes: 2 decimals, 5 below a cent."""
    scale = 100 if value >= STEP - 1e-9 else 100000
    return math.floor(value * scale + 1e-6) / scale


def price_up(value: float) -> float:
    scale = 100 if value >= STEP - 1e-9 else 100000
    return math.ceil(value * scale - 1e-6) / scale


def shown(price: float) -> str:
    return f"{price:.2f}" if price >= STEP - 1e-9 else f"{price:.5f}".rstrip("0")


def _number(value, kind, low):
    if value is None or value == "":
        return None
    try:
        number = kind(str(value).replace(",", ".")) if kind is float else int(float(str(value)))
    except (TypeError, ValueError):
        raise ValueError(f"{value!r} isn't a number") from None
    if not math.isfinite(number) or number < low:
        raise ValueError(f"{value!r} is too small")
    return number


def decide(offer, rows: list, rule: dict, cost: float | None) -> dict:
    """Works out one offer's price from the public listing rows (cheapest first). Pure: no calls."""
    leaf = len(offer.environment_values) > 1
    name = (rule.get("name") or "").strip() or (offer.environment_values[-1] if leaf else item_name(offer.title))
    bar = rule.get("big") or BAR
    mine_size = pack_size(offer.title, name)
    best = None
    for raw in rows:
        row = inner(raw)
        if text(row, "id") == offer.id or (offer.seller_id and text(row, "userId") == offer.seller_id):
            continue
        title = text(row, "offerTitle")
        if not leaf and not names_item(title, name):
            continue
        stock = whole(row, "quantity")
        price = money(row, "pricePerUnitInUSD")
        if stock < bar or price <= 0:
            continue
        if best is None or price < best["price"]:
            user = part(raw, "user")
            best = {"seller": text(user, "username") if user else "", "price": price, "each": price, "stock": stock}
    result = {"name": name, "bar": bar, "price": offer.price, "reference": best, "target": None, "limit": None}
    if best is None:
        result["note"] = f"No seller has {bar}+ in stock, so the price stays."
        return result
    rival = best["each"] * mine_size
    target = price_down(rival - step_under(rival))
    # Eldorado sets the minimum quantity from the price by itself. Below a cent the one you have now would hold the
    # price where it is (5 at $0.01), so there the whole stock is the limit: it has to cover one smallest order.
    least = max(1, offer.min_quantity, offer.quantity if target < STEP else 1)
    lows = [("minimum", price_up(SMALLEST_ORDER / least))]
    if rule.get("floor") is not None:
        lows.append(("floor", price_up(float(rule["floor"]))))
    if cost is not None:
        lows.append(("cost", price_up(cost)))
    limit, low = max(lows, key=lambda pair: pair[1])
    if target < low:
        target, result["limit"] = low, limit
    result["target"] = round(target, 5)
    return result


class AutoPrice:
    """Runs the rule for every offer that has it on, every few minutes, on its own thread and call gate."""

    def __init__(self, api, path: str, own_offers, cost_of=lambda offer_id: None, minutes: int = 30,
                 now=lambda: datetime.now(timezone.utc)):
        self.api = api
        self.path = path
        self.own_offers = own_offers
        self.cost_of = cost_of
        self.seconds = max(60, int(minutes) * 60)
        self._now = now
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._idle: set[str] = set()         # rule on, but not live at the last look
        self._failed: dict[str, str] = {}    # offer id -> why its last check failed
        self._said: dict[str, tuple] = {}    # offer id -> the outcome last written to the log
        self._data = self._load()

    # --- persistence ---

    def _load(self) -> dict:
        data = {"rules": {}, "results": {}, "log": [], "checked": None, "problem": None}
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except (OSError, ValueError) as error:
            log.warning("autoprice: could not read %s (%s), starting fresh", self.path, error)
            return data
        if isinstance(saved, dict):
            for key in data:
                if isinstance(saved.get(key), type(data[key])):
                    data[key] = saved[key]
        return data

    def _save(self) -> None:
        try:
            with self._lock:
                body = json.dumps(self._data)
            directory = os.path.dirname(self.path)
            if directory:
                os.makedirs(directory, exist_ok=True)
            with open(self.path + ".new", "w", encoding="utf-8") as file:
                file.write(body)
            os.replace(self.path + ".new", self.path)
        except OSError as error:
            log.warning("autoprice: could not save %s: %s", self.path, error)

    # --- API ---

    def view(self) -> dict:
        with self._lock:
            reply = copy.deepcopy(self._data)
        reply["minutes"] = self.seconds // 60
        return reply

    def set_rule(self, offer_id: str, body: dict) -> dict:
        """Turns the rule on or off for one offer and sets its floor, bar and item name (blank = default)."""
        if not re.fullmatch(r"[\w-]{1,64}", offer_id or ""):
            raise ValueError("bad offer id")
        with self._lock:
            rule = dict(self._data["rules"].get(offer_id) or {})
        if "on" in body:
            rule["on"] = body.get("on") is True
        if "floor" in body:
            rule["floor"] = _number(body.get("floor"), float, 0.0001)
        if "big" in body:
            rule["big"] = _number(body.get("big"), int, 1)
        if "name" in body:
            rule["name"] = str(body.get("name") or "").strip()[:80]
        if "title" in body:
            rule["title"] = str(body.get("title") or "")[:200]
        rule.setdefault("on", False)
        with self._lock:
            self._data["rules"][offer_id] = rule
            if not rule["on"]:
                self._data["results"].pop(offer_id, None)
        self._save()
        if rule["on"]:
            self._wake.set()
        return self.view()

    # --- work ---

    def _rows(self, offer, name: str, rule: dict) -> list:
        """The listing, cheapest first like the site, read only as far as the first seller who counts."""
        rows = []
        for page in range(1, PAGES + 1):
            query = filter_of(offer, page)
            if len(offer.environment_values) <= 1 and name:
                query["searchQuery"] = name   # a one-level kind ("Other") holds many items; narrow it by name
            query["offerSortingCriterion"] = "Price"
            query["isAscending"] = "true"
            reply = self.api.listing(query)
            read = results(reply)
            rows.extend(read)
            if (not read or page >= min(whole(reply, "totalPages"), PAGES)
                    or decide(offer, read, rule, None)["reference"]):
                break
        return rows

    def quote(self, offer_id: str) -> dict:
        """The price this offer would get right now, by its own rule. Writes nothing; works for a closed offer."""
        with self._lock:
            rule = dict(self._data["rules"].get(offer_id) or {})
        offer = next((o for o in self.own_offers() if o.id == offer_id), None)
        if offer is None:
            raise ValueError("This offer isn't in your list yet.")
        if offer.is_currency or offer.currency != "USD":
            raise ValueError("Only item offers priced in USD are priced automatically.")
        return self._look(offer, rule)

    def _look(self, offer, rule: dict) -> dict:
        leaf = len(offer.environment_values) > 1
        name = (rule.get("name") or "").strip() or (offer.environment_values[-1] if leaf else item_name(offer.title))
        return decide(offer, self._rows(offer, name, rule), rule, self.cost_of(offer.id))

    def one(self, offer, rule: dict) -> dict:
        result = self._look(offer, rule)
        result["at"] = iso(self._now())
        result["changed"] = False
        target = result["target"]
        if target is not None and abs(target - offer.price) >= 0.000005:
            self.api.signed_write("PUT", f"{MINE}/{offer.id}/price", {"amount": target, "currency": offer.currency})
            result["changed"] = True
            ref = result["reference"] or {}
            entry = {"at": result["at"], "offer": offer.id, "title": offer.title, "from": offer.price, "to": target,
                     "seller": ref.get("seller", ""), "each": ref.get("each"), "stock": ref.get("stock"),
                     "limit": result["limit"]}
            with self._lock:
                self._data["log"] = ([entry] + self._data["log"])[:KEEP_LOG]
            log.info("autoprice: %s %s -> %s (%s)", offer.title, shown(offer.price), shown(target),
                     result["limit"] or ref.get("seller", ""))
            offer.price = target   # the hub's copy is a few minutes old; don't move it twice before it refreshes
        return result

    def run_pass(self, only: set | None = None) -> bool:
        """One pass over the offers with the rule on (or just `only`). False when your offers aren't read yet."""
        with self._lock:
            rules = {k: dict(v) for k, v in self._data["rules"].items() if v.get("on")}
        self._idle &= set(rules)
        self._failed = {k: v for k, v in self._failed.items() if k in rules}
        if not rules:
            return True
        offers = {offer.id: offer for offer in self.own_offers()}
        if not offers:
            return False   # the market hub hasn't read your offers yet
        for offer_id, rule in rules.items():
            if self._stop.is_set():
                return True
            if only is not None and offer_id not in only:
                continue
            offer = offers.get(offer_id)
            self._failed.pop(offer_id, None)
            self._idle.discard(offer_id)
            if offer is None:
                self._idle.add(offer_id)
                result = {"at": iso(self._now()), "note": "This offer isn't in your list.", "target": None}
            elif not self._priced(offer):
                self._idle.add(offer_id)
                result = {"at": iso(self._now()), "target": None,
                          "note": "Only live item offers priced in USD are priced automatically."}
            else:
                try:
                    result = self.one(offer, rule)
                except MarketError as error:
                    self._failed[offer_id] = str(error)
                    result = {"at": iso(self._now()), "target": None, "note": str(error)}
            self._say(offer_id, offer.title if offer else rule.get("title") or offer_id, result)
            with self._lock:
                if offer_id in self._data["rules"] and self._data["rules"][offer_id].get("on"):
                    self._data["results"][offer_id] = result
        with self._lock:
            if only is None:
                self._data["checked"] = iso(self._now())
            self._data["problem"] = next(iter(self._failed.values()), None)
        return True

    @staticmethod
    def _priced(offer) -> bool:
        return offer.is_listed and not offer.is_currency and offer.currency == "USD"

    def _say(self, offer_id: str, title: str, result: dict) -> None:
        """Logs a check that left the price alone, once per outcome, so a price that stood still can be explained."""
        ref = result.get("reference") or {}
        outcome = (ref.get("seller"), ref.get("each"), result.get("target"), result.get("limit"), result.get("note"))
        if self._said.get(offer_id) == outcome:
            return
        self._said[offer_id] = outcome
        if result.get("changed"):
            return   # one() has logged the change
        if ref:
            log.info("autoprice: %s stays %s (%s at %s with %d in stock%s)", title, shown(result["target"]),
                     ref["seller"], shown(ref["each"]), ref["stock"], f", your {result['limit']}" if result["limit"] else "")
        else:
            log.info("autoprice: %s not priced: %s", title, result.get("note"))

    def _back(self) -> set:
        """Offers that weren't live at the last look and are now: they came back at their old price."""
        if not self._idle:
            return set()
        return {offer.id for offer in self.own_offers() if offer.id in self._idle and self._priced(offer)}

    def _guarded(self, only: set | None = None) -> bool:
        ready = True
        try:
            ready = self.run_pass(only)
        except Exception as error:  # never take the process down
            log.exception("autoprice pass failed: %s", error)
            with self._lock:
                self._data["problem"] = f"Auto price failed: {error}"
        self._save()
        return ready

    def _rest(self, until: float, retry_at: float) -> None:
        """Waits for the next pass; meanwhile prices offers that came back and retries failed ones once."""
        while not self._stop.is_set():
            left = until - time.monotonic()
            if left <= 0:
                return
            if self._wake.wait(min(LOOK_SECONDS, left)):
                self._wake.clear()
                self._stop.wait(WAKE_DELAY)
                return
            due = self._back()
            if self._failed and time.monotonic() >= retry_at:
                due |= set(self._failed)
                retry_at = math.inf
            if due:
                self._guarded(due)

    def run(self) -> None:
        while not self._stop.is_set():
            started = time.monotonic()
            ready = self._guarded()
            now = time.monotonic()
            if ready:   # counted from the start of the pass, so the time it takes doesn't push the next one back
                log.info("autoprice: pass done in %d s, %d failed", now - started, len(self._failed))
            self._rest(started + self.seconds if ready else now + 60, now + RETRY_SECONDS)

    def start(self) -> threading.Thread:
        thread = threading.Thread(target=self.run, daemon=True, name="autoprice")
        thread.start()
        log.info("autoprice: every %d min", self.seconds // 60)
        return thread

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
