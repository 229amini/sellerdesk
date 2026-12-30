"""Finance ledger shared by every desktop PC: who owns which units of an order, and what they were paid.

Eldorado's order API has no fee field, so each order's net comes from the sales export
(GET /api/v1/orders/me/sold-order-data, CSV). An order whose line in the export can be told apart gets
its exact net; the rest get an estimate from the fee rate the export shows for that kind of goods.
"""

from __future__ import annotations

import copy
import csv
import io
import json
import logging
import math
import os
import secrets
import shutil
import threading
import time
from datetime import date, datetime, timedelta, timezone

log = logging.getLogger("sellerdesk")

BOM = chr(0xFEFF)
FALLBACK_FEES = {"Items": 0.15, "Currency": 0.05}
MATCH_TOLERANCE = 0.005
MATCH_DAYS = 10
SYNC_DAYS = 45
SYNC_SECONDS = 30 * 60
FIRST_SYNC_SECONDS = 60


MAX_AMOUNT = 1e9
MAX_UNITS = 10_000_000_000
MAX_NOTE = 300
MAX_FEES = 12
KEEP_CLAIMS = 1000     # team claims remembered, so one read twice changes nothing
MONEY_DIGITS = 4       # an order's fee cuts and the amount shared, before the balance rounds to cents
# The fees a new ledger starts with once you open Fees; rates are parts of one (0.15 is 15%).
DEFAULT_FEES = [
    {"id": "eldorado", "name": "Eldorado", "items": 0.15, "currency": 0.10},
    {"id": "withdraw", "name": "Withdrawal", "items": 0.0, "currency": 0.0},
    {"id": "manage", "name": "Management", "items": 0.05, "currency": 0.05},
]
UNIT_DIGITS = 6        # 33.3333% of a one-unit order is 0.333333 units
UNIT_SLACK = 1e-9      # float sums like 0.1 + 0.2 must not read as "more than the order"


class NotFound(LookupError):
    """An id that isn't in the ledger. The dashboard answers 404."""


class Conflict(Exception):
    """The order or person changed since the caller read it. The dashboard answers 409."""


def fee_group(category: str) -> str:
    """Order category Currency matches the export's Currency, anything else its Items."""
    return "Currency" if (category or "").strip() == "Currency" else "Items"


def _number(value, name: str) -> float:
    try:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError
        number = float(value)
    except (ValueError, OverflowError):
        raise ValueError(f"{name} must be a number") from None
    if abs(number) > MAX_AMOUNT:
        raise ValueError(f"{name} is too large")
    return number


def _whole(value, name: str) -> int:
    try:
        if (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
                or value != int(value)):
            raise ValueError
    except (ValueError, OverflowError):
        raise ValueError(f"{name} must be a whole number") from None
    if abs(value) > MAX_UNITS:
        raise ValueError(f"{name} is too large")
    return int(value)


def _units(value, name: str) -> int | float:
    """A share's units: a part of a unit is allowed (0.5 of a one-unit order), kept to UNIT_DIGITS places.

    Whole numbers stay int, so a ledger with no split units reads the same as before.
    """
    number = round(_number(value, name), UNIT_DIGITS)
    if abs(number) > MAX_UNITS:
        raise ValueError(f"{name} is too large")
    return int(number) if number == int(number) else number


def _is_units(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _check(current, expect) -> None:
    """expect is the 'changed' value the caller saw, or None to skip the check."""
    if expect is not None and int(current or 0) != expect:
        raise Conflict("Changed on another PC. Check it and save again.")


def _valid_order(order) -> bool:
    try:
        return (isinstance(order, dict) and isinstance(order.get("shares", []), list)
                and all(isinstance(s, dict) and isinstance(s.get("person"), str)
                        and _is_units(s.get("units")) for s in order.get("shares", []))
                and isinstance(order.get("quantity", 0), int)
                and isinstance(order.get("net", 0.0), (int, float)))
    except (TypeError, AttributeError):
        return False


def _valid_person(person) -> bool:
    return isinstance(person, dict) and isinstance(person.get("id"), str) and isinstance(person.get("name"), str)


def _valid_cost(cost) -> bool:
    return (isinstance(cost, dict) and isinstance(cost.get("cost"), (int, float))
            and not isinstance(cost.get("cost"), bool))


def _valid_buyer(buyer) -> bool:
    return isinstance(buyer, dict) and isinstance(buyer.get("name"), str) and isinstance(buyer.get("note"), str)


def _valid_payment(payment) -> bool:
    return (isinstance(payment, dict) and isinstance(payment.get("id"), str)
            and isinstance(payment.get("person"), str) and isinstance(payment.get("amount"), (int, float))
            and not isinstance(payment.get("amount"), bool))


def _valid_fee(fee) -> bool:
    return (isinstance(fee, dict) and isinstance(fee.get("id"), str) and isinstance(fee.get("name"), str)
            and _is_units(fee.get("items")) and _is_units(fee.get("currency")))


def _valid_claim(claim) -> bool:
    return isinstance(claim, dict) and _is_units(claim.get("at"))


def _valid_skip(people) -> bool:
    return isinstance(people, dict) and all(isinstance(on, bool) for on in people.values())


def _valid_each_log(entries) -> bool:
    try:
        return bool(entries) and isinstance(entries, list) and all(
            (e["each"] is None or _is_units(e["each"])) and (e["from"] == "" or parse_moment(e["from"]))
            for e in entries)
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def _string(value, name: str, required=False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise ValueError(f"{name} must be text")
    value = value.strip()
    if required and not value:
        raise ValueError(f"{name} is required")
    return value


def _offset(value) -> int:
    """Minutes east of UTC on the PC that sent the request; 0 when missing."""
    if value is None:
        return 0
    minutes = _whole(value, "tz")
    if abs(minutes) > 14 * 60:
        raise ValueError("tz must be within 14 hours of UTC")
    return minutes


def _each(value, name: str = "each") -> float | None:
    """A price per unit for the fee sums; null or missing forgets it."""
    if value is None:
        return None
    number = _number(value, name)
    if number <= 0:
        raise ValueError(f"{name} must be above zero")
    return number


def _utc(now: datetime | None) -> str:
    """The moment as the ledger keeps it: UTC, to the millisecond."""
    moment = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _day(value: str, name: str) -> str:
    """A calendar day as yyyy-MM-dd; returned as given, so it still compares as text."""
    try:
        if len(value) != 10:
            raise ValueError
        date.fromisoformat(value)
    except ValueError:
        raise ValueError(f"{name} must be yyyy-MM-dd") from None
    return value


def parse_moment(value: str) -> datetime:
    """ISO date or date-time. A time without a zone is taken as UTC."""
    text = value.strip()
    if text.endswith("Z") or text.endswith("z"):
        text = text[:-1] + "+00:00"
    # Python before 3.11 can't read 7 fractional digits, which .NET writes.
    if "." in text:
        head, _, rest = text.partition(".")
        digits = ""
        while rest and rest[0].isdigit():
            digits, rest = digits + rest[0], rest[1:]
        text = f"{head}.{digits[:6].ljust(6, '0')}{rest}"
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        moment = datetime.strptime(text, "%Y-%m-%d %H:%M:%S")
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc)


def parse_sales(text: str) -> list[dict]:
    """Rows of the sales export: {when (date), amount, fees, net, group}. Bad rows are skipped."""
    rows = []

    def amount(value):
        return float((value or "0").replace(",", "").replace("$", "").strip() or 0)

    for row in csv.DictReader(io.StringIO((text or "").lstrip(BOM))):
        try:
            when = parse_moment(row.get("Order Date") or "").date()
            rows.append({
                "when": when,
                "amount": amount(row.get("Amount $")),
                "fees": amount(row.get("Seller Fees $")),
                "net": amount(row.get("Net Income $")),
                "group": fee_group(row.get("Category") or ""),
            })
        except (ValueError, TypeError):
            continue
    return rows


def fee_rates(sales: list[dict]) -> dict:
    rates = dict(FALLBACK_FEES)
    for group in rates:
        amount = sum(row["amount"] for row in sales if row["group"] == group)
        fees = sum(row["fees"] for row in sales if row["group"] == group)
        if amount > 0:
            rates[group] = fees / amount
    return rates


class Ledger:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._data = self._load()

    # ---------- storage ----------

    @staticmethod
    def _empty() -> dict:
        # costs: what one sold unit of an offer costs you, by offer id. buyers: your notes, by lower-cased name.
        # feesOn: False keeps the old rule (people share the order's net after Eldorado's fee). Once fees are
        # saved, every order pays every fee: its share base is its total (or units times a price per unit: the
        # order's own in orderEach, by order id, else the one its offer had when the order was placed) less each
        # fee's rate for items or currency. offerEach is each offer's price now, by offer id; offerEachLog is
        # its history, oldest first: {"from": UTC time, "each": price or None}, where from "" means always.
        # A person with salePrice on is counted at what the buyer paid, whatever price per unit you set: from the
        # orders placed after you turned it on (saleLog holds each change). orderSkip says it for one order,
        # {order id: {person id: True or False}}, and comes first.
        # claims: the last team claim used for an order (see apply_claim), by order id.
        return {"revision": 0, "people": [], "orders": {}, "payments": [], "feeRates": dict(FALLBACK_FEES),
                "costs": {}, "buyers": {}, "feesOn": False, "fees": copy.deepcopy(DEFAULT_FEES),
                "orderEach": {}, "offerEach": {}, "offerEachLog": {}, "orderSkip": {}, "claims": {}}

    def _load(self) -> dict:
        data = self._empty()
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except ValueError as error:
            # Keep the damaged file for a person to look at; never write over it.
            aside = f"{self.path}.bad-{int(time.time())}"
            log.error("ledger: could not read %s (%s), moved it to %s", self.path, error, aside)
            try:
                os.replace(self.path, aside)
            except OSError:
                pass
            return data
        # Any other OSError (permissions, a busy disk) propagates: starting empty would hide the money records.
        if isinstance(saved, dict):
            for key in data:
                if key in saved and isinstance(saved[key], type(data[key])):
                    data[key] = saved[key]
        # One damaged record must not break every read, so leave it out and keep the whole file aside.
        dropped = 0
        for key, valid in (("people", _valid_person), ("payments", _valid_payment), ("fees", _valid_fee)):
            kept = [item for item in data[key] if valid(item)]
            dropped += len(data[key]) - len(kept)
            data[key] = kept
        for part, valid in (("orders", _valid_order), ("costs", _valid_cost), ("buyers", _valid_buyer),
                            ("orderEach", _is_units), ("offerEach", _is_units),
                            ("offerEachLog", _valid_each_log), ("orderSkip", _valid_skip), ("claims", _valid_claim)):
            for key in [key for key, item in data[part].items() if not valid(item)]:
                data[part].pop(key)
                dropped += 1
        if dropped:
            aside = f"{self.path}.bad-{int(time.time())}"
            log.error("ledger: left out %d damaged record(s); the original file is kept as %s", dropped, aside)
            shutil.copyfile(self.path, aside)
        return data

    def _write(self, data: dict) -> None:
        directory = os.path.dirname(self.path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        fresh = self.path + ".new"
        with open(fresh, "w", encoding="utf-8") as file:
            json.dump(data, file, indent=1)
            file.flush()
            os.fsync(file.fileno())
        os.replace(fresh, self.path)
        if hasattr(os, "O_DIRECTORY"):  # make the rename itself survive a power cut (POSIX only)
            try:
                handle = os.open(directory or ".", os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(handle)
                finally:
                    os.close(handle)
            except OSError:
                pass

    def _change(self, edit):
        """Run edit on a copy, save it, then make it current, so a failed save changes nothing."""
        with self._lock:
            data = copy.deepcopy(self._data)
            result = edit(data)
            self._reprice(data)
            data["revision"] = int(data.get("revision", 0)) + 1
            self._write(data)
            self._data = data
            return result, data["revision"]

    # ---------- reads ----------

    @property
    def revision(self) -> int:
        with self._lock:
            return self._data["revision"]

    def snapshot(self) -> dict:
        with self._lock:
            data = copy.deepcopy(self._data)
        self._reprice(data)   # a ledger saved by an older version has no share base on its orders yet
        return {"revision": data["revision"], "people": data["people"], "orders": data["orders"],
                "payments": data["payments"], "summary": self._summary(data), "feeRates": data["feeRates"],
                "costs": data["costs"], "buyers": data["buyers"], "feesOn": data["feesOn"], "fees": data["fees"],
                "orderEach": data["orderEach"], "offerEach": data["offerEach"],
                "offerEachLog": data["offerEachLog"], "orderSkip": data["orderSkip"]}

    def summary(self) -> list[dict]:
        with self._lock:
            data = copy.deepcopy(self._data)
        self._reprice(data)
        return self._summary(data)

    @staticmethod
    def _summary(data: dict) -> list[dict]:
        rows = {person["id"]: {"person": person["id"], "units": 0, "earned": 0.0, "paid": 0.0, "balance": 0.0,
                               "orders": 0} for person in data["people"]}
        for order in data["orders"].values():
            quantity = order.get("quantity") or 0
            for share in order.get("shares") or []:
                row = rows.get(share["person"])
                if row is None or quantity <= 0:
                    continue
                part = order["sale"] if order.get("sale") and share["person"] in order.get("skip", ()) else order
                net = part.get("pay", part.get("net")) or 0.0
                row["units"] += share["units"]
                row["earned"] += net * share["units"] / quantity
                row["orders"] += 1
        for payment in data["payments"]:
            row = rows.get(payment["person"])
            if row is not None:
                row["paid"] += payment["amount"]
        for row in rows.values():
            units = round(row["units"], UNIT_DIGITS)
            row["units"] = int(units) if units == int(units) else units
            row["earned"] = round(row["earned"], 2)
            row["paid"] = round(row["paid"], 2)
            row["balance"] = round(row["earned"] - row["paid"], 2)
        return list(rows.values())

    # ---------- people ----------

    @staticmethod
    def _name_free(data: dict, name: str, person_id: str = "") -> None:
        if any(p["name"].casefold() == name.casefold() and p["id"] != person_id for p in data["people"]):
            raise ValueError(f"{name} is already in the list")

    def add_person(self, name, note=None) -> tuple[dict, int]:
        person = {"id": "", "name": _string(name, "name", required=True), "note": _string(note, "note"),
                  "archived": False}

        def edit(data):
            self._name_free(data, person["name"])
            known = {p["id"] for p in data["people"]}
            person["id"] = secrets.token_hex(4)
            while person["id"] in known:
                person["id"] = secrets.token_hex(4)
            person["changed"] = int(data.get("revision", 0)) + 1
            data["people"].append(person)
            return dict(person)

        return self._change(edit)

    def update_person(self, person_id: str, fields: dict, expect: int | None = None,
                      now: datetime | None = None) -> tuple[dict, int]:
        changes = {}
        if "name" in fields:
            changes["name"] = _string(fields["name"], "name", required=True)
        if "note" in fields:
            changes["note"] = _string(fields["note"], "note")
        if "archived" in fields:
            if not isinstance(fields["archived"], bool):
                raise ValueError("archived must be true or false")
            changes["archived"] = fields["archived"]
        if "salePrice" in fields:
            if not isinstance(fields["salePrice"], bool):
                raise ValueError("salePrice must be true or false")
            changes["salePrice"] = fields["salePrice"]

        def edit(data):
            for person in data["people"]:
                if person["id"] == person_id:
                    _check(person.get("changed"), expect)
                    if "name" in changes:
                        self._name_free(data, changes["name"], person_id)
                    if changes.get("salePrice", False) != person.get("salePrice", False) and "salePrice" in changes:
                        person.setdefault("saleLog", []).append({"from": _utc(now), "on": changes["salePrice"]})
                    person.update(changes)
                    person["changed"] = int(data.get("revision", 0)) + 1
                    return dict(person)
            raise NotFound(f"no person {person_id}")

        return self._change(edit)

    # ---------- costs and buyer notes ----------

    def cost_of(self, offer_id: str) -> float | None:
        """What one unit of the offer costs you, or None if you never said."""
        with self._lock:
            entry = self._data["costs"].get(offer_id)
            return entry.get("cost") if isinstance(entry, dict) else None

    def set_cost(self, offer_id: str, body: dict) -> tuple[dict, int]:
        """What one sold unit of the offer costs you. A null or missing cost forgets it."""
        offer_id = _string(offer_id, "offer", required=True)
        raw = body.get("cost")
        cost = None if raw is None else _number(raw, "cost")
        if cost is not None and cost < 0:
            raise ValueError("cost can't be below zero")
        title = _string(body.get("title"), "title")[:200]

        def edit(data):
            if cost is None:
                data["costs"].pop(offer_id, None)
                return {"offer": offer_id, "cost": None}
            data["costs"][offer_id] = {"cost": cost, "title": title, "changed": int(data.get("revision", 0)) + 1}
            return {"offer": offer_id, **data["costs"][offer_id]}

        return self._change(edit)

    def set_buyer_note(self, name: str, body: dict) -> tuple[dict, int]:
        """Your note on a buyer, shared by every PC. An empty note removes it."""
        name = _string(name, "buyer", required=True)[:100]
        note = _string(body.get("note"), "note")
        if len(note) > MAX_NOTE:
            raise ValueError(f"keep the note under {MAX_NOTE} characters")
        key = name.casefold()

        def edit(data):
            if not note:
                data["buyers"].pop(key, None)
                return {"name": name, "note": ""}
            data["buyers"][key] = {"name": name, "note": note, "changed": int(data.get("revision", 0)) + 1}
            return dict(data["buyers"][key])

        return self._change(edit)

    # ---------- fees ----------

    @staticmethod
    def _stamp(data: dict, known) -> None:
        """Older ledger orders were saved without their offer id; the desktop sends what it knows of them."""
        if not isinstance(known, dict):
            return
        for order_id, facts in known.items():
            order = data["orders"].get(order_id)
            if order is None or not isinstance(facts, dict):
                continue
            offer = facts.get("offer")
            if isinstance(offer, str) and offer.strip() and not order.get("offer"):
                order["offer"] = offer.strip()[:100]
            if facts.get("request") is True:
                order["request"] = True

    def set_fees(self, body: dict) -> tuple[dict, int]:
        """The fee list. The first save switches the ledger to fee rules; orders already settled keep their numbers."""
        raw = body.get("fees")
        if not isinstance(raw, list):
            raise ValueError("fees must be a list")
        if len(raw) > MAX_FEES:
            raise ValueError(f"keep it to {MAX_FEES} fees")
        fees, ids, names = [], set(), set()
        for fee in raw:
            if not isinstance(fee, dict):
                raise ValueError("each fee needs a name and its rates")
            fee_id = _string(fee.get("id"), "fee id", required=True)
            if len(fee_id) > 20 or not fee_id.replace("-", "").replace("_", "").isalnum():
                raise ValueError("a fee id is up to 20 letters or digits")
            name = _string(fee.get("name"), "fee name", required=True)[:40]
            if fee_id in ids or name.casefold() in names:
                raise ValueError(f"{name} is in the list twice")
            ids.add(fee_id)
            names.add(name.casefold())
            rates = {}
            for group in ("items", "currency"):
                rate = _number(fee.get(group, 0), f"{name} rate")
                if not 0 <= rate < 1:
                    raise ValueError(f"{name}: a rate is from 0 to 99.99%")
                rates[group] = rate
            fees.append({"id": fee_id, "name": name, **rates})
        # Every order pays every fee, so together they must leave something to share.
        for group in ("items", "currency"):
            if sum(f[group] for f in fees) >= 1:
                raise ValueError(f"the {group} rates add up to 100% or more")
        tz = _offset(body.get("tz"))

        def edit(data):
            self._stamp(data, body.get("known"))
            if not data.get("feesOn"):
                # Orders inside an earlier settlement keep the amount that settlement paid out.
                self._reprice(data)
                for payment in data["payments"]:
                    if payment.get("from") and payment.get("until"):
                        self._freeze(data, payment, payment.get("tz", tz))
                data["feesOn"] = True
            data["fees"] = fees
            return {"fees": fees, "feesOn": True}

        return self._change(edit)

    def set_order_each(self, order_id: str, body: dict) -> tuple[dict, int]:
        """A price per unit for one order, like 1.10 for an order that sold at 1.20 each. Null forgets it."""
        order_id = _string(order_id, "order id", required=True)[:100]
        each = _each(body.get("each"))

        def edit(data):
            if each is None:
                data["orderEach"].pop(order_id, None)
            else:
                data["orderEach"][order_id] = each
            return {"order": order_id, "each": each}

        return self._change(edit)

    def set_order_skip(self, order_id: str, body: dict) -> tuple[dict, int]:
        """Whether one person is counted at what the buyer paid on this order. Null goes back to their own setting."""
        order_id = _string(order_id, "order id", required=True)[:100]
        person = _string(body.get("person"), "person", required=True)
        skip = body.get("skip")
        if skip is not None and not isinstance(skip, bool):
            raise ValueError("skip must be true, false or null")

        def edit(data):
            if not any(p["id"] == person for p in data["people"]):
                raise NotFound(f"no person {person}")
            people = data["orderSkip"].setdefault(order_id, {})
            if skip is None:
                people.pop(person, None)
            else:
                people[person] = skip
            if not people:
                del data["orderSkip"][order_id]
            return {"order": order_id, "person": person, "skip": skip}

        return self._change(edit)

    @staticmethod
    def _skips(data: dict, order_id: str, order: dict, person_id: str) -> bool:
        """The person is counted at what the buyer paid on this order, not at a price per unit you set."""
        own = data["orderSkip"].get(order_id, {}).get(person_id)
        if own is not None:
            return own
        entries = next((p.get("saleLog") for p in data["people"] if p["id"] == person_id), None)
        on = False
        try:
            placed = parse_moment(order["placed"])
            for entry in entries or []:
                if parse_moment(entry["from"]) <= placed:
                    on = entry["on"] is True
        except (ValueError, KeyError, TypeError, AttributeError):
            return False
        return on

    def set_offer_each(self, offer_id: str, body: dict, now: datetime | None = None) -> tuple[dict, int]:
        """A price per unit for the offer's orders placed from now on; an order's own price still wins.

        Orders placed before keep the price the offer had then. Null goes back to the sale price from now on.
        """
        offer_id = _string(offer_id, "offer", required=True)[:100]
        each = _each(body.get("each"))

        def edit(data):
            self._stamp(data, body.get("known"))   # older orders need their offer id to keep the price they had
            before = data["offerEach"].get(offer_id)
            if each == before:
                return {"offer": offer_id, "each": each}
            # A price set before the history was kept counted for every order, so it stays the first entry.
            entries = data["offerEachLog"].setdefault(offer_id, [{"from": "", "each": before}])
            entries.append({"from": _utc(now), "each": each})
            if each is None:
                data["offerEach"].pop(offer_id, None)
            else:
                data["offerEach"][offer_id] = each
            return {"offer": offer_id, "each": each}

        return self._change(edit)

    @staticmethod
    def _offer_each(data: dict, order: dict) -> float | None:
        """The price per unit the order's offer had when the order was placed."""
        offer = order.get("offer")
        if not offer:
            return None
        entries = data["offerEachLog"].get(offer)
        if not entries:
            return data["offerEach"].get(offer)
        try:
            placed = parse_moment(order["placed"])
        except (ValueError, KeyError, AttributeError):
            return data["offerEach"].get(offer)
        each = None
        for entry in entries:
            if entry["from"] == "" or parse_moment(entry["from"]) <= placed:
                each = entry["each"]
        return each

    @classmethod
    def _reprice(cls, data: dict) -> None:
        """Each order's share base: base (what the fees are worked on), cuts (each fee taken) and pay (what's shared).

        With a price per unit set, sale holds the same three for what the buyer paid, and skip the people counted
        at it. Each person gets their part of the units from their own numbers, so nobody else's share moves.
        A settled order (frozen) keeps the numbers it was settled with.
        """
        fees_on = data.get("feesOn")
        for order_id, order in data["orders"].items():
            if order.get("frozen"):
                continue
            total = order.get("total") or 0.0
            order.pop("sale", None)
            order.pop("skip", None)
            if not fees_on:
                net = order.get("net") or 0.0
                cut = round(total - net, MONEY_DIGITS)
                order["base"] = total
                order["cuts"] = [{"fee": "eldorado", "name": "Eldorado", "amount": cut}] if cut > 0 else []
                order["pay"] = net
                continue
            quantity = order.get("quantity") or 0
            each = data["orderEach"].get(order_id)
            if each is None:
                each = cls._offer_each(data, order)
            base = each * quantity if each is not None and quantity > 0 else total
            order.update(cls._after_fees(data, order, base))
            if abs(base - total) > 1e-9:
                order["sale"] = cls._after_fees(data, order, total)
                skip = [s["person"] for s in order.get("shares") or [] if cls._skips(data, order_id, order, s["person"])]
                if skip:
                    order["skip"] = skip

    @staticmethod
    def _after_fees(data: dict, order: dict, base: float) -> dict:
        group = "currency" if fee_group(order.get("category", "")) == "Currency" else "items"
        cuts = []
        for fee in data["fees"]:
            amount = round(base * fee[group], MONEY_DIGITS)
            if amount > 0:
                cuts.append({"fee": fee["id"], "name": fee["name"], "rate": fee[group], "amount": amount})
        return {"base": round(base, MONEY_DIGITS), "cuts": cuts,
                "pay": max(0.0, round(base - sum(c["amount"] for c in cuts), MONEY_DIGITS))}

    @staticmethod
    def _covers(payment: dict, order: dict, tz: int) -> bool:
        """The settlement pays for this order: its person has a share, and it was placed on the settled days
        (the paying PC's calendar days)."""
        if not any(s["person"] == payment["person"] for s in order.get("shares") or []):
            return False
        try:
            day = (parse_moment(order["placed"]) + timedelta(minutes=tz or 0)).date().isoformat()
        except (ValueError, KeyError, AttributeError):
            return False
        return payment["from"] <= day <= payment["until"]

    @classmethod
    def _settled(cls, data: dict, order: dict) -> bool:
        # Before fees are on, a settlement doesn't freeze its orders, so the payments count too.
        return bool(order.get("frozen")) or any(
            p.get("from") and p.get("until") and cls._covers(p, order, p.get("tz", 0)) for p in data["payments"])

    @classmethod
    def _freeze(cls, data: dict, payment: dict, tz: int) -> None:
        """Hold the numbers of the person's orders on the settled days."""
        for order in data["orders"].values():
            if cls._covers(payment, order, tz):
                order["frozen"] = True
                by = order.setdefault("frozenBy", [])
                if payment["id"] not in by:
                    by.append(payment["id"])

    # ---------- orders ----------

    def put_order(self, order_id: str, body: dict, expect: int | None = None) -> tuple[dict | None, int]:
        """Store an order's shares. An empty shares list removes the order; the result is then None.

        shares is required, so a body lost on the way can't read as "remove this order".
        """
        order_id = _string(order_id, "order id", required=True)
        if "shares" not in body:
            raise ValueError("shares is required (an empty list removes the order)")
        shares_in = body["shares"]
        if not isinstance(shares_in, list):
            raise ValueError("shares must be a list")
        if not shares_in:
            def remove(data):
                _check((data["orders"].get(order_id) or {}).get("changed"), expect)
                data["orders"].pop(order_id, None)
                return None

            return self._change(remove)

        order = self._order(body)
        return self._change(lambda data: self._store(data, order_id, order, expect))

    @staticmethod
    def _order(body: dict) -> dict:
        """A ledger order from what the caller knows of it, with its shares checked."""
        placed = _string(body.get("placed"), "placed", required=True)
        try:
            parse_moment(placed)
        except ValueError:
            raise ValueError("placed must be an ISO date and time") from None
        quantity = _whole(body.get("quantity"), "quantity")
        if quantity <= 0:
            raise ValueError("quantity must be positive")
        order = {
            "title": _string(body.get("title"), "title"),
            "placed": placed,
            "quantity": quantity,
            "total": _number(body.get("total"), "total"),
            "currency": _string(body.get("currency"), "currency") or "USD",
            "category": _string(body.get("category"), "category"),
            "offer": _string(body.get("offer"), "offer")[:100],
            "net": 0.0,
            "netExact": False,
            "shares": [],
        }
        if body.get("request") is True:
            order["request"] = True
        seen = set()
        for share in body["shares"]:
            if not isinstance(share, dict):
                raise ValueError("each share needs person and units")
            person = _string(share.get("person"), "share person", required=True)
            units = _units(share.get("units"), "share units")
            if units <= 0:
                raise ValueError("share units must be positive")
            if person in seen:
                raise ValueError("a person can have only one share per order")
            seen.add(person)
            order["shares"].append({"person": person, "units": units})
        if sum(s["units"] for s in order["shares"]) > quantity + UNIT_SLACK:
            raise ValueError(f"shares add up to more than the order's {quantity} units")

        return order

    @classmethod
    def _store(cls, data: dict, order_id: str, order: dict, expect: int | None = None) -> dict:
        known = {p["id"] for p in data["people"]}
        for share in order["shares"]:
            if share["person"] not in known:
                raise ValueError(f"no person {share['person']}")
        old = data["orders"].get(order_id)
        _check((old or {}).get("changed"), expect)
        order["changed"] = int(data.get("revision", 0)) + 1
        same_sale = (old and old.get("netExact") and abs(old.get("total", 0) - order["total"]) < 1e-9
                     and fee_group(old.get("category", "")) == fee_group(order["category"]))
        if same_sale:
            order["net"], order["netExact"] = old["net"], True
        else:
            order["net"] = cls._estimate(order, data.get("feeRates") or FALLBACK_FEES)
        if old and not order["offer"] and old.get("offer"):
            order["offer"] = old["offer"]
        # A settled order keeps what it was settled with, whatever is saved over it.
        if old and old.get("frozen"):
            for key in ("frozen", "frozenBy", "base", "cuts", "pay", "sale"):
                if key in old:
                    order[key] = old[key]
            if "sale" in old:       # someone added now goes by their own setting, the others stay as settled
                held = {s["person"] for s in old["shares"]}
                order["skip"] = [s["person"] for s in order["shares"] if (
                    s["person"] in old.get("skip", ()) if s["person"] in held
                    else cls._skips(data, order_id, order, s["person"]))]
        data["orders"][order_id] = order
        return dict(order)

    # ---------- team claims ----------

    def has_person(self, person_id: str) -> bool:
        with self._lock:
            return any(p["id"] == person_id for p in self._data["people"])

    def claimed_by(self, order_id: str) -> str | None:
        """The id of the team member whose claim on the order came last, None after a give-back or without one."""
        with self._lock:
            return (self._data["claims"].get(order_id) or {}).get("member")

    def person_name(self, person_id: str | None) -> str:
        with self._lock:
            return next((p["name"] for p in self._data["people"] if p["id"] == person_id), "")

    def delivered(self) -> dict[str, set[str]]:
        """Person id -> the offers whose orders they have a share in."""
        found: dict[str, set[str]] = {}
        with self._lock:
            for order in self._data["orders"].values():
                for share in order.get("shares") or [] if order.get("offer") else []:
                    found.setdefault(share["person"], set()).add(order["offer"])
        return found

    def apply_claim(self, order_id: str, member: str | None, at: float, person: str | None, facts: dict | None) -> str:
        """A team member took an order (member) or gave it back (None), at the alert server's time `at`.

        Gives every unit to the member's person, but only when nobody has a share yet. A give-back takes away
        only what a claim wrote and nobody touched since, and never from a settled order. The claim is kept in
        the same write as the shares, so reading it again changes nothing, even after you undo it by hand.
        facts is the order as put_order takes it, without shares. Returns what happened, for the log.
        """
        with self._lock:
            if at <= self._data["claims"].get(order_id, {"at": -math.inf})["at"]:
                return "already done"

        def edit(data):
            claims, before = data["claims"], data["claims"].get(order_id) or {}
            record = claims[order_id] = {"member": member, "at": at}
            for old in sorted(claims, key=lambda key: claims[key]["at"])[:-KEEP_CLAIMS]:
                del claims[old]
            if member is not None and before.get("member") == member:
                claims[order_id] = {**before, "at": at}
                return "already theirs"
            done = "nothing to change"
            order = data["orders"].get(order_id)
            # Every hand-made save moves "changed" on, so an equal stamp means these are still the claim's shares.
            if order and before.get("wrote") and order.get("changed") == before["wrote"]:
                if self._settled(data, order):
                    return "kept, the order is settled"
                del data["orders"][order_id]
                order, done = None, "shares removed"
            if member is None:
                return done
            if order and order.get("shares"):
                return "kept, the order already has shares"
            if person is None or not any(p["id"] == person for p in data["people"]):
                return "left to assign, the member has no Finance person"
            if not facts:
                return "left to assign, the order is unknown here"
            fresh = self._order({**facts, "shares": [{"person": person, "units": facts["quantity"]}]})
            record["wrote"] = self._store(data, order_id, fresh)["changed"]
            return "given"

        return self._change(edit)[0]

    @staticmethod
    def _estimate(order: dict, rates: dict) -> float:
        group = fee_group(order.get("category", ""))
        rate = rates.get(group, FALLBACK_FEES[group])
        return round(order["total"] * (1 - rate), 2)

    # ---------- payments ----------

    def add_payment(self, body: dict) -> tuple[dict, int]:
        person = _string(body.get("person"), "person", required=True)
        amount = _number(body.get("amount"), "amount")
        if amount == 0:
            raise ValueError("amount can't be zero")
        day = _day(_string(body.get("date"), "date", required=True), "date")
        payment = {"id": "", "person": person, "amount": amount, "date": day, "note": _string(body.get("note"), "note")}
        # A settlement names the order days it pays for, so the next one can start the day after.
        start, end = _string(body.get("from"), "from"), _string(body.get("until"), "until")
        if start or end:
            if not (start and end):
                raise ValueError("a settlement needs both from and until")
            if _day(start, "from") > _day(end, "until"):
                raise ValueError("from must not be after until")
            payment["from"], payment["until"] = start, end
            payment["tz"] = _offset(body.get("tz"))

        def edit(data):
            if person not in {p["id"] for p in data["people"]}:
                raise ValueError(f"no person {person}")
            known = {p["id"] for p in data["payments"]}
            payment["id"] = secrets.token_hex(4)
            while payment["id"] in known:
                payment["id"] = secrets.token_hex(4)
            data["payments"].append(payment)
            if payment.get("from") and data.get("feesOn"):
                # Settled orders keep these numbers, even if the fees change later. Before fees are on, an
                # estimate still moves to the exact net as before; the first set_fees freezes these orders then.
                self._reprice(data)
                self._freeze(data, payment, payment["tz"])
            return dict(payment)

        return self._change(edit)

    def delete_payment(self, payment_id: str) -> int:
        def edit(data):
            kept = [p for p in data["payments"] if p["id"] != payment_id]
            if len(kept) == len(data["payments"]):
                raise NotFound(f"no payment {payment_id}")
            data["payments"] = kept
            # Orders only this settlement held follow the fees again.
            for order in data["orders"].values():
                by = order.get("frozenBy")
                if by and payment_id in by:
                    by.remove(payment_id)
                    if not by:
                        order.pop("frozen", None)
                        order.pop("frozenBy", None)

        return self._change(edit)[1]

    # ---------- net from the sales export ----------

    def reconcile(self, csv_text: str) -> bool:
        """Fold one sales export in. Returns True when any order's net changed."""
        sales = parse_sales(csv_text)
        rates = fee_rates(sales)
        with self._lock:
            data = copy.deepcopy(self._data)
            used = set()

            def candidates(order):
                try:
                    placed = parse_moment(order["placed"]).date()
                except (ValueError, KeyError, AttributeError):
                    return []
                group = fee_group(order.get("category", ""))
                return [i for i, row in enumerate(sales)
                        if i not in used and row["group"] == group
                        and abs(row["amount"] - order.get("total", 0)) <= MATCH_TOLERANCE
                        and timedelta(0) <= row["when"] - placed <= timedelta(days=MATCH_DAYS)]

            by_placed = sorted(data["orders"].items(), key=lambda pair: pair[1].get("placed", ""))
            # Lines that already gave an order its exact net are spoken for.
            for _, order in by_placed:
                if order.get("netExact"):
                    found = candidates(order)
                    if found:
                        used.add(found[0])
            changed = data.get("feeRates") != rates
            data["feeRates"] = rates
            for _, order in by_placed:
                if order.get("netExact"):
                    continue
                found = candidates(order)
                if len(found) == 1:
                    used.add(found[0])
                    net, exact = round(sales[found[0]]["net"], 2), True
                else:
                    net, exact = self._estimate(order, rates), False
                if order.get("net") != net or order.get("netExact") != exact:
                    order["net"], order["netExact"] = net, exact
                    changed = True
            if changed:
                self._reprice(data)
                data["revision"] = int(data.get("revision", 0)) + 1
                self._write(data)
                self._data = data
            return changed

    def sync(self, fetch, now=None) -> bool:
        """fetch(since, until) returns the sales export CSV text."""
        until = now or datetime.now(timezone.utc)
        return self.reconcile(fetch(until - timedelta(days=SYNC_DAYS), until))

    def start_sync(self, fetch) -> threading.Thread:
        def run():
            wait = FIRST_SYNC_SECONDS
            while not self._stop.wait(wait):
                wait = SYNC_SECONDS
                try:
                    if self.sync(fetch):
                        log.info("ledger: nets updated from the sales export")
                except Exception as error:  # never take the process down
                    log.warning("ledger sync: %s", error)

        thread = threading.Thread(target=run, daemon=True, name="ledger sync")
        thread.start()
        return thread

    def stop(self) -> None:
        self._stop.set()
