"""Thank-you messages in the order chat.

Two moments: the buyer clicks Received (a thank-you), and an order sits Delivered for an hour without Received (a
thank-you that asks the buyer to confirm). Each order gets each message once. Orders delivered or received before
the switch went on get nothing, so turning it on never messages old buyers.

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
RECEIVED_WITHIN = 6 * 3600     # a Received older than this (the server was down) is left alone
CONFIRM_WITHIN = 24 * 3600     # the confirm nudge goes only within a day of delivery
QUIET_SECONDS = 15 * 60        # a chat this fresh is still a conversation: the nudge waits
RECENT_SECONDS = 3 * 3600      # a chat this fresh skips the greeting
MAX_SENDS = 5                  # per pass, so a surprise can't flood buyers
MAX_TRIES = 3
KEEP_DAYS = 14

TEXT_LIMIT = 1000


def default_settings() -> dict:
    return {
        "enabled": False,
        "greeting": "Hey!",
        "received": "Thanks a ton for the order 🙌 Hope to see you again!",
        "confirm": "Your order's all set 🙌 If everything looks good, a quick click on \"Received\" would help us a lot. Thanks!",
        "confirmMinutes": 60,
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
    for key in ("greeting", "received", "confirm"):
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
    return out


def compose(settings: dict, kind: str, last_at: float | None, now: float) -> str:
    """The message: the greeting first, unless someone wrote in this chat in the last few hours."""
    body = settings[kind]
    greeting = settings.get("greeting", "")
    if greeting and (last_at is None or now - last_at >= RECENT_SECONDS):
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


class ThankYou:
    def __init__(self, api, path: str, talk_url: str, clock=time.time, post=http_post):
        self.api = api
        self.path = path
        self.talk_url = talk_url.rstrip("/")
        self.clock = clock
        self.post = post
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._chat: dict = {}
        self.problem = ""
        self.last_pass = None
        self.data = self._load()

    # --- storage ---

    def _load(self) -> dict:
        data = {"settings": default_settings(), "since": None, "sent": {}, "tries": {}}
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
            for key in ("sent", "tries"):
                if isinstance(saved.get(key), dict):
                    data[key] = saved[key]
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

    def _chat_auth(self) -> dict:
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

    def _orders(self, state: str) -> list[dict]:
        reply = self.api.signed_read(ORDERS, {"orderState": state, "pageSize": 50})
        rows = reply.get("results") if isinstance(reply, dict) else None
        return [r for r in rows or [] if isinstance(r, dict) and r.get("id") and r.get("talkJsConversationId")]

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
            if (when and when >= since and wait <= now - when <= CONFIRM_WITHIN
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
        due = self._due(now)
        sent_now = 0
        for kind, order, _ in due:
            if sent_now >= MAX_SENDS:
                break
            auth = self._chat_auth()
            chat = {k: auth[k] for k in ("appId", "userId", "token")}
            chat["conversationId"] = order["talkJsConversationId"]
            seen = self.post(f"{self.talk_url}/chat", chat)
            if not seen.get("participant"):
                self._mark(order["id"], kind, -now)   # not our chat: never try again
                continue
            last_at = seen["lastAt"] / 1000 if isinstance(seen.get("lastAt"), (int, float)) else None
            if kind == "confirm" and last_at is not None and now - last_at < QUIET_SECONDS:
                continue                              # they are still talking; next pass
            text = compose(settings, kind, last_at, now)
            # Marked and saved before sending: a crash mid-send must not send it twice.
            self._mark(order["id"], kind, now)
            try:
                self.post(f"{self.talk_url}/send", {**chat, "text": text})
            except Exception:
                self._unmark(order["id"], kind)
                raise
            sent_now += 1
            log.info("thanks: %s message sent for order %s", kind, order["id"])
        return sent_now

    def _mark(self, order_id: str, kind: str, when: float) -> None:
        with self._lock:
            self.data["sent"].setdefault(order_id, {})[kind] = when
            self._save()

    def _unmark(self, order_id: str, kind: str) -> None:
        """A send that failed: try again on a later pass, up to MAX_TRIES times."""
        with self._lock:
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
