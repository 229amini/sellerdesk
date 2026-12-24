import base64
import json
import os
import tempfile
import unittest
from datetime import datetime, timezone

from sellerdesk.thanks import (CHAT_TOKEN, MAX_SENDS, ORDERS, ThankYou, clean_settings, compose, default_settings,
                               moment)

T0 = 1_800_000_000.0


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f") + "1Z"


def chat_token(exp):
    body = base64.urlsafe_b64encode(json.dumps({"tokenType": "user", "sub": "me", "iss": "app1", "exp": exp}).encode())
    return "e30." + body.decode().rstrip("=") + ".sig"


def order(oid, delivered=None, received=None, conv="c-", buyer=None):
    logs = [{"state": "Paid", "createdDate": iso((delivered or received) - 60)}]
    if delivered:
        logs.append({"state": "Delivered", "createdDate": iso(delivered)})
    if received:
        logs.append({"state": "Received", "createdDate": iso(received)})
    row = {"id": oid, "talkJsConversationId": conv + oid if conv else None, "stateLogs": logs,
           "state": {"state": logs[-1]["state"], "createdDate": logs[-1]["createdDate"]},
           "createdDate": logs[0]["createdDate"]}
    if buyer:
        row["buyerUsername"] = buyer
    return row


def past(oid, at, buyer):
    """A Completed order placed at `at`."""
    return {"id": oid, "buyerUsername": buyer, "createdDate": iso(at), "talkJsConversationId": "c-" + oid}


class FakeApi:
    def __init__(self):
        self.orders = {"Received": [], "Delivered": [], "Completed": []}
        self.token_reads = 0
        self.reads = []         # (state, cursor)
        self.broken = set()

    def signed_read(self, path, query=None):
        if path == CHAT_TOKEN:
            self.token_reads += 1
            return {"token": chat_token(T0 + 7200)}
        assert path == ORDERS
        state, cursor = query["orderState"], query.get("cursorValue")
        self.reads.append((state, cursor))
        if state in self.broken:
            raise RuntimeError("Eldorado: 500")
        rows = self.orders[state]
        if state != "Completed":
            return {"results": rows}
        start = int(cursor or 0)              # two rows a page, so paging shows
        page = rows[start:start + 2]
        return {"results": page, "nextPageCursor": str(start + 2) if start + 2 < len(rows) else None}


class FakeTalk:
    def __init__(self):
        self.last = {}          # conversation id -> lastAt (seconds)
        self.strangers = set()
        self.sent = []
        self.fail = False

    def __call__(self, url, body):
        conv = body["conversationId"]
        if url.endswith("/chat"):
            last = self.last.get(conv)
            return {"participant": conv not in self.strangers, "lastAt": None if last is None else last * 1000}
        if self.fail:
            raise RuntimeError("chat helper: 502 boom")
        self.sent.append((conv, body["text"]))
        return {"sent": True}


class Clock:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t


class ThanksTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "thanks.json")
        self.api, self.talk, self.clock = FakeApi(), FakeTalk(), Clock(T0)
        self.desk = self.make()

    def tearDown(self):
        self.dir.cleanup()

    def make(self):
        return ThankYou(self.api, self.path, "http://talk:8790", clock=self.clock, post=self.talk)

    def switch_on(self):
        self.desk.save_settings({"enabled": True})

    def test_off_by_default_sends_nothing(self):
        self.api.orders["Received"] = [order("a", delivered=T0 - 100, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 0)
        self.assertEqual(self.talk.sent, [])

    def test_received_after_switch_on_gets_one_thank_you(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertEqual(self.talk.sent, [("c-a", "Hey! " + default_settings()["received"])])
        self.assertEqual(self.desk.run_pass(), 0)                     # once only
        self.assertEqual(self.make().run_pass(), 0)                   # still once after a restart

    def test_orders_from_before_the_switch_get_nothing(self):
        self.api.orders["Received"] = [order("old", delivered=T0 - 200, received=T0 - 100)]
        self.api.orders["Delivered"] = [order("old2", delivered=T0 - 100)]
        self.switch_on()
        self.clock.t = T0 + 3 * 3600
        self.assertEqual(self.desk.run_pass(), 0)

    def test_recent_chat_drops_the_greeting(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.talk.last["c-a"] = T0 - 2 * 3600
        self.desk.run_pass()
        self.assertEqual(self.talk.sent[0][1], default_settings()["received"])

    def test_old_finished_chat_gets_no_greeting_either(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.talk.last["c-a"] = T0 - 2 * 86400
        self.desk.run_pass()
        self.assertEqual(self.talk.sent[0][1], default_settings()["received"])

    def test_backlog_after_an_outage_is_dropped(self):
        self.switch_on()
        self.api.orders["Received"] = [order("r", delivered=T0 + 5, received=T0 + 10)]
        self.api.orders["Delivered"] = [order("d", delivered=T0 + 10)]
        self.clock.t = T0 + 10 + 3 * 3600       # 3 h later: the Received is 3 h old, the nudge 2 h overdue
        self.assertEqual(self.desk.run_pass(), 0)
        self.assertEqual(self.talk.sent, [])

    def test_confirm_waits_an_hour_after_delivery(self):
        self.switch_on()
        self.api.orders["Delivered"] = [order("d", delivered=T0 + 10)]
        self.clock.t = T0 + 10 + 59 * 60
        self.assertEqual(self.desk.run_pass(), 0)
        self.clock.t = T0 + 10 + 60 * 60
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertEqual(self.talk.sent, [("c-d", "Hey! " + default_settings()["confirm"])])

    def test_confirm_waits_while_the_chat_is_live(self):
        self.switch_on()
        self.api.orders["Delivered"] = [order("d", delivered=T0 + 10)]
        self.clock.t = T0 + 10 + 3700
        self.talk.last["c-d"] = self.clock.t - 5 * 60
        self.assertEqual(self.desk.run_pass(), 0)
        self.clock.t += 15 * 60
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertEqual(self.talk.sent[0][1], default_settings()["confirm"])   # chat was recent: no greeting

    def test_confirm_then_received_both_go(self):
        self.switch_on()
        self.api.orders["Delivered"] = [order("d", delivered=T0 + 10)]
        self.clock.t = T0 + 3700
        self.desk.run_pass()
        self.api.orders["Delivered"] = []
        self.api.orders["Received"] = [order("d", delivered=T0 + 10, received=T0 + 4000)]
        self.clock.t = T0 + 4100
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertEqual([k for k, _ in self.talk.sent], ["c-d", "c-d"])

    def test_a_failed_send_is_tried_three_times_then_dropped(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.talk.fail = True
        for _ in range(3):
            with self.assertRaises(RuntimeError):
                self.desk.run_pass()
        self.talk.fail = False
        self.assertEqual(self.desk.run_pass(), 0)
        self.assertEqual(self.talk.sent, [])

    def test_a_failed_send_goes_on_a_later_pass(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.talk.fail = True
        with self.assertRaises(RuntimeError):
            self.desk.run_pass()
        self.talk.fail = False
        self.assertEqual(self.desk.run_pass(), 1)

    def test_not_a_participant_is_skipped_for_good(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.talk.strangers.add("c-a")
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 0)
        self.talk.strangers.clear()
        self.clock.t = T0 + 300
        self.assertEqual(self.desk.run_pass(), 0)

    def test_at_most_a_few_per_pass(self):
        self.switch_on()
        self.api.orders["Received"] = [order(f"o{i}", delivered=T0 + 5, received=T0 + 10 + i) for i in range(8)]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), MAX_SENDS)
        self.assertEqual(self.desk.run_pass(), 8 - MAX_SENDS)

    def test_stale_received_is_left_alone(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 10 + 31 * 60
        self.assertEqual(self.desk.run_pass(), 0)

    def test_chat_token_is_reused_until_near_expiry(self):
        self.switch_on()
        self.api.orders["Received"] = [order(f"o{i}", delivered=T0 + 5, received=T0 + 10 + i) for i in range(3)]
        self.clock.t = T0 + 60
        self.desk.run_pass()
        self.assertEqual(self.api.token_reads, 1)

    def test_switching_off_and_on_starts_a_fresh_window(self):
        self.switch_on()
        self.desk.save_settings({"enabled": False})
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.switch_on()
        self.assertEqual(self.desk.run_pass(), 0)

    def test_view_counts_today(self):
        self.switch_on()
        self.api.orders["Received"] = [order("a", delivered=T0 + 5, received=T0 + 10)]
        self.clock.t = T0 + 60
        self.desk.run_pass()
        view = self.desk.view()
        self.assertEqual((view["available"], view["sentToday"], view["settings"]["enabled"]), (True, 1, True))

    def test_same_buyer_gets_one_thank_you_for_a_burst_of_orders(self):
        self.switch_on()
        self.api.orders["Received"] = [order(f"o{i}", delivered=T0 + 5, received=T0 + 10 + i * 600, buyer="Bob")
                                       for i in range(3)] + [order("x", delivered=T0 + 5, received=T0 + 20, buyer="ann")]
        self.clock.t = T0 + 1500
        self.assertEqual(self.desk.run_pass(), 2)
        self.assertEqual([c for c, _ in self.talk.sent], ["c-o0", "c-x"])
        self.clock.t = T0 + 1800
        self.assertEqual(self.desk.run_pass(), 0)                     # skipped ones stay skipped

    def test_same_buyer_is_thanked_again_after_the_window(self):
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob")]
        self.clock.t = T0 + 60
        self.desk.run_pass()
        self.api.orders["Received"].append(order("o2", delivered=T0 + 3000, received=T0 + 3700, buyer="BOB"))
        self.clock.t = T0 + 3720
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertEqual(self.make().data["lastTo"]["bob"]["received"], T0 + 3720)

    def test_repeat_window_counts_per_kind(self):
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 3600, buyer="bob")]
        self.api.orders["Delivered"] = [order("o2", delivered=T0 + 20, buyer="bob")]
        self.clock.t = T0 + 3700
        self.assertEqual(self.desk.run_pass(), 2)                     # a thank-you and a nudge are not repeats

    def test_repeat_window_off(self):
        self.desk.save_settings({"enabled": True, "repeatMinutes": 0})
        self.api.orders["Received"] = [order(f"o{i}", delivered=T0 + 5, received=T0 + 10 + i, buyer="bob")
                                       for i in range(2)]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 2)

    def test_a_failed_send_does_not_block_the_buyers_other_order(self):
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob")]
        self.clock.t = T0 + 60
        self.talk.fail = True
        with self.assertRaises(RuntimeError):
            self.desk.run_pass()
        self.talk.fail = False
        self.api.orders["Received"] = [order("o2", delivered=T0 + 5, received=T0 + 20, buyer="bob")]
        self.assertEqual(self.desk.run_pass(), 1)

    def test_returning_buyer_gets_the_back_text(self):
        self.api.orders["Completed"] = [past(f"p{i}", T0 - 5 * 86400 + i, f"other{i}") for i in range(4)] + \
                                       [past("p9", T0 - 3 * 86400, "Bob")]
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob"),
                                       order("o2", delivered=T0 + 5, received=T0 + 11, buyer="new")]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 2)
        s = default_settings()
        self.assertEqual(self.talk.sent, [("c-o1", "Oh hi again! " + s["receivedBack"]), ("c-o2", "Hey! " + s["received"])])
        self.assertEqual(len([r for r in self.api.reads if r[0] == "Completed"]), 3)   # every page, the first time

    def test_any_earlier_order_makes_a_returning_buyer(self):
        self.desk.save_settings({"enabled": True, "repeatMinutes": 0})
        self.api.orders["Delivered"] = [order("o1", delivered=T0 + 5, buyer="new"),
                                        order("o2", delivered=T0 + 1800, buyer="new")]
        self.clock.t = T0 + 1800 + 3600
        self.desk.run_pass()
        s = default_settings()
        self.assertEqual([t for _, t in self.talk.sent], ["Hey! " + s["confirm"], "Oh hi again! " + s["confirmBack"]])

    def test_returning_buyer_from_an_earlier_pass(self):
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob")]
        self.clock.t = T0 + 60
        self.desk.run_pass()
        later = T0 + 2 * 86400
        self.api.orders["Received"] = [order("o2", delivered=later, received=later + 10, buyer="bob")]
        self.clock.t = later + 60
        self.make().run_pass()
        self.assertEqual(self.talk.sent[-1][1], "Oh hi again! " + default_settings()["receivedBack"])

    def test_empty_back_text_uses_the_usual_one(self):
        self.api.orders["Completed"] = [past("p", T0 - 3 * 86400, "bob")]
        self.desk.save_settings({"enabled": True, "receivedBack": "", "greetingBack": ""})
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob")]
        self.clock.t = T0 + 60
        self.desk.run_pass()
        self.assertEqual(self.talk.sent[0][1], "Hey! " + default_settings()["received"])

    def test_history_is_read_in_full_once_then_a_page_an_hour(self):
        self.api.orders["Completed"] = [past(f"p{i}", T0 - 86400 * 3, f"b{i}") for i in range(5)]
        self.switch_on()
        self.desk.run_pass()
        self.clock.t = T0 + 600
        self.desk.run_pass()
        self.clock.t = T0 + 3700
        self.make().run_pass()
        reads = [c for s, c in self.api.reads if s == "Completed"]
        self.assertEqual(reads, [None, "2", "4", None])

    def test_history_failure_still_sends(self):
        self.api.broken.add("Completed")
        self.switch_on()
        self.api.orders["Received"] = [order("o1", delivered=T0 + 5, received=T0 + 10, buyer="bob")]
        self.clock.t = T0 + 60
        self.assertEqual(self.desk.run_pass(), 1)
        self.assertIsNone(self.desk.data["history"])                  # tried again next pass

    def test_damaged_file_starts_off(self):
        with open(self.path, "w") as file:
            file.write("{nope")
        self.assertFalse(self.make().data["settings"]["enabled"])


class HelpersTest(unittest.TestCase):
    def test_clean_settings_checks(self):
        base = default_settings()
        self.assertEqual(clean_settings({"greeting": " Yo! "}, base)["greeting"], "Yo!")
        for bad in ({"enabled": "yes"}, {"received": ""}, {"confirm": "x" * 1001}, {"confirmMinutes": 5},
                    {"confirmMinutes": True}, {"repeatMinutes": -1}, {"repeatMinutes": 2000},
                    {"receivedBack": "x" * 1001}, []):
            with self.assertRaises(ValueError):
                clean_settings(bad, base)

    def test_compose_without_greeting(self):
        s = {**default_settings(), "greeting": ""}
        self.assertEqual(compose(s, "received", None, T0), s["received"])

    def test_moment_reads_the_state_log(self):
        o = order("a", delivered=T0, received=T0 + 30)
        self.assertAlmostEqual(moment(o, "Delivered"), T0, places=3)
        self.assertAlmostEqual(moment(o, "Received"), T0 + 30, places=3)
        self.assertIsNone(moment(o, "Completed"))


if __name__ == "__main__":
    unittest.main()
