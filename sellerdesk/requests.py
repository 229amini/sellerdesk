"""The request desk: reads the boosting and custom requests buyers send to every seller, prices them from
your own rules and offers, and sends an offer when you turn that on.

Eldorado's seller key reaches the same calls the site uses:
- GET  /api/boostingOffers/me/boostingRequests/received        the requests you can answer
- GET  /api/boostingOffers/boostingRequests/{id}               one request: state, fields, your offer
- POST /api/boostingOffers                                      send an offer
- PUT  /api/boostingOffers/{offerId}/update                     change it
- DELETE /api/boostingOffers/{offerId}/delete                   withdraw it
Sending is off until you switch it on, and Simulate prices real requests without sending anything.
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

from .market import MarketError, bundle_size

log = logging.getLogger("sellerdesk")

RECEIVED = "/api/boostingOffers/me/boostingRequests/received"
ONE = "/api/boostingOffers/boostingRequests/{}"
OFFERS = "/api/boostingOffers"
KEEP = 300                 # closed requests kept on disk, newest first
KEEP_HOURS = 72
LIFE_HOURS = 7 * 24        # Eldorado keeps a request open for a week
KEEP_OPEN = 1500           # open requests kept, a safety cap only
KEEP_MARKS = 2000          # hidden and skipped ids
FORGET = 5000              # closed requests dropped from disk, remembered so the back read skips them
AUTO_MAX_AGE = 600         # seconds: an older request (read after a restart or downtime) waits for you
MAX_LEVEL = 10000          # a level above this is a typo or a joke, not a job to price
PAGE = 30                  # the most `received` gives per page
BACKFILL_SECONDS = 600     # how often the whole `received` list is walked for requests the desk never read
BACKFILL_PAGES = 20
BACKLOG_PER_PASS = 4       # of those, read per pass, so new requests stay quick
SHOW_CLOSED = 150          # closed requests sent to the dashboard besides every open one
REFRESH_SECONDS = 60       # how often a request you offered on is read again
CHECK_SECONDS = 180        # how often a young open request is read again, to drop the closed ones
OLD_CHECK_SECONDS = 900    # the same for one over an hour old
REFRESH_PER_PASS = 6
OFFERS_EVERY = 600         # your own item offers, for pricing item requests
MAX_PRICE = 10_000.0
MAX_TEXT = 500
MAX_MESSAGES = 5           # message versions, sent in turn
MAX_PAIRS = 3000           # your own prices for exact level pairs ("1-75")
HISTORY_DAYS = 90          # offers and counts kept for Stats and "Why am I losing?"
HISTORY_CAP = 20_000
BUCKET = 1800              # counts are kept per half hour, so "today" can start at any time zone's midnight
REPORT_ROWS = 100          # lost requests listed in the report, newest first
REPORT_SECONDS = 20        # the report is worked out again at most this often
OFFERED = ("OfferSubmitted", "OfferWon", "OfferLost", "Accepted", "Pending")

MODES = ("off", "simulate", "live")
DELIVERY_TIMES = ("Minute20", "Hour1", "Hour2", "Hour3", "Hour5", "Hour8", "Hour12", "Day1", "Day2", "Day3",
                  "Day5", "Day7", "Day10", "Day14")
PLATFORMS = ("PC", "PlayStation", "Xbox")
DELIVERY_MODES = ("fixed", "auto")
LEVELS_PER_STEP = 25       # "auto" delivery: every 25 levels or 1 million coins is one job of your base time

# How each Arc Raiders request form is priced. Other games fall back to "review": you read and answer.
KINDS = ("levels", "coins", "items", "flat", "review")
CATEGORY_KINDS = {
    "Power Leveling": "levels",
    "Workshop Leveling": "levels",
    "Stash Upgrade": "levels",
    "Coins Farm": "coins",
    "Blueprint Farm": "items",
    "Custom Request": "items",
    "Quests": "review",
    "Trials": "review",
    "Expedition": "review",
    "Raids": "review",
}

SPAM = re.compile(
    r"https?://|www\.|\b[\w-]+\.(?:com|net|app|xyz|win|io|shop|store)\b|discord|telegram|t\.me/|whatsapp"
    r"|\bbots?\b|automates?|voltstrike|snapbid|firstbid|reviewboost|i'?m a seller|not a buyer|check my store",
    re.I)
BUDGET = re.compile(
    r"(?:less than|under|below|max(?:imum)?|budget|up to|for|at)\s*\$?\s*(\d+(?:[.,]\d+)?)\s*\$?"
    r"|\$\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:\$|(?:usd|dollars?)\b)", re.I)
COINS = re.compile(r"(\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?)\s*(k|m|mil|mill|million|kk)?\b", re.I)
ROMAN = {"i", "ii", "iii", "iv", "v", "vi"}
COMMON = {"blueprint", "augment", "module", "weapon", "raider", "delivery", "shield", "grenade", "recharger",
          "light", "heavy", "medium", "small", "large", "mixed", "bundle"}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_time(value) -> float:
    try:
        text = str(value or "")
        if "." in text:  # .NET writes 7 fractional digits
            head, _, rest = text.partition(".")
            digits = re.match(r"\d*", rest).group(0)
            text = head + "." + digits[:6] + rest[len(digits):]
        moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        return moment.timestamp()
    except ValueError:
        return 0.0


def clean(text) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def money(value) -> float:
    return round(float(value) + 1e-9, 2)


# ---------- settings ----------


REPEAT_HOURS = 24          # "repeat request": the same buyer asked the same thing within this
TRY_ROWS = 60              # how many recent requests "Try" replays
MAX_WORDS = 50


def default_rules() -> dict:
    """Which requests the auto sender leaves for you. Every rule is off until you set it."""
    return {
        "skipWords": [],        # skip when the buyer wrote any of these
        "needWords": [],        # skip unless the buyer wrote at least one of these
        "wholeWords": True,     # "elo" matches "my elo is 900", not "elometer"
        "skipSellers": False,   # the buyer's own account is a verified seller
        "minAccountDays": 0,
        "minReviews": 0,
        "minPositive": 0.0,     # % positive, checked only when the buyer has reviews
        "skipDisputed": False,  # Eldorado counts disputes on the buyer's orders
        "maxPrice": 0.0,        # 0 = no limit
        "skipRepeat": False,
        "skipMethods": [],      # completion methods you don't serve ("Duo")
    }


def default_settings() -> dict:
    return {
        "mode": "off",
        "delivery": "Minute20",
        "deliveryMode": "fixed",
        "message": "",          # the first of `messages`, for desktop apps before 1.15
        "messages": [],         # versions of the message sent with an offer, in turn
        "offerOnly": False,     # send the offer with no message
        "minPrice": 1.0,
        "platforms": list(PLATFORMS),
        "blocked": [],
        "rules": default_rules(),
        "categories": {name: {"kind": kind, "auto": False, "bands": [], "perMillion": 0.0, "flat": 0.0,
                              "markup": 0.0, "delivery": ""}
                       for name, kind in CATEGORY_KINDS.items()},
    }


def _price(value, name) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError(f"{name} must be a number")
    if value < 0 or value > MAX_PRICE:
        raise ValueError(f"{name} must be between 0 and {MAX_PRICE:g}")
    return round(float(value), 4)


def clean_settings(raw, old: dict | None = None) -> dict:
    """Settings as the desktop app sends them, checked. Unknown keys are dropped. Raises ValueError."""
    if not isinstance(raw, dict):
        raise ValueError("send a JSON object")
    out = copy.deepcopy(old or default_settings())
    if "mode" in raw:
        if raw["mode"] not in MODES:
            raise ValueError("mode must be one of " + ", ".join(MODES))
        out["mode"] = raw["mode"]
    if "delivery" in raw:
        if raw["delivery"] not in DELIVERY_TIMES:
            raise ValueError("delivery must be one of " + ", ".join(DELIVERY_TIMES))
        out["delivery"] = raw["delivery"]
    if "deliveryMode" in raw:
        if raw["deliveryMode"] not in DELIVERY_MODES:
            raise ValueError("deliveryMode must be one of " + ", ".join(DELIVERY_MODES))
        out["deliveryMode"] = raw["deliveryMode"]
    out.setdefault("messages", [out["message"]] if out.get("message") else [])
    out.setdefault("offerOnly", False)
    if "messages" in raw:
        given = raw["messages"]
        if not isinstance(given, list) or len(given) > MAX_MESSAGES:
            raise ValueError(f"messages must list up to {MAX_MESSAGES} texts")
        if not all(isinstance(m, str) and len(m) <= MAX_TEXT for m in given):
            raise ValueError(f"each message must be text under {MAX_TEXT} characters")
        out["messages"] = [m.strip() for m in given if m.strip()]
    elif "message" in raw:
        # A desktop app before 1.15 knows one message: it replaces the first version.
        if not isinstance(raw["message"], str) or len(raw["message"]) > MAX_TEXT:
            raise ValueError(f"message must be text under {MAX_TEXT} characters")
        first = raw["message"].strip()
        out["messages"] = ([first] if first else []) + out["messages"][1:]
    out["message"] = out["messages"][0] if out["messages"] else ""
    if "offerOnly" in raw:
        if not isinstance(raw["offerOnly"], bool):
            raise ValueError("offerOnly must be true or false")
        out["offerOnly"] = raw["offerOnly"]
    if "minPrice" in raw:
        out["minPrice"] = _price(raw["minPrice"], "minPrice")
    if "platforms" in raw:
        if not isinstance(raw["platforms"], list) or any(p not in PLATFORMS for p in raw["platforms"]):
            raise ValueError("platforms must list " + ", ".join(PLATFORMS))
        out["platforms"] = [p for p in PLATFORMS if p in raw["platforms"]]
    if "blocked" in raw:
        if not isinstance(raw["blocked"], list) or not all(isinstance(b, str) for b in raw["blocked"]):
            raise ValueError("blocked must list buyer names")
        out["blocked"] = sorted({clean(b)[:60] for b in raw["blocked"] if clean(b)}, key=str.casefold)[:500]
    if "rules" in raw:
        out["rules"] = clean_rules(raw["rules"], out.get("rules"))
    out.setdefault("rules", default_rules())
    for name, given in (raw.get("categories") or {}).items():
        if not isinstance(name, str) or not isinstance(given, dict):
            raise ValueError("categories must map a name to its settings")
        rule = out["categories"].setdefault(clean(name)[:60], {"kind": "review", "auto": False, "bands": [],
                                                               "perMillion": 0.0, "flat": 0.0, "markup": 0.0,
                                                               "delivery": ""})
        if "kind" in given:
            if given["kind"] not in KINDS:
                raise ValueError("kind must be one of " + ", ".join(KINDS))
            rule["kind"] = given["kind"]
        if "auto" in given:
            if not isinstance(given["auto"], bool):
                raise ValueError("auto must be true or false")
            rule["auto"] = given["auto"]
        for key in ("perMillion", "flat"):
            if key in given:
                rule[key] = _price(given[key], key)
        if "markup" in given:
            markup = given["markup"]
            if isinstance(markup, bool) or not isinstance(markup, (int, float)) or not -90 <= markup <= 500:
                raise ValueError("markup must be a percent between -90 and 500")
            rule["markup"] = float(markup)
        if "delivery" in given:
            if given["delivery"] not in ("",) + DELIVERY_TIMES:
                raise ValueError("delivery must be empty or one of " + ", ".join(DELIVERY_TIMES))
            rule["delivery"] = given["delivery"]
        if "bands" in given:
            bands = given["bands"]
            if not isinstance(bands, list) or len(bands) > 30:
                raise ValueError("bands must be a list of up to 30 {upTo, each}")
            clean_bands = []
            for band in bands:
                if not isinstance(band, dict):
                    raise ValueError("each band needs upTo and each")
                up_to = band.get("upTo")
                if isinstance(up_to, bool) or not isinstance(up_to, (int, float)) or up_to != int(up_to) or not 1 <= up_to <= 10_000:
                    raise ValueError("upTo must be a whole level from 1")
                clean_bands.append({"upTo": int(up_to), "each": _price(band.get("each"), "each")})
            rule["bands"] = sorted(clean_bands, key=lambda b: b["upTo"])
        if "pairs" in given:
            rule["pairs"] = clean_pairs(given["pairs"])
    return out


def clean_pairs(pairs) -> dict:
    """Your own price for an exact request, "1-75": {price, delivery}. It wins over the ranges."""
    if not isinstance(pairs, dict) or len(pairs) > MAX_PAIRS:
        raise ValueError(f"pairs must map up to {MAX_PAIRS} level pairs to a price")
    out = {}
    for key, value in pairs.items():
        match = re.fullmatch(r"(\d{1,5})-(\d{1,5})", str(key))
        if not match or int(match.group(1)) >= int(match.group(2)):
            raise ValueError("a pair is written from-to, like 1-75")
        if not isinstance(value, dict):
            raise ValueError("each pair needs a price")
        price = _price(value.get("price"), "price")
        if price <= 0:
            raise ValueError("a pair's price must be above 0")
        delivery = value.get("delivery") or ""
        if delivery not in ("",) + DELIVERY_TIMES:
            raise ValueError("delivery must be empty or one of " + ", ".join(DELIVERY_TIMES))
        out[f"{int(match.group(1))}-{int(match.group(2))}"] = {"price": price, "delivery": delivery}
    return out


def _whole(value, name, top) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != int(value) or not 0 <= value <= top:
        raise ValueError(f"{name} must be a whole number from 0 to {top}")
    return int(value)


def _words(value, name) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(w, str) for w in value):
        raise ValueError(f"{name} must list words")
    out = []
    for word in value:
        word = clean(word).casefold()[:40]
        if word and word not in out:
            out.append(word)
    if len(out) > MAX_WORDS:
        raise ValueError(f"{name} takes up to {MAX_WORDS} words")
    return out


def clean_rules(raw, old: dict | None = None) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("rules must be an object")
    out = dict(default_rules(), **(old or {}))
    for key in ("skipWords", "needWords"):
        if key in raw:
            out[key] = _words(raw[key], key)
    for key in ("wholeWords", "skipSellers", "skipDisputed", "skipRepeat"):
        if key in raw:
            if not isinstance(raw[key], bool):
                raise ValueError(f"{key} must be true or false")
            out[key] = raw[key]
    if "minAccountDays" in raw:
        out["minAccountDays"] = _whole(raw["minAccountDays"], "minAccountDays", 3650)
    if "minReviews" in raw:
        out["minReviews"] = _whole(raw["minReviews"], "minReviews", 100_000)
    if "minPositive" in raw:
        value = raw["minPositive"]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 100:
            raise ValueError("minPositive must be a percent from 0 to 100")
        out["minPositive"] = float(value)
    if "maxPrice" in raw:
        out["maxPrice"] = _price(raw["maxPrice"], "maxPrice")
    if "skipMethods" in raw:
        methods = raw["skipMethods"]
        if not isinstance(methods, list) or len(methods) > 20 or not all(isinstance(m, str) for m in methods):
            raise ValueError("skipMethods must list up to 20 completion methods")
        kept = []
        for method in methods:
            method = clean(method)[:40]
            if method and method.casefold() not in {k.casefold() for k in kept}:
                kept.append(method)
        out["skipMethods"] = kept
    return out


# ---------- reading a request ----------


def field(fields: list, *labels) -> str:
    wanted = {label.casefold() for label in labels}
    for label, value in fields:
        if label.casefold() in wanted:
            return value
    return ""


def words_of(fields: list) -> str:
    """What the buyer typed, without the form's fixed choices."""
    return " | ".join(value for label, value in fields
                      if label.casefold() not in ("platform", "completion method"))


def budget_of(text: str) -> float | None:
    for match in BUDGET.finditer(text or ""):
        raw = next(g for g in match.groups() if g)
        try:
            value = float(raw.replace(",", "."))
        except ValueError:
            continue
        if 0 < value < MAX_PRICE:
            return value
    return None


def coins_of(text: str) -> int | None:
    best = None
    for match in COINS.finditer(text or ""):
        raw = match.group(1)
        number = float(raw.replace(",", "") if re.fullmatch(r"\d{1,3}(?:,\d{3})+", raw) else raw.replace(",", "."))
        unit = (match.group(2) or "").lower()
        if unit == "k":
            number *= 1_000
        elif unit in ("m", "mil", "mill", "million", "kk"):
            number *= 1_000_000
        if number >= 10_000 and (best is None or number > best):
            best = int(number)
    return best


def _tokens(text: str) -> list[str]:
    out = []
    for token in re.findall(r"[a-z0-9]+", (text or "").lower()):
        if len(token) > 3 and token.endswith("s") and not token.endswith("ss") and not token.isdigit():
            token = token[:-1]
        out.append(token)
    return out


def item_name(title: str) -> str:
    """'Snap Hook x1 | ARC Raiders Quick Use | Fast Delivery' -> 'Snap Hook'."""
    head = (title or "").split("|")[0]
    head = re.sub(r"\(\s*([^)]*?)\s*\)", r"\1", head)
    head = re.sub(r"(?<![\w.])(?:x\s*\d+|\d+\s*x)(?![\w.])", " ", head, flags=re.I)
    return clean(head)


def _count_near(tokens: list[str], start: int, end: int) -> int | None:
    """The number written next to an item: '12 Tempest IV', '10x Snap Hook', 'Snap Hook x10'."""
    if start > 0:
        before = tokens[start - 1]
        if before.isdigit():
            return int(before)
        if re.fullmatch(r"\d+x", before):
            return int(before[:-1])
        if before == "x" and start > 1 and tokens[start - 2].isdigit():
            return int(tokens[start - 2])
    if end < len(tokens):
        after = tokens[end]
        if re.fullmatch(r"x\d+", after):
            return int(after[1:])
        if after == "x" and end + 1 < len(tokens) and tokens[end + 1].isdigit():
            return int(tokens[end + 1])
    return None


def match_items(text: str, offers: list) -> tuple[list[dict], list[str]]:
    """Your offers named in the request, with the count asked for. Also near misses: an offer whose name
    matches but for its tier ("25 Anvils" vs "Anvil IV"), which a person should look at."""
    tokens = _tokens(text)
    used = [False] * len(tokens)
    found, maybe = [], []
    named = []
    for offer in offers:
        name = item_name(offer.title)
        name_tokens = _tokens(name)
        if name_tokens and len("".join(name_tokens)) >= 4:
            named.append((offer, name, name_tokens))
    named.sort(key=lambda item: -len("".join(item[2])))
    for offer, name, name_tokens in named:
        wanted = "".join(name_tokens)
        for start in range(len(tokens)):
            if used[start]:
                continue
            joined, end = "", start
            while end < len(tokens) and len(joined) < len(wanted):
                joined += tokens[end]
                end += 1
            if joined != wanted or any(used[start:end]):
                continue
            for i in range(start, end):
                used[i] = True
            size = max(1, bundle_size(offer.title, name))
            found.append({"offer": offer.id, "name": name, "count": _count_near(tokens, start, end),
                          "each": round(offer.price / size, 4), "stock": offer.quantity * size,
                          "state": offer.state})
            break
        else:
            base = [t for t in name_tokens if t not in ROMAN]
            if base != name_tokens and base and "".join(base) in "".join(tokens):
                maybe.append(name)
    # Buyers shorten names: "40 Survivor" for "Looting Mk. 3 (Survivor) Augment". A rare word of an offer's
    # name in the request makes it a near miss for a person to look at.
    taken = {f["name"] for f in found}
    counts = {}
    for _, _, name_tokens in named:
        for token in set(name_tokens):
            counts[token] = counts.get(token, 0) + 1
    words = set(tokens)
    for _, name, name_tokens in named:
        if name not in taken and any(len(t) >= 5 and t not in COMMON and counts[t] <= 3 and t in words
                                     for t in name_tokens):
            maybe.append(name)
    return found, sorted(set(maybe))[:6]


def level_price(bands: list, current: int, desired: int) -> float | None:
    if not bands or desired <= current:
        return None
    total = 0.0
    for level in range(current + 1, desired + 1):
        band = next((b for b in bands if level <= b["upTo"]), None)
        if band is None:
            return None
        total += band["each"]
    return total


def level_steps(bands: list, current: int, desired: int) -> list[str]:
    """'1 → 20: 19 × $0.02 = $0.38', one line per range the request crosses."""
    lines, start = [], current
    for band in bands:
        if start >= desired:
            break
        if band["upTo"] <= start:
            continue
        end = min(desired, band["upTo"])
        count = end - start
        lines.append(f"{start} → {end}: {count} × ${band['each']:g} = ${count * band['each']:.2f}")
        start = end
    return lines


def rule_for(settings: dict, category: str) -> dict:
    """The category's rule; Eldorado writes "Custom Request" in one game and "Custom request" in another."""
    rules = settings["categories"]
    if category in rules:
        return rules[category]
    folded = (category or "").casefold()
    return next((rule for name, rule in rules.items() if name.casefold() == folded), {"kind": "review", "auto": False})


def quote(request: dict, settings: dict, offers: list) -> dict:
    """Your price for a request, how it was worked out, and whether it may go out by itself.

    sure=False means a person should look first: the auto sender only sends sure quotes."""
    rule = rule_for(settings, request["category"])
    kind = rule.get("kind", "review")
    fields = request["fields"]
    words = words_of(fields)
    result = {"kind": kind, "price": None, "basis": "", "sure": False, "why": "", "items": [], "maybe": [],
              "size": 1, "steps": []}
    steps = result["steps"]
    own_delivery = ""
    if kind == "levels":
        try:
            current = int(float(field(fields, "Current level")))
            desired = int(float(field(fields, "Desired level")))
        except (ValueError, OverflowError):   # "inf" or "1e400" overflow, they don't fail as ValueError
            result["why"] = "No levels in the request."
            return result
        if not (0 <= current <= MAX_LEVEL and 0 <= desired <= MAX_LEVEL):
            result["why"] = "Those levels look wrong. Read it and send your own price."
            return result
        pair = (rule.get("pairs") or {}).get(f"{current}-{desired}")
        if pair:
            price = pair["price"]
            own_delivery = pair.get("delivery") or ""
            steps.append(f"{current} → {desired}: your price in the full table ${price:g}")
        else:
            price = level_price(rule.get("bands") or [], current, desired)
            if price is None:
                result["why"] = f"No price for levels {current} to {desired}. Add them in Prices."
                return result
            steps.extend(level_steps(rule["bands"], current, desired))
        result.update(price=price, basis=f"levels {current} → {desired}", sure=True,
                      size=max(1, math.ceil((desired - current) / LEVELS_PER_STEP)))
    elif kind == "coins":
        amount = coins_of(words)
        if not amount or not rule.get("perMillion"):
            result["why"] = "Set a price per million coins." if amount else "No coin amount in the request."
            return result
        price = amount / 1_000_000 * rule["perMillion"]
        steps.append(f"{amount:,} coins × ${rule['perMillion']:g} per million = ${price:.2f}")
        result.update(price=price, basis=f"{amount:,} coins", sure=True,
                      size=max(1, math.ceil(amount / 1_000_000)))
    elif kind == "items":
        found, maybe = match_items(words, [o for o in offers if not o.is_currency])
        result["items"], result["maybe"] = found, maybe
        if not found:
            result["why"] = ("Not one of your offers. " + ("Close: " + ", ".join(maybe) if maybe else "")).strip()
            return result
        missing = [f["name"] for f in found if not f["count"]]
        if missing:
            result["why"] = "How many? No count next to " + ", ".join(missing) + "."
            return result
        total = sum(f["count"] * f["each"] for f in found)
        markup = rule.get("markup") or 0.0
        steps.extend(f"{f['count']} × {f['name']} at ${f['each']:g} = ${f['count'] * f['each']:.2f}" for f in found)
        if markup:
            steps.append(f"{markup:+g}% = ${total * (1 + markup / 100):.2f}")
        result.update(price=total * (1 + markup / 100),
                      basis=" + ".join(f"{f['count']} × {f['name']} {f['each']:g}" for f in found)
                      + (f", {markup:+g}%" if markup else ""))
        closed = [f["name"] for f in found if f["state"] != "Active"]
        short = [f["name"] for f in found if f["count"] > f["stock"]]
        numbers = [int(n) for n in re.findall(r"(?<![\w.$])\d+(?![\w.])", words)]
        unexplained = len(numbers) - len(found) - (1 if budget_of(words) is not None else 0)
        if closed:
            result["why"] = "Your offer is closed or paused: " + ", ".join(closed) + "."
        elif short:
            result["why"] = "Not enough stock: " + ", ".join(short) + "."
        elif maybe or unexplained > 0 or len(found) > 1:
            result["why"] = "Check the request: it may ask for more than this."
        else:
            result["sure"] = True
    elif kind == "flat":
        if not rule.get("flat"):
            result["why"] = "Set a price for this kind of request."
            return result
        steps.append(f"Your set price ${rule['flat']:g}")
        result.update(price=rule["flat"], basis="your set price", sure=True)
    else:
        result["why"] = "Read it and send your own price."
        return result
    floor = settings.get("minPrice") or 0
    if result["price"] < floor:
        steps.append(f"Raised to your lowest price ${floor:g}")
    price = money(max(result["price"], floor))
    result["price"] = price
    result["delivery"] = own_delivery or delivery_for(request["category"], settings, result["size"])
    steps.append(f"Delivery {delivery_text(result['delivery'])}"
                 + (" (from the full table)" if own_delivery else
                    f" ({result['size']} jobs of your time)" if result["size"] > 1 and settings.get("deliveryMode") == "auto"
                    and not rule.get("delivery") else ""))
    budget = budget_of(words)
    if budget is not None and price > budget:
        result["sure"] = False
        result["why"] = f"The buyer asks for under ${budget:g}."
    return result


def _has_word(text: str, word: str, whole: bool) -> bool:
    if not whole:
        return word in text
    return re.search(r"(?<!\w)" + re.escape(word) + r"(?!\w)", text) is not None


def rule_reason(row: dict, settings: dict, others=()) -> str:
    """Why your rules keep the auto sender off this request, or "". Buyer facts Eldorado didn't give are never
    held against the buyer."""
    rules = settings.get("rules") or default_rules()
    if row.get("blocked"):
        return "You blocked this buyer."
    if row.get("platform") and row["platform"] not in settings.get("platforms", PLATFORMS):
        return f"{row['platform']} is not one of your platforms."
    method = field(row.get("fields") or [], "Completion Method")
    if method and method.casefold() in {m.casefold() for m in rules.get("skipMethods") or []}:
        return f"You don't serve {method}."
    text = (row.get("text") or "").casefold()
    whole = rules.get("wholeWords", True)
    hit = next((w for w in rules.get("skipWords") or [] if _has_word(text, w, whole)), None)
    if hit:
        return f"The buyer wrote “{hit}”."
    need = rules.get("needWords") or []
    if need and not any(_has_word(text, w, whole) for w in need):
        return "None of your must-have words: " + ", ".join(need[:5]) + "."
    if rules.get("skipSellers") and row.get("buyerSeller"):
        return "The buyer is a verified seller."
    since = row.get("buyerSince") or 0
    if rules.get("minAccountDays") and since and row.get("created"):
        days = (row["created"] - since) / 86400
        if days < rules["minAccountDays"]:
            return f"The buyer's account is {max(0, int(days))} days old."
    reviews = row.get("buyerOrders")
    if rules.get("minReviews") and reviews is not None and reviews < rules["minReviews"]:
        return f"The buyer has {reviews} reviews."
    score = row.get("buyerScore")
    if rules.get("minPositive") and reviews and score is not None and score < rules["minPositive"]:
        return f"The buyer is {score:.0f}% positive."
    if rules.get("skipDisputed") and (row.get("buyerDisputes") or 0) > 0:
        return "The buyer has disputed orders."
    price = (row.get("quote") or {}).get("price")
    if rules.get("maxPrice") and price is not None and price > rules["maxPrice"]:
        return f"${price:g} is over your highest price ${rules['maxPrice']:g}."
    if rules.get("skipRepeat") and row.get("buyer"):
        for other in others:
            if (other.get("id") != row.get("id") and other.get("buyer") == row["buyer"]
                    and other.get("category") == row.get("category") and other.get("text") == row.get("text")
                    and 0 < row.get("created", 0) - other.get("created", 0) <= REPEAT_HOURS * 3600):
                return "The buyer asked the same thing earlier."
    return ""


def verdict(row: dict, settings: dict, live: bool = False) -> tuple[str, str]:
    """("send", "") when the auto sender would offer on this request, else ("", why not). live=True judges as if
    Live were on, which is what Try shows."""
    rule = rule_for(settings, row["category"])
    q = row.get("quote") or {}
    if row.get("spam"):
        return "", "Looks like spam."
    if row.get("ruleSkip"):
        return "", row["ruleSkip"]
    if q.get("price") is None:
        return "", q.get("why") or "No price."
    if not q.get("sure"):
        return "", q.get("why") or "Check it first."
    if not rule.get("auto"):
        return "", f"Auto is off for {row['category']}."
    if not live and settings["mode"] == "off":
        return "", "Auto offers are off."
    return "send", ""


# ---------- offers on a request ----------


def offer_summary(raw: dict) -> dict:
    """One offer as Eldorado lists it on a request: yours, or after the buyer bought, the one that won."""
    price = ((raw.get("pricePerUnitInUSD") or (raw.get("pricing") or {}).get("pricePerUnit")
              or raw.get("pricePerUnit") or {}).get("amount"))
    seller = raw.get("sellerInfo") or {}
    user = seller.get("user") or {}
    record = seller.get("userOrderInfo") or {}
    return {"id": raw.get("id"), "price": price,
            "delivery": (raw.get("offerDetails") or {}).get("guaranteedDeliveryTime") or raw.get("guaranteedDeliveryTime"),
            "userId": str(raw.get("userId") or user.get("id") or ""), "seller": clean(user.get("username"))[:60],
            "reviews": record.get("ratingCount"), "score": record.get("feedbackScore")}


def message_text(template: str, row: dict, price: float, delivery: str) -> str:
    """A message version with its {tokens} filled in for this request."""
    fields = row.get("fields") or []
    values = {"buyer": row.get("buyer", ""), "nick": row.get("buyer", ""), "price": f"${money(price):g}",
              "delivery": delivery_text(delivery), "request": row.get("text", ""), "game": row.get("game", ""),
              "kind": row.get("category", ""), "from": field(fields, "Current level"), "to": field(fields, "Desired level")}
    return re.sub(r"\{(\w+)\}", lambda m: values.get(m.group(1), m.group(0)), template or "").strip()[:MAX_TEXT]


def _unmix(row: dict) -> None:
    """Before 1.15 the offer that beat you was saved as yours: Eldorado lists only the winner on a request you
    lost. Moves it to `winner`; your own price on those is unknown."""
    mine = row.get("mine") or {}
    offer = row.get("offer") or {}
    if (mine.get("state") == "OfferLost" and offer.get("id") and mine.get("offerId") == offer.get("id")
            and "winner" not in row):
        row["winner"] = {"id": offer["id"], "price": offer.get("price"), "delivery": offer.get("delivery"), "seller": ""}
        row["offer"] = None
        row["mine"] = {k: v for k, v in mine.items() if k in ("state", "by", "at")}


def _outcome(row: dict) -> str:
    state = (row.get("mine") or {}).get("state", "")
    if state == "OfferWon" or state == "Accepted":
        return "won"
    if state == "OfferLost":
        return "lost"
    if (row.get("mine") or {}).get("withdrawn"):
        return "withdrawn"
    if row.get("state") and row["state"] != "Active":
        return "closed"
    return "open"


# ---------- the desk ----------


class RequestDesk:
    def __init__(self, api, path: str, poll_seconds: int = 10, clock=time.time):
        self.api = api
        self.path = path
        self.poll_seconds = poll_seconds
        self.clock = clock
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._offers: list = []
        self._offers_read = 0.0
        self._backfilled = 0.0
        self._backlog: list[dict] = []
        self.problem = ""
        self.last_poll = None
        self._polls: list[tuple[float, float]] = []   # (when, seconds) of each pass in the last hour
        self._errors: list[float] = []
        self.data = self._load()
        self.history_path = (path[:-5] if path.endswith(".json") else path) + "-history.json"
        self.history = self._load_history()
        self._history_dirty = False
        self._report: dict = {}                        # tz -> (when, report)
        if not os.path.exists(self.history_path) and self.data["requests"]:
            self._seed_history()

    # --- storage ---

    def _load(self) -> dict:
        data = {"settings": default_settings(), "requests": {}, "hidden": [], "skipped": [], "forgotten": []}
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except (OSError, ValueError) as error:
            log.error("requests: could not read %s (%s); starting with sending off", self.path, error)
            return data
        if isinstance(saved, dict):
            try:
                data["settings"] = clean_settings(saved.get("settings") or {}, default_settings())
            except ValueError as error:
                log.error("requests: saved settings refused (%s); using the defaults", error)
            if isinstance(saved.get("requests"), dict):
                data["requests"] = {k: v for k, v in saved["requests"].items() if isinstance(v, dict)}
            for key, cap in (("hidden", KEEP_MARKS), ("skipped", KEEP_MARKS), ("forgotten", FORGET)):
                if isinstance(saved.get(key), list):
                    data[key] = [h for h in saved[key] if isinstance(h, str)][-cap:]
            if isinstance(saved.get("me"), str):
                data["me"] = saved["me"]
            if isinstance(saved.get("rotation"), int):
                data["rotation"] = saved["rotation"]
        for row in data["requests"].values():
            _unmix(row)
        return data

    def _load_history(self) -> dict:
        history = {"hours": {}, "offers": {}}
        try:
            with open(self.history_path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return history
        except (OSError, ValueError) as error:
            log.error("requests: could not read %s (%s); starting a new history", self.history_path, error)
            return history
        if isinstance(saved, dict):
            for key in history:
                if isinstance(saved.get(key), dict):
                    history[key] = saved[key]
        return history

    def _seed_history(self) -> None:
        """First start without a history file: the requests already kept (the last few days) fill it, so Stats and
        "Why am I losing?" don't start empty. A closed one counts as closed when it was last read."""
        with self._lock:
            for row in sorted(self.data["requests"].values(), key=lambda r: r.get("created", 0)):
                if not row.get("id"):
                    continue
                self._counted(row)
                self._track(row)
                entry = self.history["offers"].get(row["id"])
                if entry and entry.get("closed"):
                    entry["closed"] = min(row.get("read") or row.get("created") or entry["closed"], entry["closed"])
        log.info("requests: history started from %d kept requests, %d with your offer",
                 len(self.data["requests"]), len(self.history["offers"]))

    def _save_history(self) -> None:
        if not self._history_dirty:
            return
        oldest = self.clock() - HISTORY_DAYS * 86400
        self.history["hours"] = {k: v for k, v in self.history["hours"].items() if int(k) * BUCKET >= oldest}
        offers = sorted(self.history["offers"].values(), key=lambda e: e.get("created", 0), reverse=True)
        self.history["offers"] = {e["id"]: e for e in offers[:HISTORY_CAP] if e.get("created", 0) >= oldest}
        fresh = self.history_path + ".new"
        with open(fresh, "w", encoding="utf-8") as file:
            json.dump(self.history, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(fresh, self.history_path)
        self._history_dirty = False
        self._report = {}

    def _count(self, when: float, **counts) -> None:
        """Adds to the half-hour counts Stats reads. Call under the lock."""
        bucket = self.history["hours"].setdefault(str(int((when or self.clock()) // BUCKET)), {})
        for key, n in counts.items():
            if n:
                bucket[key] = bucket.get(key, 0) + n
        self._history_dirty = True

    def _counted(self, row: dict) -> None:
        """A request read for the first time: what happened to it, for Stats. Call under the lock."""
        if row.get("spam"):
            return
        q = row.get("quote") or {}
        self._count(row.get("created"), seen=1, review=int(q.get("kind") == "review"),
                    noPrice=int(q.get("price") is None and q.get("kind") != "review"),
                    rule=int(bool(row.get("ruleSkip"))))

    def _track(self, row: dict) -> None:
        """Keeps one line per request your account offered on, for 90 days: your price, how it ended, and the
        offer that won when it wasn't yours. Call under the lock."""
        mine = row.get("mine") or {}
        entry = self.history["offers"].get(row["id"])
        if entry is None and not (mine.get("offerId") or mine.get("state") in OFFERED):
            return
        if entry is None:
            entry = self.history["offers"][row["id"]] = {"id": row["id"], "created": row.get("created") or self.clock()}
        before = dict(entry)
        q = row.get("quote") or {}
        entry.update(game=row.get("game", ""), category=row.get("category", ""), buyer=row.get("buyer", ""),
                     basis=(q.get("basis") or row.get("text", ""))[:80])
        if mine.get("price") is not None:
            entry.update(price=mine["price"], delivery=mine.get("delivery"))
        if mine.get("by"):
            entry["by"] = mine["by"]
        if mine.get("at"):
            entry["at"] = mine["at"]
        outcome = _outcome(row)
        if outcome != "open" and entry.get("outcome", "open") == "open":
            entry["closed"] = self.clock()
        entry["outcome"] = outcome
        if row.get("winner") and outcome == "lost":
            w = row["winner"]
            entry["winner"] = {"price": w.get("price"), "delivery": w.get("delivery"), "seller": w.get("seller", ""),
                               "reviews": w.get("reviews"), "score": w.get("score")}
        if entry != before:
            self._history_dirty = True

    def _me(self) -> str:
        """Your Eldorado user id, from your own item offers: it tells your offer on a request from the winner's."""
        if not self.data.get("me"):
            seller = next((o.seller_id for o in self._offers if getattr(o, "seller_id", "")), "")
            if seller:
                self.data["me"] = seller
        return self.data.get("me", "")

    def _save(self) -> None:
        directory = os.path.dirname(self.path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        fresh = self.path + ".new"
        with open(fresh, "w", encoding="utf-8") as file:
            json.dump(self.data, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(fresh, self.path)

    def _is_open(self, row: dict) -> bool:
        now = self.clock()
        return (row.get("state") == "Active" and row.get("created", 0) >= now - LIFE_HOURS * 3600
                and not (row.get("expires") and row["expires"] <= now))

    def _trim(self) -> None:
        """An open request stays for its whole week; the cap and the 72 hours apply to closed ones only.
        Before, 300 rows were about 22 hours of requests, so a day-old open one fell off the list."""
        cutoff = self.clock() - KEEP_HOURS * 3600
        rows = sorted(self.data["requests"].values(), key=lambda r: r.get("created", 0), reverse=True)
        keep = {r["id"] for r in [r for r in rows if self._is_open(r)][:KEEP_OPEN]}
        keep |= {r["id"] for r in [r for r in rows if not self._is_open(r)][:KEEP] if r.get("created", 0) >= cutoff}
        dropped = [k for k in self.data["requests"] if k not in keep]
        if dropped:
            self.data["forgotten"] = (self.data.setdefault("forgotten", []) + dropped)[-FORGET:]
        self.data["requests"] = {k: v for k, v in self.data["requests"].items() if k in keep}

    # --- reads for the dashboard ---

    def report(self, tz_minutes: int = 0) -> dict:
        """Stats and "Why am I losing?" for today (from midnight where you are), 7, 30 and 90 days."""
        tz_minutes = max(-14 * 60, min(14 * 60, int(tz_minutes)))
        now = self.clock()
        cached = self._report.get(tz_minutes)
        if cached and now - cached[0] < REPORT_SECONDS:
            return cached[1]
        with self._lock:
            hours = dict(self.history["hours"])
            offers = [dict(e) for e in self.history["offers"].values()]
            failed_open = sum(1 for r in self.data["requests"].values() if (r.get("mine") or {}).get("error")
                              and r.get("state") == "Active" and not (r.get("mine") or {}).get("offerId"))
        midnight = now - (now + tz_minutes * 60) % 86400
        starts = {"today": midnight, "7": now - 7 * 86400, "30": now - 30 * 86400, "90": now - 90 * 86400}
        periods = {}
        for name, start in starts.items():
            counts = {}
            for key, bucket in hours.items():
                if int(key) * BUCKET >= start - BUCKET / 2:
                    for k, n in bucket.items():
                        counts[k] = counts.get(k, 0) + n
            sent = [e for e in offers if (e.get("at") or e.get("created", 0)) >= start]
            won = [e for e in sent if e.get("outcome") == "won"]
            by_kind = {}
            for e in sent:
                kind = by_kind.setdefault((e.get("game", ""), e.get("category", "")), {"offers": 0, "won": 0, "sold": 0.0})
                kind["offers"] += 1
                if e.get("outcome") == "won":
                    kind["won"] += 1
                    kind["sold"] += e.get("price") or 0
            closed = [e for e in offers if e.get("outcome") in ("won", "lost") and (e.get("closed") or e.get("created", 0)) >= start]
            periods[name] = {
                "seen": counts.get("seen", 0), "noPrice": counts.get("noPrice", 0), "review": counts.get("review", 0),
                "rule": counts.get("rule", 0), "failed": counts.get("failed", 0),
                "offers": len(sent), "auto": sum(1 for e in sent if e.get("by") == "auto"),
                "byYou": sum(1 for e in sent if e.get("by") == "you"),
                "won": len(won), "sold": round(sum(e.get("price") or 0 for e in won), 2),
                "byKind": sorted(({"game": g, "kind": k, **v, "sold": round(v["sold"], 2)} for (g, k), v in by_kind.items()),
                                 key=lambda x: -x["offers"]),
                "losing": _losing(closed),
            }
        lost = sorted((e for e in offers if e.get("outcome") == "lost" and (e.get("closed") or 0) >= starts["90"]),
                      key=lambda e: e.get("closed") or 0, reverse=True)[:REPORT_ROWS]
        report = {"periods": periods, "lost": lost, "failedOpen": failed_open, "since": min(
            [int(k) * BUCKET for k in hours] + [e.get("created", now) for e in offers] + [now])}
        self._report[tz_minutes] = (now, report)
        return report

    def snapshot(self, tz_minutes: int | None = None) -> dict:
        with self._lock:
            data = copy.deepcopy(self.data)
        rows = sorted(data["requests"].values(), key=lambda r: r.get("created", 0), reverse=True)
        hidden, skipped = set(data["hidden"]), set(data["skipped"])
        for row in rows:
            row["hidden"] = row["id"] in hidden
            row["skipped"] = row["id"] in skipped
            row.pop("read", None)   # the desk's own bookkeeping; it moves on rows where nothing else did
        day = self.clock() - 86400
        today = [r for r in rows if r.get("created", 0) >= day]
        stats = {
            "seen": len(today),
            "spam": sum(1 for r in today if r.get("spam")),
            "sent": sum(1 for r in today if (r.get("mine") or {}).get("offerId")),
            "simulated": sum(1 for r in today if (r.get("mine") or {}).get("by") == "simulate"),
            "won": sum(1 for r in today if (r.get("mine") or {}).get("state") == "OfferWon"),
            "ruleSkipped": sum(1 for r in today if r.get("ruleSkip") and not r.get("spam")),
            "seenAfter": _median([r["seenAfter"] for r in today if r.get("seenAfter") is not None]),
            "reaction": _median([r["mine"]["reaction"] for r in today if (r.get("mine") or {}).get("reaction") is not None]),
        }
        shown = {r["id"] for r in rows if self._is_open(r)}
        shown |= {r["id"] for r in [r for r in rows if r["id"] not in shown][:SHOW_CLOSED]}
        out = {"settings": data["settings"], "requests": [r for r in rows if r["id"] in shown], "stats": stats,
               "checked": self.last_poll, "problem": self.problem or None, "health": self.health(),
               "deliveryTimes": list(DELIVERY_TIMES), "kinds": list(KINDS)}
        if tz_minutes is not None:
            out["report"] = self.report(tz_minutes)
        return out

    def health(self) -> dict:
        """How the desk itself is doing: how long a pass takes, how many passed and failed in the last hour,
        and whether Eldorado asked it to slow down."""
        hour = self.clock() - 3600
        polls = [s for t, s in self._polls if t >= hour]
        return {"passes": len(polls), "passSeconds": _median(polls), "errors": sum(1 for t in self._errors if t >= hour),
                "holding": bool(getattr(self.api, "holding", False)), "pollSeconds": self.poll_seconds}

    # --- try your settings ---

    def trial(self, raw: dict, sample: dict | None = None) -> dict:
        """What these settings would do, saved or not: each recent request with its price, how it was worked
        out, and whether it would go out by itself in Live or why not. Sends and saves nothing."""
        with self._lock:
            settings = clean_settings(raw or {}, self.data["settings"])
            rows = sorted((copy.deepcopy(r) for r in self.data["requests"].values() if not r.get("spam")),
                          key=lambda r: r.get("created", 0), reverse=True)[:TRY_ROWS]
            others = list(self.data["requests"].values())
            offers = list(self._offers)
        out = []
        for row in rows:
            out.append(self._judge(row, settings, offers, others))
        counts = {"send": sum(1 for r in out if r["outcome"] == "send"),
                  "rule": sum(1 for r in out if r["outcome"] == "rule"),
                  "you": sum(1 for r in out if r["outcome"] == "you")}
        result = {"rows": out, "counts": counts}
        if sample:
            result["sample"] = self._judge(sample_request(sample), settings, offers, [])
        return result

    @staticmethod
    def _judge(row: dict, settings: dict, offers: list, others: list) -> dict:
        row["quote"] = quote(row, settings, offers)
        row["ruleSkip"] = rule_reason(row, settings, others)
        action, why = verdict(row, settings, live=True)
        outcome = "send" if action else "rule" if row["ruleSkip"] else "you"
        q = row["quote"]
        versions = [] if settings.get("offerOnly") else settings.get("messages") or []
        said = ""
        if versions and q.get("price") is not None:
            said = message_text(versions[0], dict(row, buyer=row.get("buyer") or "buyer123"), q["price"],
                                q.get("delivery") or "")
        return {"id": row.get("id", ""), "category": row.get("category", ""), "game": row.get("game", ""),
                "buyer": row.get("buyer", ""), "created": row.get("created", 0), "text": row.get("text", "")[:200],
                "price": q.get("price"), "delivery": q.get("delivery"), "steps": q.get("steps") or [],
                "basis": q.get("basis", ""), "outcome": outcome, "why": why, "message": said}

    # --- settings ---

    def set_settings(self, raw: dict) -> dict:
        with self._lock:
            self.data["settings"] = clean_settings(raw, self.data["settings"])
            others = list(self.data["requests"].values())
            for row in others:
                row["blocked"] = row.get("buyer", "").casefold() in {b.casefold() for b in self.data["settings"]["blocked"]}
                row["quote"] = quote(row, self.data["settings"], self._offers)
                row["ruleSkip"] = rule_reason(row, self.data["settings"], others)
            self._save()
            log.info("requests: settings saved, mode %s", self.data["settings"]["mode"])
            return copy.deepcopy(self.data["settings"])

    def hide(self, request_id: str, hidden: bool = True) -> None:
        self._mark("hidden", request_id, hidden)

    def skip(self, request_id: str, skipped: bool = True) -> None:
        """A request you don't want: it leaves To answer, and the auto sender leaves it alone."""
        self._mark("skipped", request_id, skipped)

    def _mark(self, key: str, request_id: str, on: bool) -> None:
        with self._lock:
            ids = [h for h in self.data[key] if h != request_id]
            if on:
                ids.append(request_id)
            self.data[key] = ids[-KEEP_MARKS:]
            self._save()

    # --- one request ---

    def _read_one(self, request_id: str, listed: dict | None = None) -> dict:
        raw = self.api.signed_read(ONE.format(request_id))
        details = (raw.get("boostingRequestDetails") or {}).get("descriptionValues") or []
        fields = [[clean(v.get("label"))[:80], clean(v.get("value"))[:MAX_TEXT]]
                  for v in details if isinstance(v, dict) and clean(v.get("value"))]
        buyer = (raw.get("buyerInfo") or {}).get("user") or {}
        record = (raw.get("buyerInfo") or {}).get("userOrderInfo") or {}
        mine = raw.get("sellerDetails") or {}
        mine_state = clean(mine.get("boostingRequestSellerState"))
        # Eldorado lists your own offer here, and on a request someone else won, only the winner's.
        me = self._me()
        own = winner = None
        for item in raw.get("offers") or []:
            if not isinstance(item, dict):
                continue
            summary = offer_summary(item)
            yours = summary["userId"] == me if me and summary["userId"] else mine_state != "OfferLost"
            if yours and own is None:
                own = summary
            elif not yours and winner is None:
                winner = summary
        listed = listed or {}
        return {
            "id": request_id,
            "game": clean(raw.get("gameName") or listed.get("gameName")),
            "gameId": str(raw.get("gameId") or listed.get("gameId") or ""),
            "category": clean(raw.get("gameCategoryTitle") or listed.get("boostingCategoryTitle")),
            "categoryId": str(raw.get("boostingCategoryId") or listed.get("boostingCategoryId") or ""),
            "buyer": clean(buyer.get("username") or listed.get("buyerUsername")),
            "buyerId": str(buyer.get("id") or listed.get("buyerId") or ""),
            "buyerOrders": int(record.get("ratingCount") or 0),
            "buyerScore": record.get("feedbackScore"),
            "buyerNegative": int(record.get("negativeCount") or 0),
            "buyerDisputes": float(record.get("disputedAccountOrderRatio") or 0),
            "buyerSeller": bool(buyer.get("isVerifiedSeller")),
            "buyerSince": parse_time(buyer.get("createdDate")) if buyer.get("createdDate") else 0.0,
            "created": parse_time(raw.get("createdDate") or listed.get("createdDate")),
            "expires": parse_time(raw.get("expireDate")),
            "state": clean(raw.get("state")),
            "sellers": raw.get("availableSellersCount"),
            "viewers": raw.get("viewersCount"),
            "budget": raw.get("desiredPrice"),
            "fields": fields,
            "platform": field(fields, "Platform"),
            "text": words_of(fields),
            "mineState": mine_state,
            "offer": {"id": own["id"], "price": own["price"], "delivery": own["delivery"]} if own else None,
            "winner": winner,
            "read": self.clock(),
        }

    def _merge(self, fresh: dict) -> dict:
        """Keep what this desk did with the request (mine) over what was just read."""
        old = self.data["requests"].get(fresh["id"]) or {}
        mine = dict(old.get("mine") or {})
        if fresh.get("offer"):
            mine.update(offerId=fresh["offer"]["id"], price=fresh["offer"]["price"] or mine.get("price"),
                        delivery=fresh["offer"]["delivery"] or mine.get("delivery"))
        mine["state"] = fresh.pop("mineState") or mine.get("state", "")
        fresh["mine"] = mine
        if not fresh.get("winner"):
            fresh["winner"] = old.get("winner")
        settings = self.data["settings"]
        fresh["spam"] = bool(SPAM.search(fresh["text"]))
        fresh["blocked"] = fresh["buyer"].casefold() in {b.casefold() for b in settings["blocked"]}
        fresh["quote"] = quote(fresh, settings, self._offers)
        fresh["ruleSkip"] = rule_reason(fresh, settings, self.data["requests"].values())
        if "seenAfter" in old:
            fresh["seenAfter"] = old["seenAfter"]
        self.data["requests"][fresh["id"]] = fresh
        self._track(fresh)
        return fresh

    # --- offers ---

    def _body(self, request_id, price, delivery, message) -> dict:
        body = {"boostingRequestId": request_id, "guaranteedDeliveryTime": delivery,
                "pricing": {"quantity": 1, "minQuantity": 1, "volumeDiscounts": None,
                            "pricePerUnit": {"amount": money(price), "currency": "USD"}}}
        if message:
            body["message"] = message
        return body

    def message_for(self, row: dict, price: float, delivery: str, turn: bool = True) -> str:
        """The next message version for this request, so buyers don't all get the same words and a buyer who
        asks again gets another one. "" with Offer only, or with no message. Call under the lock."""
        settings = self.data["settings"]
        versions = settings.get("messages") or ([settings["message"]] if settings.get("message") else [])
        if settings.get("offerOnly") or not versions:
            return ""
        turn_no = self.data.get("rotation", 0)
        buyer = (row.get("buyer") or "").casefold()
        used = [(r.get("mine") or {}).get("variant") for r in self.data["requests"].values()
                if buyer and (r.get("buyer") or "").casefold() == buyer and r.get("id") != row.get("id")]
        used = [u for u in used if isinstance(u, int)]
        if used:
            turn_no = max(turn_no, used[-1] + 1)
        index = turn_no % len(versions)
        if turn:
            self.data["rotation"] = index + 1
            row.setdefault("mine", {})["variant"] = index
        return message_text(versions[index], row, price, delivery)

    def send(self, request_id: str, price, delivery: str | None = None, message: str | None = None,
             by: str = "you") -> dict:
        """Send your offer, or change it when one is already out. Raises ValueError or MarketError."""
        price = _price(price, "price")
        if price <= 0:
            raise ValueError("price must be above 0")
        with self._lock:
            row = self.data["requests"].get(request_id)
            if row is None:
                raise KeyError(request_id)
            delivery = delivery or (row.get("quote") or {}).get("delivery") \
                or delivery_for(row["category"], self.data["settings"])
            if delivery not in DELIVERY_TIMES:
                raise ValueError("delivery must be one of " + ", ".join(DELIVERY_TIMES))
            if message is None:
                message = self.message_for(row, price, delivery)
            offer_id = (row.get("mine") or {}).get("offerId")
        body = self._body(request_id, price, delivery, message)
        try:
            if offer_id:
                self.api.signed_write("PUT", f"{OFFERS}/{offer_id}/update", body)
            else:
                # Create wraps the offer in "details"; update takes it bare (site: Dn({details:t}) vs wn(..., t)).
                self.api.signed_write("POST", OFFERS, {"details": body})
        except MarketError as error:
            self._refused(request_id, error)
        log.info("requests: offer %s on %s: $%.2f, %s (%s)", "changed" if offer_id else "sent", request_id, price,
                 delivery, by)
        fresh = self._read_one(request_id)
        with self._lock:
            row = self._merge(fresh)
            row["mine"].update(price=money(price), delivery=delivery, by=by, at=self.clock(), error="")
            self._track(row)
            self._save()
            self._save_history()
            return copy.deepcopy(row)

    def withdraw(self, request_id: str) -> dict:
        with self._lock:
            row = self.data["requests"].get(request_id)
            if row is None:
                raise KeyError(request_id)
            offer_id = (row.get("mine") or {}).get("offerId")
        if not offer_id:
            raise ValueError("you have no offer on this request")
        try:
            self.api.signed_write("DELETE", f"{OFFERS}/{offer_id}/delete")
        except MarketError as error:
            self._refused(request_id, error)
        log.info("requests: offer withdrawn on %s", request_id)
        fresh = self._read_one(request_id)
        with self._lock:
            row = self._merge(fresh)
            if not fresh.get("offer"):
                row["mine"] = {"state": row["mine"].get("state", ""), "withdrawn": self.clock()}
                self._track(row)
            self._save()
            self._save_history()
            return copy.deepcopy(row)

    def _refused(self, request_id: str, error: MarketError) -> None:
        """Eldorado turned a write down. Read the request again, so one a buyer has already bought ("Cannot
        perform this action on boosting request in state: Bought") leaves the open list. Always raises."""
        try:
            fresh = self._read_one(request_id)
        except MarketError as again:
            if again.status != 404:
                raise error
            fresh = None
        with self._lock:
            if fresh is None:
                row = self.data["requests"].get(request_id) or {}
                row.update(state="Gone", read=self.clock())
            else:
                row = self._merge(fresh)
            self._save()
            state = row.get("state", "")
        if state and state != "Active":
            log.info("requests: %s is %s, write refused: %s", request_id, state, error)
            raise MarketError(closed_text(state), error.status) from error
        raise error

    def _decide(self, row: dict) -> str | None:
        """What the auto sender does with a new request: "simulate", "send" or nothing. Call under the lock."""
        settings = self.data["settings"]
        mode = settings["mode"]
        q = row["quote"]
        action, _ = verdict(row, settings)
        if not action:
            return None
        if row["state"] != "Active" or row["mine"].get("offerId") or row["id"] in self.data["skipped"]:
            return None
        if row["mine"].get("state") not in ("", "WaitingForOffer"):
            return None
        # The auto sender answers new requests only: after a restart, page 1 can hold requests days old.
        created = row.get("created") or 0
        if created and self.clock() - created > AUTO_MAX_AGE:
            return None
        if mode == "simulate":
            row["mine"].update(by="simulate", price=q["price"], at=self.clock(),
                               delivery=q.get("delivery") or delivery_for(row["category"], settings))
            return "simulate"
        return "send"

    # --- the loop ---

    def _refresh_offers(self) -> None:
        if self.clock() - self._offers_read < OFFERS_EVERY:
            return
        try:
            # Every offer, sold out and paused too: a request for one says "out of stock" instead of nothing.
            self._offers = self.api.offers()
            self._offers_read = self.clock()
        except Exception as error:   # a garbled reply must not stop the pass, or re-read every offer each 10 s
            log.warning("requests: could not read your offers: %s", error)
            self._offers_read = self.clock() - OFFERS_EVERY + 60

    def _backfill(self) -> None:
        """Walks the whole `received` list (newest first, `cursorValue` pages) for open requests the desk never
        read: the ones sent before it started, or while the server was down. They are read a few per pass."""
        now = self.clock()
        if now - self._backfilled < BACKFILL_SECONDS:
            return
        self._backfilled = now
        with self._lock:
            skip = set(self.data["requests"]) | set(self.data.get("forgotten") or [])
        oldest = now - LIFE_HOURS * 3600
        found, cursor = {}, None
        try:
            for _ in range(BACKFILL_PAGES):
                query = {"pageSize": str(PAGE)}
                if cursor:
                    query["cursorValue"] = cursor
                reply = self.api.signed_read(RECEIVED, query)
                rows = [r for r in (reply.get("results") or []) if isinstance(r, dict) and r.get("id")]
                for row in rows:
                    if row["id"] not in skip and parse_time(row.get("createdDate")) >= oldest:
                        found.setdefault(row["id"], row)
                cursor = reply.get("nextPageCursor")
                if not rows or not cursor or parse_time(rows[-1].get("createdDate")) < oldest:
                    break
        except MarketError as error:
            log.warning("requests: could not walk the request list: %s", error)
            self._backfilled = now - BACKFILL_SECONDS + 120
        if found:
            log.info("requests: %d older requests to read", len(found))
        self._backlog = list(found.values())

    def _read_backlog(self) -> bool:
        """A few of the older requests. They don't go to the auto sender: it answers new requests only."""
        reads = 0
        while self._backlog and reads < BACKLOG_PER_PASS:
            raw = self._backlog.pop(0)
            with self._lock:
                if raw["id"] in self.data["requests"]:
                    continue
            reads += 1
            try:
                fresh = self._read_one(raw["id"], raw)
            except MarketError as error:
                if error.status == 404:
                    with self._lock:
                        self.data["forgotten"] = (self.data.setdefault("forgotten", []) + [raw["id"]])[-FORGET:]
                else:
                    log.warning("requests: could not read %s: %s", raw["id"], error)
                continue
            with self._lock:
                self._counted(self._merge(fresh))
        return reads > 0

    def poll(self) -> None:
        self._refresh_offers()
        listed = self.api.signed_read(RECEIVED, {"pageSize": str(PAGE)})
        rows = [r for r in (listed.get("results") or []) if isinstance(r, dict) and r.get("id")]
        with self._lock:
            # Forgotten ones were closed or gone (404): reading them again each pass only costs requests.
            known = set(self.data["requests"]) | set(self.data.get("forgotten") or [])
        changed = False
        for raw in rows:
            if raw["id"] in known:
                continue
            try:
                fresh = self._read_one(raw["id"], raw)
            except MarketError as error:
                if error.status == 404:
                    with self._lock:
                        self.data["forgotten"] = (self.data.setdefault("forgotten", []) + [raw["id"]])[-FORGET:]
                else:
                    log.warning("requests: could not read %s: %s", raw["id"], error)
                continue
            with self._lock:
                row = self._merge(fresh)
                self._counted(row)
                age = self.clock() - row.get("created", 0)
                if row.get("created") and age < 300:   # a request that came in while the desk was running
                    row["seenAfter"] = round(max(0.0, age), 1)
                action = self._decide(row)
                price = row["quote"].get("price")
            if action == "send":
                try:
                    self.send(raw["id"], price, by="auto")
                    with self._lock:
                        sent = self.data["requests"][raw["id"]]
                        if sent.get("created"):
                            sent["mine"]["reaction"] = round(max(0.0, self.clock() - sent["created"]), 1)
                except (MarketError, ValueError) as error:
                    with self._lock:
                        self.data["requests"][raw["id"]]["mine"]["error"] = str(error)[:200]
                        self._count(self.clock(), failed=1)
                    log.warning("requests: auto offer on %s failed: %s", raw["id"], error)
            changed = True
        self._backfill()
        changed = self._read_backlog() or changed
        now = self.clock()
        with self._lock:
            skipped = set(self.data["skipped"]) | set(self.data["hidden"])

            def every(r):
                """How often an open request is read again; a bought one then leaves To answer."""
                if (r.get("mine") or {}).get("offerId"):
                    return REFRESH_SECONDS
                if r["id"] in skipped or r.get("spam"):
                    return None
                return CHECK_SECONDS if now - r.get("created", 0) < 3600 else OLD_CHECK_SECONDS

            due = sorted(
                (r for r in self.data["requests"].values() if r.get("state") == "Active"
                 and every(r) is not None and now - r.get("read", 0) >= every(r)),
                key=lambda r: r.get("read", 0))[:REFRESH_PER_PASS]
        for row in due:
            try:
                fresh = self._read_one(row["id"])
            except MarketError as error:
                if error.status == 404:
                    with self._lock:
                        self.data["requests"][row["id"]]["state"] = "Gone"
                        self.data["requests"][row["id"]]["read"] = now
                    changed = True
                continue
            with self._lock:
                self._merge(fresh)
            changed = True
        with self._lock:
            self._trim()
            if changed:
                self._save()
            self._save_history()
        self.last_poll = now_iso()
        self.problem = ""

    def start(self) -> threading.Thread:
        def run():
            while not self._stop.is_set():
                self.pass_once()
                self._stop.wait(self.poll_seconds)

        thread = threading.Thread(target=run, daemon=True, name="requests")
        thread.start()
        return thread

    def pass_once(self) -> None:
        """One poll, timed for the health panel. Never raises."""
        began = self.clock()
        try:
            self.poll()
        except MarketError as error:
            self.problem = str(error)
            self._errors.append(self.clock())
            log.warning("requests: %s", error)
        except Exception as error:  # never take the server down
            self.problem = "The request desk hit a problem; see the server log."
            self._errors.append(self.clock())
            log.exception("requests: %s", error)
        else:
            self._polls.append((self.clock(), round(self.clock() - began, 2)))
        hour = self.clock() - 3600
        self._polls = [p for p in self._polls if p[0] >= hour][-1000:]
        self._errors = [t for t in self._errors if t >= hour][-1000:]

    def stop(self) -> None:
        self._stop.set()


def _losing(closed: list) -> dict:
    """Won against lost, and on the lost ones whose price you know: how often yours was above the winner's,
    by how much (median), and who beat you most."""
    won = sum(1 for e in closed if e.get("outcome") == "won")
    lost = [e for e in closed if e.get("outcome") == "lost"]
    priced = [e for e in lost if e.get("price") and (e.get("winner") or {}).get("price")]
    over = [(e["price"] - e["winner"]["price"]) / e["winner"]["price"] * 100 for e in priced]
    above = [o for o in over if o > 0.5]
    rivals = {}
    for e in lost:
        seller = (e.get("winner") or {}).get("seller")
        if seller:
            rivals[seller] = rivals.get(seller, 0) + 1
    top = sorted(rivals.items(), key=lambda kv: (-kv[1], kv[0].casefold()))[:3]
    total = won + len(lost)
    return {"won": won, "lost": len(lost), "winRate": round(won / total * 100) if total else None,
            "priced": len(priced), "above": len(above), "over": _median(above),
            "rivals": [{"seller": s, "wins": n} for s, n in top]}


def _median(values: list) -> float | None:
    values = sorted(v for v in values if isinstance(v, (int, float)))
    if not values:
        return None
    mid = len(values) // 2
    return round(values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2, 2)


def sample_request(sample: dict) -> dict:
    """A request you type into Try: a kind, what the buyer wrote, and levels for a levels kind."""
    if not isinstance(sample, dict):
        raise ValueError("sample must be an object")
    category = clean(sample.get("category"))[:60]
    if not category:
        raise ValueError("pick a kind of request")
    text = clean(sample.get("text"))[:MAX_TEXT]
    fields = []
    for label, key in (("Current level", "current"), ("Desired level", "desired")):
        value = clean(sample.get(key))
        if value:
            if not re.fullmatch(r"\d{1,5}", value):
                raise ValueError("levels must be whole numbers")
            fields.append([label, value])
    if text:
        fields.append(["Request description", text])
    return {"id": "", "category": category, "fields": fields, "text": words_of(fields), "buyer": "", "platform": "",
            "state": "Active", "mine": {}, "spam": bool(SPAM.search(text)), "blocked": False, "created": 0}


def delivery_minutes(code: str) -> int:
    match = re.fullmatch(r"(Minute|Hour|Day)(\d+)", code or "")
    if not match:
        return 0
    return int(match.group(2)) * {"Minute": 1, "Hour": 60, "Day": 1440}[match.group(1)]


def delivery_for(category: str, settings: dict, size: int = 1) -> str:
    """The delivery time promised for a request: the kind's own time, else your time, and with "auto" a bigger
    job (more levels, more coins) gets the shortest time that covers `size` jobs of your time."""
    rule = rule_for(settings, category)
    if rule.get("delivery"):
        return rule["delivery"]
    base = settings.get("delivery") or "Minute20"
    if settings.get("deliveryMode") != "auto" or size <= 1:
        return base
    want = delivery_minutes(base) * size
    return next((code for code in DELIVERY_TIMES if delivery_minutes(code) >= want), DELIVERY_TIMES[-1])


def closed_text(state: str) -> str:
    if state == "Bought":
        return "A buyer already bought this request, so it is closed. It is gone from To answer."
    if state == "Gone":
        return "This request is gone from Eldorado. It is gone from To answer."
    return f"This request is closed ({state}). It is gone from To answer."


def delivery_text(code: str) -> str:
    match = re.fullmatch(r"(Minute|Hour|Day)(\d+)", code or "")
    if not match:
        return code or ""
    unit, n = match.group(1).lower(), int(match.group(2))
    return f"{n} {unit}{'' if n == 1 else 's'}"
