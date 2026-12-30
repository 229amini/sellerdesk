"""Where alerts go. To add a channel, subclass Channel and register it in build_channels().

A channel implements send(). If its users can answer an alert, it also implements poll_acks()
and returns the order ids they acknowledged. docs/channels.md walks through an example.
"""

from __future__ import annotations

import json
import logging
import re
import time
import urllib.parse
from dataclasses import dataclass

from .config import Settings
from .net import HttpError, request

log = logging.getLogger("sellerdesk")

ACK_LABEL = "Got it"
OPEN_LABEL = "Open"
DONE_PREFIX = "done-"     # an ack that says the order was handed over, before the order id


@dataclass(frozen=True)
class Alert:
    kind: str                 # order, dispute, notice, system
    level: int                # 1 (quiet) to 5 (wake me up)
    title: str
    body: str
    url: str | None = None
    ack_id: str | None = None
    repeat: bool = False      # True when this alert repeats an earlier one
    deadline: float | None = None   # Unix seconds, for the Windows countdown
    window: float | None = None     # delivery window in seconds
    headline: str | None = None     # the title without the time left, which goes stale
    event: str | None = None        # the Eldorado notification event a notice came from
    team: dict | None = None        # {"item", "quantity", "members"} when this order also rings your team


class Channel:
    name = "channel"
    wants_repeats = True      # False for chat rooms, where repeats turn into spam

    def send(self, alert: Alert) -> None:
        raise NotImplementedError

    def poll_acks(self) -> set[str]:
        return set()

    def closed(self, order_id: str) -> None:
        """The order left the open list, whoever delivered it."""

    def acked(self, order_id: str) -> None:
        """Someone answered the order's alarm on another channel, so this one can stop ringing it too."""

    def handover_list(self, payload: str) -> None:
        """The whole hand-over list as JSON, sent when it changes, for an on-screen list (the Windows widget)."""


class Ntfy(Channel):
    """Push to the ntfy app. The "Got it" button publishes the order id to <topic>-ack, and the Windows hand-over
    widget publishes "done-<order id>" there. The hand-over list itself goes to <topic>-handover.

    A phone that was offline gets the server's stored messages when it comes back. So repeats are sent with
    `Cache: no` (only phones online right then get them), each order's alerts share one ntfy sequence id so
    they replace each other on the phone, and a closed or answered order's notification is deleted.
    """

    name = "ntfy"
    TAGS = {"order": ["rotating_light"], "dispute": ["warning"], "notice": ["bell"], "system": ["robot"]}
    SEQUENCE = re.compile(r"[-_A-Za-z0-9]{1,64}")    # what ntfy accepts as a sequence id

    def __init__(self, url, public_url, topic, token, transport=request):
        self.url, self.public_url, self.topic = url, public_url, topic
        self.ack_topic = f"{topic}-ack"
        self.auth = {"Authorization": f"Bearer {token}"} if token else {}
        self.transport = transport
        self.since = str(int(time.time()))

    def send(self, alert):
        message = {"topic": self.topic, "title": alert.title, "message": alert.body,
                   "priority": alert.level, "tags": self.TAGS.get(alert.kind, [])}
        from .engine import alert_kind
        if alert_kind(alert) == "handover":
            message["tags"] = ["package"]   # not the new-order siren icon
        actions = []
        if alert.ack_id:
            headers = dict(self.auth)
            if alert.deadline is not None and alert.window:   # the Windows app reads its countdown from here
                headers.update({"X-Manager-Deadline": str(alert.deadline), "X-Manager-Window": str(alert.window)})
            actions.append({"action": "http", "label": ACK_LABEL, "method": "POST", "clear": True,
                            "url": f"{self.public_url}/{self.ack_topic}", "body": alert.ack_id,
                            "headers": headers})
        if alert.url:   # a button, so tapping the alert to silence it doesn't open a browser
            actions.append({"action": "view", "label": OPEN_LABEL, "url": alert.url})
        if actions:
            message["actions"] = actions
        sequence = self._sequence(alert.ack_id)
        if sequence:
            message["sequence_id"] = sequence
        headers = dict(self.auth)
        if alert.repeat:
            headers["X-Cache"] = "no"
        self.transport("POST", self.url, headers=headers, json_body=message)

    def _sequence(self, ack_id):
        return ack_id if ack_id and self.SEQUENCE.fullmatch(ack_id) else None

    def _answer(self, order_id):
        # The Windows app listens on the ack topic and takes an order id there as "answered", whoever sent it.
        self.transport("POST", self.url, headers=self.auth, json_body={"topic": self.ack_topic, "message": order_id})
        sequence = self._sequence(order_id)
        if sequence:    # take the order's notification off the phone, now or when it next connects
            try:
                self.transport("DELETE", f"{self.url.rstrip('/')}/{self.topic}/{sequence}", headers=self.auth)
            except HttpError:
                pass    # an older ntfy server has no delete; the ack above is what counts

    def closed(self, order_id):
        self._answer(order_id)      # delivered or cancelled: the countdown on screen must go away

    def acked(self, order_id):
        self._answer(order_id)

    def handover_list(self, payload):
        # Its own topic, so the phone (subscribed to the alarm topic only) never shows it. Cached, so a PC that
        # starts later reads the latest list; the engine sends it again every hour while it isn't empty.
        self.transport("POST", self.url, headers=self.auth,
                       json_body={"topic": f"{self.topic}-handover", "message": payload, "priority": 1})

    def poll_acks(self):
        raw = self.transport("GET", f"{self.url}/{self.ack_topic}/json?poll=1&since={self.since}",
                             headers=self.auth)
        acks = set()
        for line in filter(None, raw.splitlines()):
            event = json.loads(line)
            if event.get("event") == "message":
                acks.add(event.get("message", "").strip())
                self.since = event["id"]
        return acks


class Telegram(Channel):
    """Bot messages with an inline "Got it" button. SellerDesk reads button taps with getUpdates."""

    name = "telegram"

    def __init__(self, token, chat_id, transport=request):
        self.api = f"https://api.telegram.org/bot{token}"
        self.chat_id = str(chat_id)
        self.transport = transport
        self.offset = 0

    def send(self, alert):
        message = {"chat_id": self.chat_id, "text": f"{alert.title}\n{alert.body}",
                   "disable_notification": alert.level < 3}
        buttons = []
        if alert.ack_id:
            buttons.append({"text": ACK_LABEL, "callback_data": f"ack:{alert.ack_id}"})
        if alert.url:
            buttons.append({"text": "Open", "url": alert.url})
        if buttons:
            message["reply_markup"] = {"inline_keyboard": [buttons]}
        self.transport("POST", f"{self.api}/sendMessage", json_body=message)

    def poll_acks(self):
        query = urllib.parse.urlencode({"offset": self.offset, "timeout": 0,
                                        "allowed_updates": '["callback_query"]'})
        reply = json.loads(self.transport("GET", f"{self.api}/getUpdates?{query}"))
        acks = set()
        for update in reply.get("result", []):
            self.offset = update["update_id"] + 1
            tap = update.get("callback_query") or {}
            chat = str(((tap.get("message") or {}).get("chat") or {}).get("id"))
            if chat == self.chat_id and (tap.get("data") or "").startswith("ack:"):
                acks.add(tap["data"][4:])
                # The offset already moved past this tap, so a failed reply must not lose the ack with it.
                try:
                    self.transport("POST", f"{self.api}/answerCallbackQuery",
                                   json_body={"callback_query_id": tap["id"], "text": "Alarm stopped"})
                except Exception as error:
                    log.warning("telegram: could not answer a tap: %s", error)
        return acks


class Discord(Channel):
    """Webhook embeds. A webhook can't take button taps, so acks come from other channels."""

    name = "discord"
    wants_repeats = False
    COLORS = {5: 0xD4161C, 4: 0xF2A900, 3: 0x3D5AFE}

    def __init__(self, webhook_url, transport=request):
        self.webhook_url = webhook_url
        self.transport = transport

    def send(self, alert):
        embed = {"title": alert.title, "description": alert.body, "color": self.COLORS.get(alert.level, 0x8A93A6)}
        if alert.url:
            embed["url"] = alert.url
        message = {"username": "SellerDesk", "embeds": [embed]}
        if alert.level >= 5:
            message["content"] = "@here"
        self.transport("POST", self.webhook_url, json_body=message)


class Pushover(Channel):
    name = "pushover"
    PRIORITY = {5: 1, 4: 1, 3: 0, 2: -1, 1: -2}

    def __init__(self, app_token, user_key, transport=request):
        self.app_token, self.user_key = app_token, user_key
        self.transport = transport

    def send(self, alert):
        fields = {"token": self.app_token, "user": self.user_key, "title": alert.title,
                  "message": alert.body, "priority": self.PRIORITY.get(alert.level, 0)}
        if alert.level >= 5:
            fields["sound"] = "siren"
        if alert.url:
            fields["url"] = alert.url
        self.transport("POST", "https://api.pushover.net/1/messages.json",
                       headers={"Content-Type": "application/x-www-form-urlencoded"},
                       data=urllib.parse.urlencode(fields))


def is_claim(claim) -> bool:
    if not isinstance(claim, dict) or not claim.get("key") or not isinstance(claim.get("at"), (int, float)):
        return False
    member = claim.get("member")
    return member is None or isinstance(member, dict) and member.get("id") is not None


class Webhook(Channel):
    """POST each alert as JSON to your own alert server. It handles repeats, so SellerDesk sends only changes."""

    name = "webhook"
    wants_repeats = False

    def __init__(self, url, token, transport=request):
        self.url = url
        self.headers = {"Authorization": f"Bearer {token}"} if token else {}
        self.transport = transport
        self.started = self.answered_since = time.time()   # same clock as the alert server, within a few seconds
        self.reads_answers = True           # False once the server says it has no answers endpoint
        self.team = None                    # Team, which keeps the claims; set with use_team

    def send(self, alert):
        if alert.level < 3 or alert.headline == "Deliver soon":
            return      # the startup note, and a stage the countdown already shows
        message = {"title": alert.headline or alert.title, "body": alert.body, "link": alert.url, "key": alert.ack_id,
                   "deadline": alert.deadline, "window": alert.window, "level": alert.level,
                   "style": "call" if alert.level >= 4 else "notify",
                   "ring": alert.kind == "order" and alert.headline != "New order"}
        from .engine import alert_kind     # the alert server sorts alerts with the same names
        kind = alert_kind(alert)
        if kind == "handover":      # a reminder to finish a trade, so it must not look like a new order
            message.update(style="notify", ring=False)
        if kind:
            message["category"] = kind
        if alert.event:
            message["event"] = alert.event
        if alert.team:
            message["team"] = alert.team
        self.transport("POST", self.url, headers=self.headers, json_body=message)

    def closed(self, order_id):
        self.transport("POST", self.url, headers=self.headers, json_body={"key": order_id, "resolved": True})

    def acked(self, order_id):
        self.transport("POST", self.url, headers=self.headers, json_body={"key": order_id, "answered": True})

    def use_team(self, team):
        """Claims made while SellerDesk was off count too, so reading goes on from where the last run stopped."""
        self.team = team
        if not team.since:
            team.receive([], self.answered_since)
        self.answered_since = team.since

    def members(self) -> list[dict] | None:
        """Who can take team orders: [{"id", "name"}], your own row with "owner". None when the alert server has no teams."""
        try:
            raw = self.transport("GET", f"{self.url.rstrip('/')}/team", headers=self.headers, timeout=10)
        except HttpError as error:
            if error.status in (404, 405):
                return None
            raise
        return [{"id": str(m["id"]), "name": str(m.get("name") or m["id"]), **({"owner": True} if m.get("owner") is True else {}),
                 **({"phone": str(m["phone"])} if m.get("phone") else {})}
                for m in json.loads(raw or "{}").get("members") or [] if isinstance(m, dict) and m.get("id") is not None]

    def rename(self, names: dict[str, str]) -> bool:
        """Sends what you call the members, by id. False when the alert server can't be told."""
        try:
            self.transport("PUT", f"{self.url.rstrip('/')}/team", headers=self.headers, json_body={"names": names}, timeout=10)
        except HttpError as error:
            if error.status in (404, 405, 501):
                return False
            raise
        return True

    def poll_acks(self):
        """Orders answered on the alert server's own apps: GET <events url>/answers?since=<its clock>.

        Answers from before SellerDesk started don't count. A server without the endpoint (404/405) is asked
        once and then left alone. An alert server with teams also sends claims: who took an order, or gave it
        back. Those are saved before `since` moves on, so a failed save reads them again. "handed" lists the orders
        their member handed over in the game, which counts as your Done.
        """
        if not self.reads_answers:
            return set()
        try:
            raw = self.transport("GET", f"{self.url.rstrip('/')}/answers?since={self.answered_since}",
                                 headers=self.headers)
        except HttpError as error:
            if error.status in (404, 405):
                self.reads_answers = False
                return set()
            raise
        reply = json.loads(raw or "{}")
        answers = reply.get("answers") or []
        handed = [h for h in reply.get("handed") or [] if is_claim(h)] if self.team else []
        claims = [c for c in reply.get("claims") or [] if is_claim(c)] if self.team else []
        newest = max([self.answered_since] + [float(a.get("at") or 0) for a in answers + claims + handed])
        if self.team and newest > self.answered_since:
            self.team.receive(claims, newest)
        self.answered_since = newest
        return ({str(a["key"]) for a in answers if a.get("key") and float(a.get("at") or 0) > self.started}
                | {str(c["key"]) for c in claims if c.get("member")}
                | {f"{DONE_PREFIX}{h['key']}" for h in handed})


def build_channels(settings: Settings) -> list[Channel]:
    channels: list[Channel] = []
    if settings.ntfy_url:
        channels.append(Ntfy(settings.ntfy_url, settings.ntfy_public_url, settings.ntfy_topic, settings.ntfy_token))
    if settings.telegram_bot_token and settings.telegram_chat_id:
        channels.append(Telegram(settings.telegram_bot_token, settings.telegram_chat_id))
    if settings.discord_webhook_url:
        channels.append(Discord(settings.discord_webhook_url))
    if settings.pushover_app_token and settings.pushover_user_key:
        channels.append(Pushover(settings.pushover_app_token, settings.pushover_user_key))
    if settings.webhook_url:
        channels.append(Webhook(settings.webhook_url, settings.webhook_token))
    return channels
