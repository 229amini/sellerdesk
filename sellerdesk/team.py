"""Team orders: the offers whose orders also ring your team on your alert server, and who took each order.

The alert server (WEBHOOK_URL) rings the members and decides who was first. SellerDesk tells it which orders are
the team's, reads the claims back and gives each order to the member's Finance person. docs/channels.md has the
messages. Everything here is in one file, so a claim read just before a restart is still used after it.
"""

from __future__ import annotations

import copy
import json
import logging
import math
import os
import threading
import time

log = logging.getLogger("sellerdesk")

KEEP_ORDERS = 500
MAX_ITEM = 200
MEMBERS_SECONDS = 60     # how long a read of the member list is good for, the failed ones too


class Team:
    def __init__(self, path: str, ledger, members, clock=time.time):
        """members() reads [{"id", "name"}] from the alert server, or None when it has no teams."""
        self.path, self.ledger, self.clock = path, ledger, clock
        self._read_members = members
        self._lock = threading.Lock()
        self._members_at = -math.inf
        self._absent, self._problem = False, ""
        self._data = self._load()

    # ---- storage ----

    def _load(self) -> dict:
        # since: how far the claims were read, on the alert server's clock. offers: the ticked ones, by offer id.
        # people: member id -> Finance person id. orders: what the ledger needs of each order that rang the team,
        # because it may have left Paid when its claim comes. claims: read, not yet in the ledger, by order id.
        # taken: order id -> the name of the member who has it now.
        data = {"since": 0.0, "offers": {}, "people": {}, "members": [], "orders": {}, "claims": {}, "taken": {}}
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
        """What the team may see of an order on a ticked offer; None when the order is yours only."""
        with self._lock:
            ticked = order.offer_id in self._data["offers"]
        # A request order's title holds the buyer's own words, so it never goes to the team.
        if not ticked or order.request_id:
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
        return {"item": order.title[:MAX_ITEM], "quantity": order.quantity}

    def receive(self, claims: list[dict], since: float) -> None:
        """Keeps claims until the ledger has them. Raises when they can't be saved, so the caller reads them again."""
        def edit(data):
            for claim in claims:
                key, at, member = str(claim["key"]), float(claim["at"]), claim.get("member")
                if at >= data["claims"].get(key, {"at": 0})["at"]:
                    data["claims"][key] = {"member": None if member is None else str(member["id"]), "at": at}
                    data["taken"].pop(key, None)
                    if member is not None and member.get("name"):
                        data["taken"][key] = str(member["name"])
            for old in list(data["taken"])[:-KEEP_ORDERS]:
                del data["taken"][old]
            data["since"] = since

        self._change(edit)

    def taken_by(self, order_id: str) -> str:
        """The member who has the order, "" when nobody does."""
        with self._lock:
            return self._data["taken"].get(order_id, "")

    def apply(self) -> None:
        """Puts waiting claims in the ledger. One that can't be saved waits for the next check."""
        with self._lock:
            waiting = copy.deepcopy(self._data["claims"])
            people, orders = dict(self._data["people"]), dict(self._data["orders"])
        for key, claim in sorted(waiting.items(), key=lambda item: item[1]["at"]):
            try:
                done = self.ledger.apply_claim(key, claim["member"], claim["at"], people.get(claim["member"]), orders.get(key))
            except ValueError as error:     # the order can't be stored as it is; trying again won't help
                done = f"left to assign: {error}"
            log.info("team: order %s %s: %s", key, "taken" if claim["member"] else "given back", done)

            def edit(data, key=key, claim=claim):
                if data["claims"].get(key) == claim:
                    del data["claims"][key]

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
        """The ticked offers and the members with their Finance person; None when the alert server has no teams."""
        self._refresh_members()
        if self._absent:
            return None
        with self._lock:
            data = copy.deepcopy(self._data)
        return {"offers": sorted(data["offers"]), "problem": self._problem,
                "members": [{**m, "person": data["people"].get(m["id"])} for m in data["members"]]}

    def set_offer(self, offer_id: str, body: dict) -> dict | None:
        on = body.get("on")
        if not isinstance(on, bool):
            raise ValueError("on must be true or false")
        if on:
            self._change(lambda data: data["offers"].update({offer_id: True}))
        else:
            self._change(lambda data: data["offers"].pop(offer_id, None))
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
