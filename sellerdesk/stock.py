"""Stock: what your game accounts really hold, next to what your offers promise, and which account each order
should come from.

Inventories come from files you keep up to date yourself (any tool that can read your accounts), one per game
account, in STOCK_DIR. See docs/stock.md for the format. SellerDesk only reads them.

An offer is tied to an inventory item by name (the offer's item, e.g. "Shield Recharger"); offers whose name
doesn't match get tied by hand, once. Units an order takes stay reserved from the account it was planned on
until that account's inventory is newer than the hand-over, so two orders never point at the same items while
the inventory file still shows them.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime

log = logging.getLogger("sellerdesk")

COINS = "coins"                 # the key under which an account's wallet coins count as an item
RELEASE_MARGIN = 60             # seconds an inventory must be newer than a hand-over before its reservation ends
KEEP_RESERVED = 3 * 86400       # a reservation older than this goes, whatever happened
SPARE_ROWS = 40                 # items you hold with no offer, most valuable first
REPORT_DAYS = 400               # longest report range

_WORD_SWAPS = (("magazine", "mag"), ("blueprint", "recipe"))


def name_key(name: str) -> str:
    """Lower case letters and digits only, with the spellings that differ between sites made the same."""
    name = (name or "").lower()
    for long, short in _WORD_SWAPS:
        name = name.replace(long, short)
    return re.sub(r"[^a-z0-9]", "", name)


_YOU_GET = re.compile(r"you get:\s*(\d{1,6})\s*[x×*]", re.I)
_TITLE_PACK = re.compile(r"(?<![\w.])(?:x\s?(\d{1,6})|(\d{1,6})\s?x)(?![\w.])", re.I)
_COIN_PACK = re.compile(r"(\d+(?:\.\d+)?)\s*([km]?)\s*coins?", re.I)


def pack_of(title: str, description: str = "") -> int:
    """Items in one unit of an offer: "You get: 30 x ..." in the description, else "x30" in the title, else 1."""
    match = _YOU_GET.search(description or "")
    if match:
        return max(1, int(match.group(1)))
    match = _TITLE_PACK.search((title or "").split("|")[0])
    if match:
        return max(1, int(match.group(1) or match.group(2)))
    return 1


def coin_pack(name: str) -> int:
    """Coins in one unit of a coin offer: "100K Coins" -> 100000, "1M Coins" -> 1000000; 0 when it isn't one."""
    match = _COIN_PACK.fullmatch((name or "").strip())
    if not match:
        return 0
    scale = {"": 1, "k": 1_000, "m": 1_000_000}[match.group(2).lower()]
    return int(float(match.group(1)) * scale)


def _time(value) -> float:
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


@dataclass
class Account:
    name: str
    label: str
    updated: float                                   # when the inventory was read from the game
    items: dict = field(default_factory=dict)        # name key -> {"title", "total", "value"}


def read_accounts(folder: str) -> list[Account]:
    """Every inventory file in the folder: <name>.json or <name>/latest.json. A broken file is skipped."""
    if not folder or not os.path.isdir(folder):
        return []
    paths = []
    for entry in sorted(os.listdir(folder)):
        full = os.path.join(folder, entry)
        if entry.endswith(".json") and os.path.isfile(full):
            paths.append((entry[:-5], full))
        elif os.path.isfile(os.path.join(full, "latest.json")):
            paths.append((entry, os.path.join(full, "latest.json")))
    accounts = []
    for name, path in paths:
        try:
            with open(path, encoding="utf-8") as file:
                raw = json.load(file)
        except (OSError, ValueError) as error:
            log.warning("stock: %s unreadable: %s", path, error)
            continue
        if not isinstance(raw, dict) or not isinstance(raw.get("items"), dict):
            continue   # some other JSON file that lives in the folder, not an inventory
        items: dict = {}
        for row in (raw.get("items") or {}).values():
            key = name_key(row.get("title") or "")
            if not key:
                continue
            item = items.setdefault(key, {"title": row.get("title"), "total": 0, "value": row.get("value") or 0})
            item["total"] += int(row.get("total") or 0)
        coins = int((raw.get("wallet") or {}).get("coins") or 0)
        if coins:
            items[COINS] = {"title": "Coins", "total": coins, "value": 1}
        label = str(raw.get("label") or name)
        accounts.append(Account(name, label, _time(raw.get("updatedAt") or raw.get("fetchedAt")), items))
    return accounts


def split(need: int, free: dict[str, int]) -> tuple[list[list], int]:
    """Which accounts give how many: one account when one holds enough (the one holding most), else the
    largest first. Returns ([[account, units], ...], units still missing)."""
    holders = sorted(((n, a) for a, n in free.items() if n > 0), key=lambda pair: (-pair[0], pair[1]))
    if holders and holders[0][0] >= need:
        return [[holders[0][1], need]], 0
    plan, left = [], need
    for have, account in holders:
        if left <= 0:
            break
        take = min(have, left)
        plan.append([account, take])
        left -= take
    return plan, max(0, left)


class Stock:
    def __init__(self, folder: str, path: str, own_offers=list, clock=time.time):
        self.folder, self.path, self.own_offers, self.clock = folder, path, own_offers, clock
        self.lock = threading.Lock()
        self.accounts: list[Account] = []
        self.seen: tuple = ()
        self.history = os.path.splitext(path)[0] + "-history.jsonl"   # one line per account per inventory change
        self.data = self._load()

    # ---- files ----

    def _load(self) -> dict:
        data = {"links": {}, "reserved": {}, "last": {}}
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
            data["links"] = {k: [str(x) for x in v] for k, v in (saved.get("links") or {}).items() if isinstance(v, list)}
            data["reserved"] = {k: v for k, v in (saved.get("reserved") or {}).items() if isinstance(v, dict)}
            data["last"] = {k: v for k, v in (saved.get("last") or {}).items() if isinstance(v, dict)}
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError) as error:
            log.warning("stock file unreadable, starting empty: %s", error)
        return data

    def _save(self) -> None:
        os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
        with open(f"{self.path}.tmp", "w", encoding="utf-8") as file:
            json.dump(self.data, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(f"{self.path}.tmp", self.path)

    def refresh(self) -> None:
        """Rereads the inventory files when one changed."""
        try:
            stamp = tuple(sorted((root, f, os.path.getmtime(os.path.join(root, f)))
                                 for root, _, files in os.walk(self.folder) for f in files if f.endswith(".json")))
        except OSError:
            stamp = ()
        if stamp == self.seen and self.accounts:
            return
        accounts = read_accounts(self.folder)
        with self.lock:
            self.accounts, self.seen = accounts, stamp
            self._release()
            if self._note_changes():
                self._save()

    # ---- history: what each account gained and lost, for reports ----

    def _note_changes(self) -> bool:
        """Appends what changed since each account's last inventory to the history file. An inventory older
        than the last one seen (a stale copy put back) is skipped. True when the saved baselines moved."""
        moved = False
        lines = []
        for account in self.accounts:
            base = self.data["last"].get(account.label)
            now = {k: [it["total"], it.get("title") or k, it.get("value") or 0] for k, it in account.items.items()}
            if base and account.updated <= base.get("at", 0):
                continue
            if base:
                was = base.get("items") or {}
                items, coins = {}, 0
                for key in set(was) | set(now):
                    delta = (now.get(key) or [0])[0] - (was.get(key) or [0])[0]
                    if not delta:
                        continue
                    if key == COINS:
                        coins = delta
                    else:
                        _, title, value = now.get(key) or was[key]
                        items[title] = [delta, value]
                if items or coins:
                    lines.append({"account": account.label, "at": account.updated, "since": base.get("at"),
                                  "items": items, "coins": coins})
            self.data["last"][account.label] = {"at": account.updated, "items": now}
            moved = True
        if lines:
            os.makedirs(os.path.dirname(self.history) or ".", exist_ok=True)
            with open(self.history, "a", encoding="utf-8") as file:
                for line in lines:
                    file.write(json.dumps(line, ensure_ascii=False) + "\n")
        return moved

    def report(self, start: float, end: float) -> dict:
        """What each account gained and lost between two times (Unix seconds), item by item, with the game value
        of each change. "All" adds the accounts up, so items moved between your own accounts cancel out."""
        if not end > start or end - start > REPORT_DAYS * 86400:
            raise ValueError(f"pick a range of up to {REPORT_DAYS} days, the end after the start")
        self.refresh()
        per: dict = {}
        first = None
        try:
            with open(self.history, encoding="utf-8") as file:
                for raw in file:
                    try:
                        line = json.loads(raw)
                        at = float(line.get("at") or 0)
                    except (ValueError, TypeError, AttributeError):
                        continue
                    first = at if first is None else min(first, at)
                    if not start < at <= end:
                        continue
                    for label in (str(line.get("account") or "?"), None):
                        acc = per.setdefault(label, {"coins": 0, "items": {}, "changes": 0})
                        acc["coins"] += int(line.get("coins") or 0)
                        acc["changes"] += 1
                        for title, pair in (line.get("items") or {}).items():
                            delta, value = int(pair[0]), pair[1] or 0
                            row = acc["items"].setdefault(title, {"title": title, "gained": 0, "lost": 0, "value": 0})
                            row["gained" if delta > 0 else "lost"] += abs(delta)
                            row["value"] = value or row["value"]
        except FileNotFoundError:
            pass
        known = [a.label for a in self.accounts]
        labels = known + sorted(k for k in per if k is not None and k not in known)
        return {"from": start, "to": end, "first": first,
                "accounts": [_report_block(label, per.get(label)) for label in labels],
                "all": _report_block(None, per.get(None))}

    # ---- what an offer or order is ----

    def keys_for(self, offer_id: str, item: str) -> list[str]:
        """Inventory keys an offer counts: its hand-made link, else its item's name."""
        linked = self.data["links"].get(offer_id)
        if linked:
            return [name_key(name) if name != COINS else COINS for name in linked]
        if coin_pack(item):
            return [COINS]
        return [name_key(item)] if item else []

    def _free(self, keys: list[str], skip: str = "") -> dict[str, int]:
        """Units each account holds of these items, less what open orders already took."""
        free = {}
        for account in self.accounts:
            free[account.label] = sum(account.items.get(k, {}).get("total", 0) for k in keys)
        for order_id, record in self.data["reserved"].items():
            if order_id == skip or sorted(record.get("keys") or []) != sorted(keys):
                continue
            for label, units in record.get("plan") or []:
                if label in free:
                    free[label] -= int(units)
        return free

    # ---- orders ----

    def plan(self, order_id: str, offer_id: str, item: str, quantity: int, pack: int) -> dict | None:
        """The order's plan, made once and then kept: {"plan": [[account, units]], "short": n, "units": n}.
        None when the order's item isn't tied to any inventory."""
        self.refresh()
        with self.lock:
            known = self.data["reserved"].get(order_id)
            if known:
                return known
            keys = self.keys_for(offer_id, item)
            if not keys or not self.accounts or not any(k in a.items for a in self.accounts for k in keys):
                return None
            unit = coin_pack(item) if keys == [COINS] else pack
            need = max(1, int(quantity)) * max(1, unit)
            parts, short = split(need, self._free(keys))
            record = {"keys": keys, "plan": parts, "short": short, "units": need, "item": item,
                      "at": self.clock(), "closed": None}
            self.data["reserved"][order_id] = record
            self._save()
            return record

    def closed(self, order_id: str) -> None:
        """The order was handed over, or left the open lists: its units free up once the inventory catches up."""
        with self.lock:
            record = self.data["reserved"].get(order_id)
            if record and not record.get("closed"):
                record["closed"] = self.clock()
                self._release()
                self._save()

    def _release(self) -> None:
        updated = {a.label: a.updated for a in self.accounts}
        now = self.clock()
        for order_id in list(self.data["reserved"]):
            record = self.data["reserved"][order_id]
            closed = record.get("closed")
            labels = [label for label, _ in record.get("plan") or []]
            caught_up = closed and all(updated.get(label, 0) > closed + RELEASE_MARGIN for label in labels)
            if caught_up or now - record.get("at", now) > KEEP_RESERVED:
                del self.data["reserved"][order_id]

    @staticmethod
    def describe(record: dict | None) -> str:
        """"From Main 3", "From Main 3 + Alt 2", "Short 2: from Main 3"; "" without a plan."""
        if not record:
            return ""
        coins = record.get("keys") == [COINS]
        parts = " + ".join(f"{label} {_amount(units, coins)}" for label, units in record.get("plan") or [])
        if record.get("short"):
            missing = f"Short {_amount(record['short'], coins)}"
            return f"{missing}: from {parts}" if parts else f"{missing}: no account holds it"
        return f"From {parts}"

    # ---- the Stock view ----

    def links(self, offer_id: str, names) -> dict:
        """Ties an offer to inventory items by hand (their names); an empty list goes back to the name match."""
        if names is None or not isinstance(names, list) or len(names) > 20:
            raise ValueError("items must be a list of up to 20 item names")
        clean = [str(n).strip()[:120] for n in names if str(n).strip()]
        with self.lock:
            if clean:
                self.data["links"][offer_id] = clean
            else:
                self.data["links"].pop(offer_id, None)
            self._save()
        return {"offerId": offer_id, "items": clean}

    def view(self) -> dict:
        self.refresh()
        offers = [o for o in self.own_offers() if not getattr(o, "is_currency", False)]
        with self.lock:
            used: set[str] = set()
            rows = []
            for offer in offers:
                values = getattr(offer, "environment_values", None) or []
                item = _value_name(values[-1]) if values else ""
                keys = self.keys_for(offer.id, item)
                matched = bool(keys) and any(k in a.items for a in self.accounts for k in keys)
                used.update(keys)
                pack = coin_pack(item) if keys == [COINS] else pack_of(offer.title)
                free = self._free(keys) if matched else {}
                held = {a.label: sum(a.items.get(k, {}).get("total", 0) for k in keys) for a in self.accounts}
                real = sum(max(0, n) for n in free.values()) // max(1, pack) if matched else None
                rows.append({
                    "offerId": offer.id, "title": offer.title, "item": item, "state": offer.state,
                    "listed": offer.quantity, "pack": pack, "real": real, "held": held if matched else {},
                    "free": free, "linked": offer.id in self.data["links"],
                    "linkedTo": list(self.data["links"].get(offer.id, [])), "matched": matched,
                    "over": matched and offer.state != "Closed" and offer.quantity > (real or 0),
                    "picture": getattr(offer, "picture", ""),
                })
            spare = {}
            for account in self.accounts:
                for key, it in account.items.items():
                    if key in used or key == COINS:
                        continue
                    row = spare.setdefault(key, {"title": it["title"], "value": it.get("value") or 0, "held": {}})
                    row["held"][account.label] = it["total"]
            spare_rows = sorted(spare.values(), key=lambda r: -(r["value"] * sum(r["held"].values())))[:SPARE_ROWS]
            accounts = [{"label": a.label, "updated": a.updated, "items": len(a.items)} for a in self.accounts]
            open_orders = [{"orderId": k, "item": r.get("item", ""), "plan": r.get("plan"), "short": r.get("short", 0),
                            "text": self.describe(r), "closed": r.get("closed")} for k, r in self.data["reserved"].items()]
            names = sorted({it["title"] for a in self.accounts for k, it in a.items.items() if k != COINS and it.get("title")},
                           key=str.lower)
        return {"accounts": accounts, "offers": rows, "spare": spare_rows, "orders": open_orders,
                "names": [COINS] + names}


def _report_block(label, acc) -> dict:
    """One account's report (label None: all accounts, where items moved between them cancel out)."""
    acc = acc or {"coins": 0, "items": {}, "changes": 0}
    rows = []
    for row in acc["items"].values():
        row = {**row, "net": row["gained"] - row["lost"]}
        row["netValue"] = row["net"] * row["value"]
        if label is None:
            if not row["net"]:
                continue
            row["gained"], row["lost"] = max(0, row["net"]), max(0, -row["net"])
        rows.append(row)
    rows.sort(key=lambda r: (-abs(r["netValue"]), r["title"].lower()))
    gained = sum(r["gained"] * r["value"] for r in rows)
    lost = sum(r["lost"] * r["value"] for r in rows)
    return {"label": label or "All", "coins": acc["coins"], "changes": acc["changes"],
            "gainedValue": gained, "lostValue": lost, "netValue": gained - lost + acc["coins"], "items": rows}


def _value_name(value) -> str:
    if isinstance(value, dict):
        return str(value.get("value") or value.get("name") or "")
    return str(value or "")


def _amount(units: int, coins: bool) -> str:
    if not coins:
        return str(units)
    if units >= 1_000_000 and units % 100_000 == 0:
        return f"{units / 1_000_000:g}M"
    if units >= 1_000 and units % 1_000 == 0:
        return f"{units // 1_000}K"
    return str(units)
