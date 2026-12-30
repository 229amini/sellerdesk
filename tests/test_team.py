import json
import os
import tempfile
import threading
import unittest
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock
from urllib.parse import parse_qs, urlsplit

from sellerdesk.channels import Webhook
from sellerdesk.config import Settings
from sellerdesk.eldorado import Order
from sellerdesk.engine import Engine
from sellerdesk.ledger import Ledger
from sellerdesk.team import Team
from tests.test_engine import FakeApi, FakeClock, Recorder

WINDOW = 1200


class AlertServer:
    """The alert server's side of the contract, over real HTTP."""

    def __init__(self, teams=True):
        self.events, self.claims, self.answers, self.sinces = [], [], [], []
        self.handed = []
        self.members = [{"id": 1, "name": "Owner", "owner": True}, {"id": 7, "name": "Sam"}, {"id": 8, "name": "Kim"}]
        self.renames, self.takes_names = [], True
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, value):
                body = json.dumps(value).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                outer.events.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.reply(200, {"id": 1})

            def do_PUT(self):
                names = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["names"]
                if not (teams and outer.takes_names):
                    return self.reply(404, {"error": "not found"})
                outer.renames.append(names)
                for member in outer.members:
                    member["name"] = names.get(str(member["id"]), member["name"])
                self.reply(200, {"members": outer.members})

            def do_GET(self):
                path = urlsplit(self.path).path
                if path == "/v1/events/answers":
                    since = float(parse_qs(urlsplit(self.path).query)["since"][0])
                    outer.sinces.append(since)
                    found = {"now": 0, "answers": [a for a in outer.answers if a["at"] > since]}
                    if teams:
                        found["claims"] = [c for c in outer.claims if c["at"] > since]
                        found["handed"] = [h for h in outer.handed if h["at"] > since]
                    self.reply(200, found)
                elif path == "/v1/events/team" and teams:
                    self.reply(200, {"members": outer.members})
                else:
                    self.reply(404, {"error": "not found"})

        self.http = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.http.server_port}/v1/events"
        threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True).start()

    def claim(self, key, member, at):
        """One row per order, like the real one: only the latest claim is there to read."""
        self.claims = [c for c in self.claims if c["key"] != key]
        name = {m["id"]: m["name"] for m in self.members}.get(member)
        self.claims.append({"key": key, "at": at, "member": member and {"id": member, "name": name}})

    def orders(self):
        return [e for e in self.events if e.get("category") in ("order", "deadline")]

    def close(self):
        self.http.shutdown()
        self.http.server_close()


class TeamCase(unittest.TestCase):
    teams = True
    own = [mock.Mock(id="offer-1"), mock.Mock(id="offer-2")]

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.hub = AlertServer(self.teams)
        self.addCleanup(self.hub.close)
        self.clock = FakeClock()
        self.api = FakeApi()
        self.sam = self.start().add_person("Sam P")[0]["id"]
        self.kim = self.ledger.add_person("Kim P")[0]["id"]

    def start(self, at=None):
        """A fresh process on the same files. The channel's clock starts at `at`."""
        self.ledger = Ledger(os.path.join(self.dir.name, "ledger.json"))
        with mock.patch("sellerdesk.channels.time.time", return_value=at or self.clock.now):
            self.webhook = Webhook(self.hub.url, "key")
        self.team = Team(os.path.join(self.dir.name, "team.json"), self.ledger, self.webhook.members, clock=self.clock,
                         offers=lambda: self.own, rename=self.webhook.rename)
        self.webhook.use_team(self.team)
        self.phone = Recorder()
        state = getattr(self, "engine", None) and json.loads(json.dumps(self.engine.state))
        self.engine = Engine(self.api, [self.webhook, self.phone], Settings(), state, clock=self.clock)
        self.engine.team = self.team
        return self.ledger

    def order(self, order_id="o1", **changes):
        return replace(Order(order_id, "1M Coins", 3, 6.3, "USD", "bob", f"https://x/order/{order_id}", self.clock.now,
                             WINDOW, offer_id="offer-1", placed="2026-11-01T10:00:00.1234567Z", category="Currency"), **changes)

    def tick(self, seconds=30):
        self.clock.now += seconds
        self.engine.tick()

    def shares(self, order_id="o1"):
        order = self.ledger.snapshot()["orders"].get(order_id)
        return order and [(s["person"], s["units"]) for s in order["shares"]]

    def paid(self, ticked=True, linked=True):
        """An order that rang the team."""
        if ticked:
            self.team.set_offer("offer-1", {"on": True})
        if linked:
            self.team.set_person("7", {"person": self.sam})
            self.team.set_person("8", {"person": self.kim})
        self.api.paid = [self.order()]
        self.tick()

    def by_hand(self, *shares):
        body = {"title": "1M Coins", "placed": "2026-11-01T10:00:00Z", "quantity": 3, "total": 6.3,
                "currency": "USD", "category": "Currency", "offer": "offer-1"}
        self.ledger.put_order("o1", {**body, "shares": [{"person": p, "units": u} for p, u in shares]})


class Ringing(TeamCase):
    def test_a_ticked_offer_sends_the_team_on_every_stage(self):
        self.paid()
        self.tick(WINDOW * 0.85)
        self.tick(WINDOW * 0.2)
        sent = self.hub.orders()
        self.assertEqual([e["title"] for e in sent], ["New order", "Deadline close", "Order is late"])
        self.assertEqual([e["team"] for e in sent], [{"item": "1M Coins", "quantity": 3}] * 3)
        self.assertIn("6.30 USD", sent[0]["body"])      # the owner's own text stays as it was

    def test_offers_start_unticked(self):
        self.paid(ticked=False)
        self.assertNotIn("team", self.hub.orders()[0])
        self.team.set_offer("offer-1", {"on": True})
        self.team.set_offer("offer-1", {"on": False})
        self.api.paid.append(self.order("o2"))
        self.tick()
        self.assertNotIn("team", self.hub.orders()[1])

    def test_an_order_is_for_the_members_who_deliver_the_offer(self):
        self.team.view()
        self.team.set_items("7", {"add": ["offer-1", "offer-2"]})
        self.assertEqual(self.team.set_items("8", {"add": ["offer-2"]})["given"], {"offer-1": ["7"], "offer-2": ["7", "8"]})
        self.api.paid = [self.order(), self.order("o2", offer_id="offer-2"), self.order("o3", offer_id="offer-3")]
        self.tick()
        self.assertEqual({e["key"]: e.get("team", {}).get("members") for e in self.hub.orders()}, {"o1": ["7"], "o2": ["7", "8"], "o3": None})
        self.team.set_items("7", {"remove": ["offer-1"]})
        self.tick(WINDOW * 0.85)
        self.assertNotIn("team", [e for e in self.hub.orders() if e["key"] == "o1"][-1])

    def test_a_tick_from_an_older_app_is_the_whole_team_until_someone_is_taken_off(self):
        self.team.view()
        self.assertEqual(self.team.set_offer("offer-1", {"on": True})["given"], {"offer-1": True})
        self.assertEqual(self.team.set_items("7", {"add": ["offer-1"]})["given"], {"offer-1": True})
        view = self.team.set_items("7", {"remove": ["offer-1"]})
        self.assertEqual((view["given"], view["offers"]), ({"offer-1": ["8"]}, ["offer-1"]))
        self.assertEqual(self.team.set_items("8", {"remove": ["offer-1"]})["given"], {})

    def test_items_go_only_to_members_and_only_as_ids(self):
        self.team.view()
        for member, body in (("1", {"add": ["a"]}), ("99", {"add": ["a"]}), ("7", {"add": "a"}), ("7", {"add": [1]}), ("7", {"remove": ["a b"]})):
            with self.subTest(member=member, body=body), self.assertRaises(ValueError):
                self.team.set_items(member, body)
        self.assertEqual(self.team.view()["given"], {})

    def test_a_member_who_left_is_no_longer_shown_and_nobody_else_rings(self):
        self.team.view()
        self.team.set_items("8", {"add": ["offer-1"]})
        self.hub.members.pop()
        self.clock.now += 61
        self.assertEqual(self.team.view()["given"], {"offer-1": []})
        self.api.paid = [self.order()]
        self.tick()
        self.assertEqual(self.hub.orders()[0]["team"]["members"], ["8"])

    def test_items_survive_a_restart(self):
        self.team.view()
        self.team.set_items("7", {"add": ["offer-1"]})
        self.start()
        self.assertEqual(self.team.view()["given"], {"offer-1": ["7"]})

    def test_a_buyers_own_words_stay_with_the_owner(self):
        self.team.set_offer("offer-1", {"on": True})
        self.api.paid = [self.order(request_id="r1")]
        self.tick()
        self.assertNotIn("team", self.hub.orders()[0])

    def test_a_long_title_is_cut_and_only_orders_carry_the_team(self):
        self.team.set_offer("offer-1", {"on": True})
        self.api.paid = [self.order(title="x" * 300)]
        self.api.disputed = [self.order("o9")]
        self.tick()
        self.assertEqual(len(self.hub.orders()[0]["team"]["item"]), 200)
        self.assertEqual([e["key"] for e in self.hub.events if "team" in e], ["o1"])

    def test_a_disk_that_fails_does_not_stop_the_ring(self):
        self.team.set_offer("offer-1", {"on": True})
        self.api.paid = [self.order()]
        with mock.patch("sellerdesk.team.os.replace", side_effect=OSError("disk full")):
            self.tick()
        self.assertEqual(self.hub.orders()[0]["team"]["quantity"], 3)


class Claims(TeamCase):
    def test_the_first_member_gets_every_unit_and_the_alarm_stops(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])
        stored = self.ledger.snapshot()["orders"]["o1"]
        self.assertEqual((stored["title"], stored["total"], stored["category"], stored["offer"]),
                         ("1M Coins", 6.3, "Currency", "offer-1"))
        self.assertIsNotNone(self.engine.state["alarms"]["o1"]["acked_stage"])

    def test_an_order_that_left_paid_before_the_claim_is_read(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.api.paid = []
        self.tick(90)
        self.assertEqual(self.shares(), [(self.sam, 3)])

    def test_shares_set_by_hand_stay(self):
        self.paid()
        self.by_hand((self.kim, 1))
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.shares(), [(self.kim, 1)])
        self.hub.claim("o1", None, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.shares(), [(self.kim, 1)])

    def test_a_member_without_a_person_leaves_it_to_assign(self):
        self.paid(linked=False)
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.assertIsNone(self.shares())
        self.assertIsNotNone(self.engine.state["alarms"]["o1"]["acked_stage"])

    def test_giving_back_removes_what_the_claim_wrote(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.hub.claim("o1", None, self.clock.now + 5)
        self.tick()
        self.assertIsNone(self.shares())
        self.hub.claim("o1", 7, self.clock.now + 5)     # and the same member can take it again
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])

    def test_giving_back_keeps_shares_changed_by_hand(self):
        for hand in ([(0, 2)], [(0, 3)], [(0, 1), (1, 2)]):    # the second is the same split, saved by hand
            with self.subTest(hand=hand):
                self.paid()
                self.hub.claim("o1", 7, self.clock.now + 5)
                self.tick()
                mine = [((self.sam, self.kim)[p], u) for p, u in hand]
                self.by_hand(*mine)
                self.hub.claim("o1", None, self.clock.now + 5)
                self.tick()
                self.assertEqual(self.shares(), mine)
                self.by_hand()

    def test_giving_back_keeps_a_settled_order(self):
        for fees in (False, True):      # an order is only marked frozen once fees are on
            with self.subTest(fees=fees):
                if fees:
                    self.ledger.set_fees({"fees": []})
                order = f"o-{fees}"
                self.team.set_offer("offer-1", {"on": True})
                self.team.set_person("7", {"person": self.sam})
                self.api.paid = [self.order(order)]
                self.tick()
                self.hub.claim(order, 7, self.clock.now + 5)
                self.tick()
                self.ledger.add_payment({"person": self.sam, "amount": 1, "date": "2026-11-02",
                                         "from": "2026-11-01", "until": "2026-11-01"})
                self.hub.claim(order, None, self.clock.now + 5)
                self.tick()
                self.assertEqual(self.shares(order), [(self.sam, 3)])

    def test_the_taker_goes_by_their_finance_name(self):
        self.team.set_offer("offer-1", {"on": True})
        self.api.paid = [self.order("o1")]
        self.tick()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        hub_name = self.team.taken_by("o1")
        self.assertTrue(hub_name)                       # not linked yet: the alert server's own name
        self.team.set_person("7", {"person": self.kim})
        self.assertEqual(self.team.taken_by("o1"), self.ledger.person_name(self.kim))
        self.assertNotEqual(self.team.taken_by("o1"), hub_name)
        self.hub.claim("o1", None, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.team.taken_by("o1"), "")

    def test_given_back_and_taken_by_another_between_two_checks(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.hub.claim("o1", 8, self.clock.now + 9)
        self.tick()
        self.assertEqual(self.shares(), [(self.kim, 3)])

    def test_an_order_you_accept_yourself_stays_to_assign(self):
        self.team.view()
        self.team.set_person("1", {"person": self.sam})
        self.paid()
        self.hub.claim("o1", 1, self.clock.now + 5)
        self.tick()
        self.assertIsNone(self.shares())
        self.assertEqual(self.team.taken_by("o1"), "")

    def test_reading_a_claim_twice_changes_nothing(self):
        self.paid()
        at = self.clock.now + 5
        self.hub.claim("o1", 7, at)
        self.tick()
        self.by_hand()                  # unassigned by hand after the claim
        revision = self.ledger.revision
        self.team.receive([{"key": "o1", "at": at, "member": {"id": 7}}], at)
        self.team.apply()
        self.assertEqual((self.shares(), self.ledger.revision), (None, revision))

    def test_a_malformed_claim_does_not_hold_up_the_rest(self):
        self.paid()
        self.hub.claims = [{"key": "x", "at": self.clock.now + 1, "member": {}}, {"key": "y", "at": self.clock.now + 2}]
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])


class HandOver(TeamCase):
    """The owner's reminder that a delivered order isn't handed over yet names the member who took it."""

    def deliver(self, claimed=7):
        self.engine.tick()      # the first look: from here on, deliveries count
        self.paid()
        if claimed:
            self.hub.claim("o1", claimed, self.clock.now + 5)
        self.tick()
        self.api.paid, self.api.delivered = [], [self.order(delivered_at=self.clock.now)]
        self.tick()

    def reminders(self):
        return [e for e in self.hub.events if e.get("category") == "handover"]

    def test_names_the_member_at_the_same_time_as_before(self):
        self.deliver()
        self.tick(540)
        self.assertEqual(self.reminders(), [])
        self.tick(60)
        sent = self.reminders()[0]
        self.assertTrue(sent["body"].endswith("\nTaken by Sam P"))
        self.assertEqual((sent["title"], sent["key"], "team" in sent), ("Hand over", "h-o1", False))
        self.assertIn("Taken by Sam", self.phone.sent[-1].body)
        self.assertEqual(self.phone.lists[-1]["orders"][0]["f"], "Taken by Sam P")

    def test_the_widget_names_your_account_only_when_no_member_has_it(self):
        self.engine._source = lambda order: "From Main 3"
        self.deliver()
        self.assertEqual(self.phone.lists[-1]["orders"][0]["f"], "Taken by Sam P")
        self.hub.claim("o1", None, self.clock.now + 5)
        self.tick()
        self.assertEqual(self.phone.lists[-1]["orders"][0]["f"], "From Main 3")

    def test_the_widget_names_your_account_when_you_took_it(self):
        self.engine._source = lambda order: "From Main 3"
        self.team.view()
        self.deliver(claimed=1)
        self.assertEqual(self.phone.lists[-1]["orders"][0]["f"], "From Main 3")

    def test_survives_a_restart(self):
        self.deliver()
        self.start()
        self.tick(600)
        self.assertIn("Taken by Sam", self.reminders()[0]["body"])

    def test_no_name_when_nobody_has_it(self):
        self.deliver()
        self.hub.claim("o1", None, self.clock.now + 5)
        self.tick(600)
        self.assertNotIn("aken by", self.reminders()[0]["body"])
        self.assertNotIn("f", self.phone.lists[-1]["orders"][0])

    def done(self, at=5):
        self.hub.handed.append({"key": "o1", "at": self.clock.now + at, "member": {"id": 7, "name": "Sam"}})

    def test_the_members_done_is_the_owners_done(self):
        self.deliver()
        self.tick(300)
        self.done()
        self.tick(30)
        self.assertEqual(self.engine.handover_view()["orders"], [])
        self.assertIn({"key": "h-o1", "resolved": True}, self.hub.events)
        self.tick(900)
        self.assertEqual(self.reminders(), [])

    def test_a_done_from_before_the_order_reads_as_delivered(self):
        self.engine.tick()
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.tick()
        self.done()
        self.tick()
        self.api.paid, self.api.delivered = [], [self.order(delivered_at=self.clock.now)]
        self.tick()
        self.tick(900)
        self.assertEqual((self.reminders(), self.engine.handover_view()["orders"]), ([], []))

    def test_the_buyer_confirming_ends_the_members_question(self):
        self.deliver()
        self.api.delivered = []
        self.tick()
        self.assertIn({"key": "h-o1", "resolved": True}, self.hub.events)

    def test_an_order_nobody_claimed_reads_as_before(self):
        self.deliver(claimed=None)
        self.tick(600)
        self.assertEqual(self.reminders()[0]["body"], self.api.delivered[0].summary)


class Restarts(TeamCase):
    def test_a_claim_made_while_sellerdesk_was_off(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 60)
        self.api.paid = []
        self.clock.now += 3600
        self.start()
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])

    def test_an_answer_from_before_the_start_still_does_not_count(self):
        self.paid()
        self.hub.answers = [{"key": "o1", "at": self.clock.now + 60}]
        self.clock.now += 100
        self.start()
        self.assertEqual(self.webhook.poll_acks(), set())

    def test_a_claim_read_but_not_yet_in_the_ledger(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        with mock.patch.object(Ledger, "_write", side_effect=OSError("disk full")):
            self.tick()
        self.assertIsNone(self.shares())
        self.start()
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])

    def test_a_claim_that_could_not_be_saved_is_read_again(self):
        self.paid()
        self.hub.claim("o1", 7, self.clock.now + 5)
        with mock.patch("sellerdesk.team.os.replace", side_effect=OSError("disk full")):
            self.tick()
        self.assertIsNone(self.shares())
        self.tick()
        self.assertEqual(self.shares(), [(self.sam, 3)])

    def test_since_moves_to_the_newest_of_both_lists(self):
        self.paid()
        newest = self.clock.now + 9
        self.hub.claim("o1", 7, self.clock.now + 5)
        self.hub.answers = [{"key": "o1", "at": newest}]
        self.tick()
        self.tick()
        self.assertEqual((self.hub.sinces[-1], self.team.since), (newest, newest))

    def test_a_damaged_file_is_set_aside(self):
        with open(self.team.path, "w") as file:
            file.write("{")
        self.start()
        self.assertEqual(self.team.view()["offers"], [])
        self.assertTrue(any(".bad-" in name for name in os.listdir(self.dir.name)))


class Learning(TeamCase):
    """A member gets the offers they have delivered, by themselves."""

    def setUp(self):
        super().setUp()
        self.team.set_person("7", {"person": self.sam})
        self.team.set_person("8", {"person": self.kim})

    def given(self, offer="offer-1"):
        return self.team.view()["given"].get(offer)

    def test_what_they_delivered_before(self):
        self.by_hand((self.sam, 2), (self.kim, 1))
        self.tick()
        self.assertIsNone(self.given())
        self.tick(600)
        self.assertEqual(self.given(), ["7", "8"])
        self.assertIsNone(self.given("offer-2"))
        self.api.paid = [self.order("o2")]
        self.tick()
        self.assertEqual(self.hub.orders()[-1]["team"]["members"], ["7", "8"])

    def test_a_wrong_click_undone_in_time(self):
        self.by_hand((self.sam, 3))
        self.tick()
        self.by_hand((self.kim, 3))
        self.tick(600)
        self.tick(600)
        self.assertEqual(self.given(), ["8"])

    def test_taken_away_stays_away(self):
        self.by_hand((self.sam, 3))
        self.tick()
        self.tick(600)
        self.team.set_items("7", {"remove": ["offer-1"]})
        self.start()
        self.tick()
        self.tick(600)
        self.assertIsNone(self.given())

    def test_taken_away_before_it_was_learned(self):
        self.team.set_items("7", {"add": ["offer-1"]})
        self.team.set_items("7", {"remove": ["offer-1"]})
        self.by_hand((self.sam, 3))
        self.tick()
        self.tick(600)
        self.assertIsNone(self.given())

    def test_an_offer_for_everyone_stays_so(self):
        self.team.set_offer("offer-1", {"on": True})
        self.by_hand((self.sam, 3))
        self.tick()
        self.tick(600)
        self.assertIs(self.given(), True)

    def test_an_offer_that_is_not_yours_any_more(self):
        self.own = [mock.Mock(id="offer-2")]
        self.by_hand((self.sam, 3))
        self.tick()
        self.tick(600)
        self.assertIsNone(self.given())


class Names(TeamCase):
    def test_the_alert_server_gets_the_finance_names(self):
        self.team.set_person("7", {"person": self.sam})
        self.tick()
        self.tick(61)
        self.assertEqual(self.hub.renames, [{"7": "Sam P"}])
        self.assertEqual([m["name"] for m in self.team.view()["members"]], ["Owner", "Sam P", "Kim"])

    def test_one_that_takes_no_names_is_asked_once(self):
        self.hub.takes_names = False
        self.team.set_person("7", {"person": self.sam})
        with mock.patch.object(self.webhook, "rename", wraps=self.webhook.rename) as rename:
            self.team._rename = rename
            self.tick()
            self.tick(61)
        self.assertEqual(rename.call_count, 1)

    def test_a_failed_send_goes_again(self):
        self.team.set_person("7", {"person": self.sam})
        self.team._rename = mock.Mock(side_effect=[OSError("down"), True])
        self.tick()
        self.tick()
        self.assertEqual(self.team._rename.call_count, 1)
        self.tick(61)
        self.assertEqual(self.team._rename.call_count, 2)
        self.assertEqual(self.team._data["members"][1]["name"], "Sam P")


class SettingsView(TeamCase):
    def test_members_and_their_people(self):
        self.team.set_offer("offer-1", {"on": True})
        view = self.team.set_person("7", {"person": self.sam})
        self.assertEqual(view, {"offers": ["offer-1"], "given": {"offer-1": True}, "problem": "", "members": [
            {"id": "1", "name": "Owner", "owner": True, "person": None},
            {"id": "7", "name": "Sam", "person": self.sam}, {"id": "8", "name": "Kim", "person": None}]})
        self.assertIsNone(self.team.set_person("7", {"person": None})["members"][1]["person"])

    def test_refuses_what_it_cannot_use(self):
        for call in (lambda: self.team.set_offer("a", {"on": "yes"}), lambda: self.team.set_person("7", {"person": "ghost"})):
            with self.assertRaises(ValueError):
                call()

    def test_a_silent_alert_server_keeps_the_last_list(self):
        self.team.view()
        self.team._read_members = mock.Mock(side_effect=OSError("down"))
        self.clock.now += 61
        view = self.team.view()
        self.assertEqual(len(view["members"]), 3)
        self.assertIn("didn't answer", view["problem"])


class OlderAlertServer(TeamCase):
    teams = False

    def test_everything_else_works_as_before(self):
        self.assertIsNone(self.team.view())
        self.api.paid = [self.order()]
        self.tick()
        self.hub.answers = [{"key": "o1", "at": self.clock.now + 5}]
        self.tick()
        self.assertIsNotNone(self.engine.state["alarms"]["o1"]["acked_stage"])
        self.assertIsNone(self.shares())
        self.assertNotIn("team", self.hub.orders()[0])


if __name__ == "__main__":
    unittest.main()
