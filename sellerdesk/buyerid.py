"""The game ID to trade with, for the hand-over list.

ARC Raiders orders ask the buyer for an Embark ID (Name#1234). Some leave it out, some type only their name, and some
write or correct it in the chat. So the one on the order form counts only when it looks like an Embark ID, and the newest
one the buyer wrote in the order chat is kept beside it. The chat is read again now and then while the order waits.

It all runs on its own thread: the alarm loop only asks what is known and never waits for a chat.
"""

from __future__ import annotations

import logging
import re
import threading
import time
import urllib.parse

from .rivals import GAME_ID
from .thanks import ChatAuth, http_post

log = logging.getLogger("sellerdesk")

EMBARK_ID = re.compile(r"(?<![^\s:,;(\"'])([^\s#:,;(\"']{2,32}#\d{4})(?!\w)")
EXAMPLES = ("name#1234", "username#1234")      # sellers write these when they ask, and buyers quote them
LOOK_EVERY = 120               # the chat of a waiting order is read again this often
SLOW_AFTER = 30 * 60           # an order waiting this long is looked at less
SLOW_EVERY = 600
FORGET = 600                   # nobody asked about the order for this long: it is handed over


def embark_ids(text) -> list[str]:
    """Every Embark ID in the text, in order."""
    return [found for found in EMBARK_ID.findall(str(text or "")) if found.lower() not in EXAMPLES]


def from_form(value) -> str:
    """The Embark ID in what the buyer typed on the order form, "" when it isn't one. "Name # 1234" counts."""
    found = embark_ids(re.sub(r"\s*#\s*", "#", str(value or "")))
    return found[-1] if found else ""


def from_chat(messages) -> str:
    """The newest Embark ID in the buyer's messages (newest message first)."""
    for text in messages or []:
        found = embark_ids(text)
        if found:
            return found[-1]
    return ""


class BuyerIds:
    def __init__(self, api, talk_url: str = "", clock=time.time, post=http_post):
        self.api = api
        self.talk_url = talk_url.rstrip("/")
        self.clock = clock
        self.post = post
        self.auth = ChatAuth(api, clock)
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._orders: dict[str, dict] = {}     # order id -> {form, written, asked, first, due, chat}; chat is None until the form was read

    def of(self, order_id: str) -> tuple[str, str]:
        """The buyer's ID from the form and the one from the chat, as far as known. Asking puts the order in line."""
        now = self.clock()
        with self._lock:
            order = self._orders.get(order_id)
            if order is None:
                order = self._orders[order_id] = {"form": "", "written": "", "first": now, "due": now, "chat": None}
                self._wake.set()
            order["asked"] = now
            return order["form"], order["written"]

    def run_pass(self) -> None:
        now = self.clock()
        with self._lock:
            for order_id in [k for k, o in self._orders.items() if now - o["asked"] > FORGET]:
                del self._orders[order_id]
            due = [(k, o) for k, o in self._orders.items() if o["due"] <= now]
        for order_id, order in due:
            order["due"] = now + (LOOK_EVERY if now - order["first"] < SLOW_AFTER else SLOW_EVERY)
            try:
                self._look(order_id, order)
            except Exception as error:     # the next look tries again
                log.warning("reading the buyer's ID of %s failed: %s", order_id, error)

    def _look(self, order_id: str, order: dict) -> None:
        if order["chat"] is None:
            order["form"], order["chat"] = self._form(order_id)
        if not order["chat"] or not self.talk_url:
            return
        auth = self.auth.get()
        chat = {**{k: auth[k] for k in ("appId", "userId", "token")}, "conversationId": order["chat"]}
        order["written"] = from_chat(self.post(f"{self.talk_url}/messages", chat).get("messages")) or order["written"]

    def _form(self, order_id: str) -> tuple[str, str]:
        """The ID on the order form and the order's chat. Other delivery details, such as a password, are never read."""
        path = f"/api/v1/orders/me/{urllib.parse.quote(order_id, safe='')}"
        raw = self.api.signed_read(path)
        if str((raw.get("orderOfferDetails") or {}).get("gameId") or "") != GAME_ID:
            return "", ""
        typed = ""
        for detail in (raw.get("deliveryDetailsSubmission") or {}).get("details") or []:
            if detail.get("type") == "EmbarkID" and detail.get("id"):
                found = self.api.signed_read(f"{path}/delivery-details/{urllib.parse.quote(str(detail['id']), safe='')}")
                typed = from_form(found.get("value"))
                break
        return typed, str(raw.get("talkJsConversationId") or "")

    def start(self) -> threading.Thread:
        def run():
            while True:
                self._wake.wait(20)
                self._wake.clear()
                try:
                    self.run_pass()
                except Exception:       # an ID is a convenience: it must never take the server down
                    log.exception("buyer IDs: pass failed")

        thread = threading.Thread(target=run, daemon=True, name="buyer-ids")
        thread.start()
        return thread
