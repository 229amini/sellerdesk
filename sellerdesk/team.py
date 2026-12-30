"""Team orders: which members deliver each offer, and who took each order.

The alert server (WEBHOOK_URL) rings the members and decides who was first. SellerDesk tells it whom an order is for, reads the claims back and gives each order to the member's Finance person. docs/channels.md has the
messages. Everything here is in one file, so a claim read just before a restart is still used after it.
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

log = logging.getLogger("sellerdesk")

OFFER_ID = re.compile(r"[\w-]{1,100}")
KEEP_ORDERS = 500
MAX_ITEM = 200
MAX_OFFERS = 1000        # offers in one change
MEMBERS_SECONDS = 60     # how long a read of the member list is good for, the failed ones too
LEARN_SECONDS = 600      # an item is theirs once the order stayed with them this long, so a wrong click can be undone
MAX_NAME = 40            # the longest member name the alert server takes


class Team:
    def __init__(self, path: str, ledger, members, clock=time.time, offers=list, rename=None):
        """offers() lists your offers. rename({member id: name}) tells the alert server what you call its members.

        members() reads [{"id", "name"}], with "owner" on your own row, from the alert server, or None when it has no teams."""
        self.path, self.ledger, self.clock = path, ledger, clock
        self._read_members, self._offers, self._rename = members, offers, rename
        self._lock = threading.Lock()
        self._members_at = self._renamed_at = -math.inf
        self._held = {}      # (member id, offer id) -> when that delivery was first seen in Finance
        self._absent, self._problem = False, ""
        self._data = self._load()

    # ---- storage ----

    def _load(self) -> dict:
        # since: how far the claims were read, on the alert server's clock. offers: by offer id, the ids of the
        # members who deliver it, or True for the whole team (how every tick was kept before 2.1).
        # people: member id -> Finance person id. orders: what the ledger needs of each order that rang the team,
        # because it may have left Paid when its claim comes. claims: read, not yet in the ledger, by order id.
        # taken: order id -> the name of the member who has it now.
        # learned: member id -> offers settled for them, given because they delivered one or taken away by you.
        data = {"since": 0.0, "offers": {}, "people": {}, "members": [], "orders": {}, "claims": {}, "taken": {},
                "learned": {}}
        try:
            with open(self.path, encoding="utf-8") as file:
                saved = json.load(file)
        except FileNotFoundError:
            return data
        except ValueError as error:
            aside = f"{self.path}.bad-{int(time.time())}"
            log.error("team: could not read %s (%s), moved it to %s", self.path, error, aside)
            os.replace(self.path, aside)
            return data
        for key in data:
            if isinstance(saved, dict) and isinstance(saved.get(key), type(data[key])):
                data[key] = saved[key]
        return data

    def _change(self, edit) -> None:
        """Edits a copy and saves it before it counts, so a failed save changes nothing."""
        with self._lock:
            data = copy.deepcopy(self._data)
            edit(data)
            if data == self._data:
                return
            os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
            with open(f"{self.path}.new", "w", encoding="utf-8") as file:
                json.dump(data, file, indent=1)
                file.flush()
                os.fsync(file.fileno())
            os.replace(f"{self.path}.new", self.path)
            self._data = data

    # ---- the poll loop ----

    @property
    def since(self) -> float:
        with self._lock:
            return self._data["since"]

    def ring(self, order) -> dict | None:
        """What the team may see of an order and which members it is for; None when the order is yours only."""
        with self._lock:
            given = copy.copy(self._data["offers"].get(order.offer_id))
        # A request order's title holds the buyer's own words, so it never goes to the team.
        if not given or order.request_id:
            return None
        facts = {"title": order.title, "placed": order.placed, "quantity": order.quantity, "total": order.price or 0.0,
                 "currency": order.currency, "category": order.category, "offer": order.offer_id}

        def edit(data):
            data["orders"][order.id] = facts
            for old in list(data["orders"])[:-KEEP_ORDERS]:
                del data["orders"][old]

        try:
            self._change(edit)
        except OSError as error:    # ring anyway: an order nobody takes costs more than one to assign by hand
            log.warning("team: could not note order %s: %s", order.id, error)
        seen = {"item": order.title[:MAX_ITEM], "quantity": order.quantity}
        return seen if given is True else {**seen, "members": given}

    def receive(self, claims: list[dict], since: float) -> None:
        """Keeps claims until the ledger has them. Raises when they can't be saved, so the caller reads them again."""
        def edit(data):
            for claim in claims:
                key, at, member = str(claim["key"]), float(claim["at"]), claim.get("member")
                if at >= data["claims"].get(key, {"at": 0})["at"]:
                    data["claims"][key] = {"member": None if member is None else str(member["id"]), "at": at}
                    data["taken"].pop(key, None)
                    if member is not None and member.get("name") and str(member["id"]) not in self._owners(data):
                        data["taken"][key] = str(member["name"])
            for old in list(data["taken"])[:-KEEP_ORDERS]:
                del data["taken"][old]
            data["since"] = since

        self._change(edit)

    @staticmethod
    def _owners(data: dict) -> set[str]:
        return {m["id"] for m in data["members"] if m.get("owner")}

    def taken_by(self, order_id: str) -> str:
        """The member who has the order, "" when nobody does. They go by their Finance name once you link them:
        the alert server often knows only the end of their phone number."""
        with self._lock:
            name = self._data["taken"].get(order_id, "")
            claim, people = self._data["claims"].get(order_id), dict(self._data["people"])
        if not name:
            return ""
        member = claim["member"] if claim else self.ledger.claimed_by(order_id)
        return self.ledger.person_name(people.get(member)) or name

    def apply(self) -> None:
        """Puts waiting claims in the ledger. One that can't be saved waits for the next check.

        An order you accept yourself stays under To assign: you often accept only to beat the clock, and somebody
        else delivers it."""
        with self._lock:
            waiting = copy.deepcopy(self._data["claims"])
            people, orders, owners = dict(self._data["people"]), dict(self._data["orders"]), self._owners(self._data)
        for key, claim in sorted(waiting.items(), key=lambda item: item[1]["at"]):
            member = None if claim["member"] in owners else claim["member"]
            try:
                done = self.ledger.apply_claim(key, member, claim["at"], people.get(member), orders.get(key))
            except ValueError as error:     # the order can't be stored as it is; trying again won't help
                done = f"left to assign: {error}"
            log.info("team: order %s %s: %s", key, "taken" if claim["member"] else "given back", done)

            def edit(data, key=key, claim=claim):
                if data["claims"].get(key) == claim:
                    del data["claims"][key]

            self._change(edit)

    def learn(self) -> None:
        """Gives each member the offers they have delivered, by Finance. Once per member and offer: what you take
        away from them stays away."""
        own = {offer.id for offer in self._offers()}
        if not own:
            return      # your offers are not read yet
        with self._lock:
            people = {m["id"]: self._data["people"].get(m["id"]) for m in self._data["members"] if not m.get("owner")}
            learned = {member: set(offers) for member, offers in self._data["learned"].items()}
        delivered, now = self.ledger.delivered(), self.clock()
        pairs = {(member, offer) for member, person in people.items()
                 for offer in (delivered.get(person, set()) & own) - learned.get(member, set())}
        self._held = {pair: self._held.get(pair, now) for pair in pairs}
        ready = sorted(pair for pair, since in self._held.items() if now - since >= LEARN_SECONDS)
        if not ready:
            return

        def edit(data):
            for member, offer in ready:
                if self._settle(data, member, offer):
                    to = data["offers"].get(offer, [])
                    if to is not True and member not in to:
                        data["offers"][offer] = to + [member]

        self._change(edit)
        log.info("team: gave members %d offers they have delivered", len(ready))

    @staticmethod
    def _settle(data: dict, member: str, offer: str) -> bool:
        """Notes that learn() is done with this pair; False when it already was."""
        done = data["learned"].setdefault(member, [])
        if offer in done:
            return False
        done.append(offer)
        return True

    def share_names(self) -> None:
        """Tells the alert server the Finance names, so its own notices don't call a member by their phone number."""
        if self._rename is None or self.clock() - self._renamed_at < MEMBERS_SECONDS:
            return
        with self._lock:
            members, people = copy.deepcopy(self._data["members"]), dict(self._data["people"])
        names = {m["id"]: self.ledger.person_name(people.get(m["id"])).strip()[:MAX_NAME].strip() for m in members if not m.get("owner")}
        names = {m["id"]: names[m["id"]] for m in members if names.get(m["id"]) and names[m["id"]] != m["name"]}
        if not names:
            return
        self._renamed_at = self.clock()
        if not self._rename(names):
            self._rename = None     # an alert server that can't be told; asked again after a restart
            return

        def edit(data):
            for member in data["members"]:
                member["name"] = names.get(member["id"], member["name"])

        self._change(edit)

    # ---- the desktop app ----

    def _refresh_members(self) -> None:
        with self._lock:
            if self.clock() - self._members_at < MEMBERS_SECONDS:
                return
            self._members_at = self.clock()
        try:
            members = self._read_members()
        except Exception as error:      # the last list read stays on screen
            log.warning("team: could not read the members: %s", error)
            self._problem = "Your alert server didn't answer, so this may not be the latest team."
            return
        self._absent, self._problem = members is None, ""
        if members is not None:
            self._change(lambda data: data.update(members=members))

    def view(self) -> dict | None:
        """Who delivers what, and the members with their Finance person; None when the alert server has no teams.

        offers is for desktop apps older than 2.1, which know a tick per offer and no members."""
        self._refresh_members()
        if self._absent:
            return None
        with self._lock:
            data = copy.deepcopy(self._data)
        known = {m["id"] for m in data["members"]}
        given = {offer: True if to is True else [m for m in to if m in known] for offer, to in data["offers"].items()}
        return {"offers": sorted(data["offers"]), "given": given, "problem": self._problem,
                "members": [{**m, "person": data["people"].get(m["id"])} for m in data["members"]]}

    def set_offer(self, offer_id: str, body: dict) -> dict | None:
        on = body.get("on")
        if not isinstance(on, bool):
            raise ValueError("on must be true or false")
        if on:
            self._change(lambda data: data["offers"].update({offer_id: True}))
        else:
            def edit(data):
                data["offers"].pop(offer_id, None)
                for member in data["members"]:
                    if not member.get("owner"):
                        self._settle(data, member["id"], offer_id)

            self._change(edit)
        return self.view()

    def set_items(self, member_id: str, body: dict) -> dict | None:
        """Gives a member offers to deliver and takes others away: {"add": [offer ids], "remove": [offer ids]}."""
        add, remove = body.get("add") or [], body.get("remove") or []
        for ids in (add, remove):
            if not isinstance(ids, list) or len(ids) > MAX_OFFERS or not all(isinstance(i, str) and OFFER_ID.fullmatch(i) for i in ids):
                raise ValueError("add and remove must be lists of offer ids")

        def edit(data):
            known = [m["id"] for m in data["members"] if not m.get("owner")]
            if member_id not in known:
                raise ValueError("that member isn't in your team")
            for offer in add:
                to = data["offers"].get(offer, [])
                if to is not True and member_id not in to:
                    data["offers"][offer] = to + [member_id]
            for offer in remove:
                self._settle(data, member_id, offer)
                to = data["offers"].get(offer, [])
                left = [m for m in (known if to is True else to) if m != member_id]
                if left:
                    data["offers"][offer] = left
                else:
                    data["offers"].pop(offer, None)

        self._change(edit)
        return self.view()

    def set_person(self, member_id: str, body: dict) -> dict | None:
        """Whose orders a member's claims become in Finance; null unlinks. Counts for claims from now on."""
        person = body.get("person")
        if person is not None and not (isinstance(person, str) and self.ledger.has_person(person)):
            raise ValueError("that person isn't in Finance")
        if person is None:
            self._change(lambda data: data["people"].pop(member_id, None))
        else:
            self._change(lambda data: data["people"].update({member_id: person}))
        return self.view()
