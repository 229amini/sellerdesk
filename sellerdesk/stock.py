"""Stock: what your game accounts really hold, next to what your offers promise, and which account each order
should come from.

Inventories come from files you keep up to date yourself (any tool that can read your accounts), one per game
account, in STOCK_DIR. See docs/stock.md for the format. SellerDesk only reads them.

An offer is tied to an inventory item by name (the offer's item, e.g. "Shield Recharger"); offers whose name
doesn't match get tied by hand, once. Units an order takes stay reserved from the account it was planned on
until that account's inventory is newer than the hand-over, so two orders never point at the same items while
the inventory file still shows them.

An optional recipes.json in the same folder says which items you can make on demand: craft from materials the
account holds, or buy with the account's coins. Those count as stock too, an order that needs them reserves the
materials or coins, and offers that lean on the same materials are flagged together when they can't all be
filled. It can also name item types (trinkets, say) whose game value delivers coin orders, for games where
coins can't be handed to another player.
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
COIN_ITEMS = "coinitems"        # the game value of the items that deliver coin orders, when recipes.json names them
RECIPES = "recipes.json"        # what can be crafted or bought, next to the inventory files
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
    items: dict = field(default_factory=dict)        # name key -> {"title", "total", "value", "type"}
    coin_items: int = 0                              # game value of the items that deliver coin orders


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
            continue   # some other JSON file that lives in the folder (recipes.json too), not an inventory
        items: dict = {}
        for row in (raw.get("items") or {}).values():
            key = name_key(row.get("title") or "")
            if not key:
                continue
            item = items.setdefault(key, {"title": row.get("title"), "total": 0, "value": row.get("value") or 0,
                                          "type": str(row.get("type") or "")})
            item["total"] += int(row.get("total") or 0)
        coins = int((raw.get("wallet") or {}).get("coins") or 0)
        if coins:
            items[COINS] = {"title": "Coins", "total": coins, "value": 1, "type": ""}
        label = str(raw.get("label") or name)
        accounts.append(Account(name, label, _time(raw.get("updatedAt") or raw.get("fetchedAt")), items))
    return accounts


def _count(value) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def read_recipes(folder: str) -> dict:
    """recipes.json: {"craft": {item: {"makes": n, "needs": {material: n}}}, "buy": {item: {"coins": n,
    "perDay": n}}, "coinItems": [item type, ...]}. Missing or broken, nothing is craftable or buyable."""
    recipes = {"craft": {}, "buy": {}, "coinTypes": set(), "coinNames": set(), "titles": {}}
    path = os.path.join(folder or "", RECIPES)
    try:
        with open(path, encoding="utf-8") as file:
            raw = json.load(file)
    except FileNotFoundError:
        return recipes
    except (OSError, ValueError) as error:
        log.warning("stock: %s unreadable: %s", path, error)
        return recipes
    if not isinstance(raw, dict):
        return recipes
    titles = recipes["titles"]
    for title, rule in (raw.get("craft") or {}).items():
        if not isinstance(rule, dict) or not name_key(title):
            continue
        needs = {}
        for material, units in (rule.get("needs") or {}).items():
            if name_key(material) and _count(units) > 0:
                needs[name_key(material)] = _count(units)
                titles.setdefault(name_key(material), str(material))
        if needs:
            recipes["craft"][name_key(title)] = {"makes": max(1, _count(rule.get("makes") or 1)), "needs": needs}
            titles.setdefault(name_key(title), str(title))
    for title, rule in (raw.get("buy") or {}).items():
        if isinstance(rule, dict) and name_key(title) and _count(rule.get("coins")) > 0:
            recipes["buy"][name_key(title)] = {"coins": _count(rule.get("coins")), "perDay": max(0, _count(rule.get("perDay")))}
            titles.setdefault(name_key(title), str(title))
    # Item types or item names; each entry is tried as both.
    recipes["coinTypes"] = {str(t).strip().lower() for t in raw.get("coinItems") or [] if str(t).strip()}
    recipes["coinNames"] = {name_key(t) for t in recipes["coinTypes"]}
    return recipes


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


def _ceil(a: int, b: int) -> int:
    return -(-a // b)


class Stock:
    def __init__(self, folder: str, path: str, own_offers=list, clock=time.time):
        self.folder, self.path, self.own_offers, self.clock = folder, path, own_offers, clock
        self.lock = threading.Lock()
        self.accounts: list[Account] = []
        self.recipes = read_recipes("")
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
        """Rereads the inventory files and recipes.json when one changed."""
        try:
            stamp = tuple(sorted((root, f, os.path.getmtime(os.path.join(root, f)))
                                 for root, _, files in os.walk(self.folder) for f in files if f.endswith(".json")))
        except OSError:
            stamp = ()
        if stamp == self.seen and self.accounts:
            return
        accounts = read_accounts(self.folder)
        recipes = read_recipes(self.folder)
        types, names = recipes["coinTypes"], recipes["coinNames"]
        for account in accounts:
            account.coin_items = sum(int(it.get("value") or 0) * it["total"] for k, it in account.items.items()
                                     if k != COINS and (it.get("type", "").lower() in types or k in names)) if types else 0
        with self.lock:
            self.accounts, self.recipes, self.seen = accounts, recipes, stamp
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
        """Inventory keys an offer counts: its hand-made link, else its item's name. Coins become the coin
        items when recipes.json names them, because then wallet coins can't be handed over."""
        coin = COIN_ITEMS if self.recipes["coinTypes"] else COINS
        linked = self.data["links"].get(offer_id)
        if linked:
            return [coin if name == COINS else name_key(name) for name in linked]
        if coin_pack(item):
            return [coin]
        return [name_key(item)] if item else []

    def _known(self, key: str) -> bool:
        """Some account holds it, or it can be made on demand."""
        if key == COIN_ITEMS:
            return bool(self.recipes["coinTypes"])
        return key in self.recipes["craft"] or key in self.recipes["buy"] or any(key in a.items for a in self.accounts)

    @staticmethod
    def _have(account: Account, key: str) -> int:
        return account.coin_items if key == COIN_ITEMS else account.items.get(key, {}).get("total", 0)

    def _takes(self, record: dict) -> dict:
        """What an order holds back, per account and item: {account: {key: units}}. Plans made before crafting
        was known only list units of their own item; an old coin order counts against the coin items once
        recipes.json names them, never against the wallet that now buys things."""
        takes = record.get("takes")
        if isinstance(takes, dict):
            return takes
        keys = record.get("keys") or []
        old: dict = {}
        if keys:
            key = COIN_ITEMS if keys[0] == COINS and self.recipes["coinTypes"] else keys[0]
            for label, units in record.get("plan") or []:
                box = old.setdefault(label, {})
                box[key] = box.get(key, 0) + int(units)
        return old

    def _unlimited(self, keys: list[str]) -> bool:
        """Bought in the shop with no daily limit: you list as many as you like and buy when an order comes."""
        rule = self.recipes["buy"].get(keys[0]) if len(keys) == 1 else None
        return bool(rule) and not rule["perDay"]

    def _used(self, skip: str = "") -> dict:
        """Everything open orders hold back: {account: {key: units}}."""
        used: dict = {}
        for order_id, record in self.data["reserved"].items():
            if order_id == skip:
                continue
            for label, keys in self._takes(record).items():
                box = used.setdefault(label, {})
                for key, units in keys.items():
                    box[key] = box.get(key, 0) + int(units)
        return used

    def _free_of(self, account: Account, key: str, used: dict) -> int:
        return self._have(account, key) - used.get(account.label, {}).get(key, 0)

    def _free(self, keys: list[str], used: dict | None = None) -> dict[str, int]:
        """Units each account holds of these items, less what open orders already took."""
        used = self._used() if used is None else used
        return {a.label: sum(self._free_of(a, k, used) for k in keys) for a in self.accounts}

    def _makeable(self, account: Account, key: str, used: dict) -> tuple[int, int]:
        """(units the account could buy, units it could craft), each on its own, from what is still free."""
        buy = craft = 0
        rule = self.recipes["buy"].get(key)
        if rule:
            buy = max(0, self._free_of(account, COINS, used)) // rule["coins"]
            if rule["perDay"]:
                buy = min(buy, rule["perDay"])
        rule = self.recipes["craft"].get(key)
        if rule:
            crafts = min(max(0, self._free_of(account, m, used)) // units for m, units in rule["needs"].items())
            craft = crafts * rule["makes"]
        return buy, craft

    # ---- orders ----

    def plan(self, order_id: str, offer_id: str, item: str, quantity: int, pack: int) -> dict | None:
        """The order's plan, made once and then kept: {"plan": [[account, units]], "make": {account: {"buy": n,
        "craft": n}}, "takes": {account: {key: units}}, "short": n, "units": n}. None when the order's item
        isn't tied to any inventory and can't be made."""
        self.refresh()
        with self.lock:
            known = self.data["reserved"].get(order_id)
            if known:
                return known
            keys = self.keys_for(offer_id, item)
            if not keys or not self.accounts or not any(self._known(k) for k in keys):
                return None
            unit = coin_pack(item) if keys[0] in (COINS, COIN_ITEMS) else pack
            need = max(1, int(quantity)) * max(1, unit)
            used = self._used()
            parts, make, takes, short = self._choose(keys, need, used)
            record = {"keys": keys, "plan": parts, "make": make, "takes": takes, "short": short, "units": need,
                      "item": item, "at": self.clock(), "closed": None}
            self.data["reserved"][order_id] = record
            self._save()
            return record

    def _choose(self, keys: list[str], need: int, used: dict):
        """Held units first: one account when one holds enough. Short of that, an account that can buy or craft
        the rest; else whatever accounts hold, then buying and crafting where there is most room."""
        accounts = {a.label: a for a in self.accounts}
        free = {label: max(0, n) for label, n in self._free(keys, used).items()}
        room = {}
        if len(keys) == 1:
            room = {label: self._makeable(a, keys[0], used) for label, a in accounts.items()}
        held: dict = {}
        made: dict = {}
        parts, short = split(need, free)
        if short and room:
            whole = [label for label in accounts if free[label] + sum(room[label]) >= need]
            if whole:
                best = max(whole, key=lambda label: (free[label], sum(room[label]), label))
                held, left = ({best: free[best]} if free[best] else {}), need - free[best]
                order = [best]
            else:
                held, left = {label: units for label, units in parts}, short
                order = sorted(accounts, key=lambda label: (-sum(room[label]), label))
            for label in order:
                if left <= 0:
                    break
                buy = min(left, room[label][0])
                craft = min(left - buy, room[label][1])
                if buy or craft:
                    made[label] = {"buy": buy, "craft": craft}
                    left -= buy + craft
            short = max(0, left)
            parts = []
            for label in list(held) + [x for x in made if x not in held]:
                units = held.get(label, 0) + sum(made.get(label, {}).values())
                if units:
                    parts.append([label, units])
        else:
            held = {label: units for label, units in parts}
        takes: dict = {}
        for label, units in held.items():
            box = takes.setdefault(label, {})
            for key in keys:                                    # several linked items: the ones held most first
                give = min(units, max(0, self._free_of(accounts[label], key, used)))
                if give:
                    box[key] = box.get(key, 0) + give
                    units -= give
        for label, counts in made.items():
            box = takes.setdefault(label, {})
            if counts["buy"]:
                box[COINS] = box.get(COINS, 0) + counts["buy"] * self.recipes["buy"][keys[0]]["coins"]
            if counts["craft"]:
                rule = self.recipes["craft"][keys[0]]
                crafts = _ceil(counts["craft"], rule["makes"])
                for material, units in rule["needs"].items():
                    box[material] = box.get(material, 0) + crafts * units
        return parts, made, takes, short

    def closed(self, order_id: str) -> None:
        """The order was handed over, or left the open lists: its units free up once the inventory catches up."""
        with self.lock:
            record = self.data["reserved"].get(order_id)
            if record and not record.get("closed"):
                record["closed"] = self.clock()
                self._release()
                self._save()

    def forget(self, order_id: str) -> None:
        """Somebody else hands this order over from their own stock: its plan goes and holds nothing back."""
        with self.lock:
            if self.data["reserved"].pop(order_id, None) is not None:
                self._save()

    def _release(self) -> None:
        updated = {a.label: a.updated for a in self.accounts}
        now = self.clock()
        for order_id in list(self.data["reserved"]):
            record = self.data["reserved"][order_id]
            closed = record.get("closed")
            labels = [label for label, _ in record.get("plan") or []] or list(self._takes(record))
            caught_up = closed and all(updated.get(label, 0) > closed + RELEASE_MARGIN for label in labels)
            if caught_up or now - record.get("at", now) > KEEP_RESERVED:
                del self.data["reserved"][order_id]

    @staticmethod
    def describe(record: dict | None) -> str:
        """"From Main 3", "From Main 3 + Alt 2", "From Alt 3 (craft 1)", "Short 2: from Main 3"; "" without
        a plan."""
        if not record:
            return ""
        coins = (record.get("keys") or [""])[0] in (COINS, COIN_ITEMS)
        make = record.get("make") or {}

        def part(label, units):
            how = [f"{verb} {(make.get(label) or {}).get(verb)}" for verb in ("buy", "craft") if (make.get(label) or {}).get(verb)]
            return f"{label} {_amount(units, coins)}" + (f" ({', '.join(how)})" if how else "")

        parts = " + ".join(part(label, units) for label, units in record.get("plan") or [])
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

    def _title(self, key: str) -> str:
        if key == COINS:
            return "Coins"
        for account in self.accounts:
            if key in account.items and account.items[key].get("title"):
                return account.items[key]["title"]
        return self.recipes["titles"].get(key, key)

    def view(self) -> dict:
        self.refresh()
        offers = [o for o in self.own_offers() if not getattr(o, "is_currency", False)]
        with self.lock:
            used_keys: set[str] = set()
            used = self._used()
            rows = []
            for offer in offers:
                values = getattr(offer, "environment_values", None) or []
                item = _value_name(values[-1]) if values else ""
                keys = self.keys_for(offer.id, item)
                matched = bool(keys) and any(self._known(k) for k in keys)
                used_keys.update(keys)
                pack = coin_pack(item) if keys and keys[0] in (COINS, COIN_ITEMS) else pack_of(offer.title)
                free = self._free(keys, used) if matched else {}
                held = {a.label: sum(self._have(a, k) for k in keys) for a in self.accounts}
                room = {a.label: self._makeable(a, keys[0], used) for a in self.accounts} if matched and len(keys) == 1 else {}
                bought = sum(r[0] for r in room.values())
                crafted = sum(r[1] for r in room.values())
                have = sum(max(0, n) for n in free.values())
                real = (have + bought + crafted) // max(1, pack) if matched else None
                unlimited = matched and self._unlimited(keys)
                rows.append({
                    "offerId": offer.id, "title": offer.title, "item": item, "state": offer.state,
                    "listed": offer.quantity, "pack": pack, "real": real, "held": held if matched else {},
                    "free": free, "make": {label: sum(r) for label, r in room.items()},
                    "from": {"held": have, "buy": bought, "craft": crafted},
                    "keys": keys, "linked": offer.id in self.data["links"],
                    "linkedTo": list(self.data["links"].get(offer.id, [])), "matched": matched,
                    "unlimited": unlimited,
                    "over": matched and not unlimited and offer.state != "Closed" and offer.quantity > (real or 0),
                    "picture": getattr(offer, "picture", ""),
                })
            shared = self._shared(rows, used)
            spare = {}
            for account in self.accounts:
                for key, it in account.items.items():
                    if key in used_keys or key == COINS:
                        continue
                    row = spare.setdefault(key, {"title": it["title"], "value": it.get("value") or 0, "held": {}})
                    row["held"][account.label] = it["total"]
            spare_rows = sorted(spare.values(), key=lambda r: -(r["value"] * sum(r["held"].values())))[:SPARE_ROWS]
            accounts = [{"label": a.label, "updated": a.updated, "items": len(a.items), "coinItems": a.coin_items}
                        for a in self.accounts]
            open_orders = [{"orderId": k, "item": r.get("item", ""), "plan": r.get("plan"), "short": r.get("short", 0),
                            "text": self.describe(r), "closed": r.get("closed")} for k, r in self.data["reserved"].items()]
            names = sorted({it["title"] for a in self.accounts for k, it in a.items.items() if k != COINS and it.get("title")},
                           key=str.lower)
            items = self._items(rows, used)
        for row in rows:
            row.pop("keys", None)
        return {"accounts": accounts, "offers": rows, "items": items, "spare": spare_rows, "orders": open_orders, "shared": shared,
                "recipes": {"craft": len(self.recipes["craft"]), "buy": len(self.recipes["buy"]),
                            "coinItems": sorted(self.recipes["coinTypes"])},
                "names": [COINS] + names}

    def _items(self, rows: list[dict], used: dict) -> list[dict]:
        """Every item your accounts hold or your offers sell, the one held most first: how many each account
        has, how many no open order took, and the offers that sell it. Wallet coins show only when an offer
        sells them."""
        offers: dict = {}
        for row in rows:
            for key in dict.fromkeys(row["keys"]) if row["matched"] else ():
                offers.setdefault(key, []).append(row["offerId"])
        keys = dict.fromkeys(k for a in self.accounts for k, it in a.items.items() if k != COINS and it["total"] > 0)
        keys.update(dict.fromkeys(offers))
        out = []
        for key in keys:
            info = next((a.items[key] for a in self.accounts if key in a.items), {})
            held = {a.label: n for a in self.accounts if (n := self._have(a, key)) > 0}
            coins = key in (COINS, COIN_ITEMS)
            out.append({"key": key, "title": "Coins" if coins else self._title(key), "type": info.get("type") or "",
                        "value": 1 if coins else info.get("value") or 0, "coins": coins, "held": held, "total": sum(held.values()),
                        "free": sum(max(0, self._free_of(a, key, used)) for a in self.accounts), "offers": offers.get(key, [])})
        out.sort(key=lambda r: (-r["total"], r["title"].lower()))
        return out

    def _shared(self, rows: list[dict], used: dict) -> list[dict]:
        """Materials (and coins) that two or more live offers lean on, when all of them together can't be
        filled: each offer's listed stock past what is held is bought first, then crafted. Shop items with no
        daily limit are left out: they are listed high on purpose."""
        wants: dict = {}
        owners: dict = {}
        for row in rows:
            if not row["matched"] or row["state"] == "Closed" or len(row["keys"]) != 1 or row["unlimited"]:
                continue   # an unlimited shop item is listed high on purpose and bought per order
            key = row["keys"][0]
            wants[key] = wants.get(key, 0) + row["listed"] * max(1, row["pack"])
            owners.setdefault(key, []).append(row["item"] or row["title"])
        free_total = {}

        def total(key):
            if key not in free_total:
                free_total[key] = sum(max(0, self._free_of(a, key, used)) for a in self.accounts)
            return free_total[key]

        need: dict = {}
        users: dict = {}
        for key, want in wants.items():
            gap = want - total(key)
            if gap <= 0:
                continue
            rule = self.recipes["buy"].get(key)
            if rule:
                cap = rule["perDay"] * len(self.accounts) if rule["perDay"] else gap
                units = min(gap, cap)
                need[COINS] = need.get(COINS, 0) + units * rule["coins"]
                users.setdefault(COINS, set()).add(key)
                gap -= units
            rule = self.recipes["craft"].get(key)
            if gap > 0 and rule:
                crafts = _ceil(gap, rule["makes"])
                for material, units in rule["needs"].items():
                    need[material] = need.get(material, 0) + crafts * units
                    users.setdefault(material, set()).add(key)
        groups = []
        for resource, units in need.items():
            direct = wants.get(resource, 0) if resource != COINS else 0
            consumers = sorted({name for key in users[resource] for name in owners.get(key, [])}
                               | (set(owners.get(resource, [])) if direct else set()), key=str.lower)
            have = total(resource)
            if len(consumers) >= 2 and units + direct > have:
                groups.append({"resource": self._title(resource), "coins": resource == COINS,
                               "need": units + direct, "have": have, "offers": consumers})
        groups.sort(key=lambda g: (-(g["need"] - g["have"]) / max(1, g["need"]), g["resource"].lower()))
        return groups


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
