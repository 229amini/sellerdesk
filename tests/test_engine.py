import json
import unittest

from sellerdesk.channels import Alert, Channel
from sellerdesk.config import Settings
from sellerdesk.deadline import Stage, parse_time, repeat_interval, stage_for
from sellerdesk.eldorado import Notice, Order, format_details, format_request
from dataclasses import replace

from sellerdesk.engine import DEFAULT_OFF, DONE_PREFIX, HANDOVER_PREFIX, Engine, alert_kind, clean_prefs


class FakeClock:
    def __init__(self):
        self.now = 1_000_000.0

    def __call__(self):
        return self.now


class FakeApi:
    def __init__(self):
        self.paid, self.disputed, self.notices, self.delivered = [], [], [], []
        self.offline_calls = 0
        self.requests, self.request_lookups = {}, []
        self.details, self.detail_reads = {}, []

    def request_details(self, request_id):
        self.detail_reads.append(request_id)
        return self.details.get(request_id, "")

    def find_requests(self, request_ids):
        self.request_lookups.append(list(request_ids))
        return {i: self.requests[i] for i in request_ids if i in self.requests}

    def orders(self, state):
        return {"Paid": self.paid, "Disputed": self.disputed, "Delivered": self.delivered}[state]

    def unread_notices(self):
        return self.notices

    def sales_since(self, seconds_ago):
        return []

    def switch_offline(self):
        self.offline_calls += 1

    def switch_online(self):
        pass


class Recorder(Channel):
    name = "recorder"

    def __init__(self):
        self.sent = []
        self.acks = set()
        self.lists = []

    def send(self, alert: Alert):
        self.sent.append(alert)

    def handover_list(self, payload):
        self.lists.append(json.loads(payload))

    def poll_acks(self):
        acks, self.acks = self.acks, set()
        return acks

    @property
    def titles(self):
        return [alert.title.split(":")[0] for alert in self.sent]


class ChatRoom(Recorder):
    name = "room"
    wants_repeats = False


class Broken(Channel):
    name = "broken"

    def send(self, alert):
        raise OSError("network down")


def order(clock, window=1200, used=0.0, order_id="o1"):
    return Order(order_id, "Gold", 1, 9.5, "USD", "bob", f"https://x/order/{order_id}",
                 clock.now - window * used, window)


class Harness(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self.api = FakeApi()
        self.channel = Recorder()
        self.engine = self.build()

    def build(self, *channels, **settings):
        return Engine(self.api, list(channels) or [self.channel], Settings(**settings), clock=self.clock)

    def advance(self, seconds):
        self.clock.now += seconds
        self.engine.tick()


class Deadlines(unittest.TestCase):
    def test_parses_seven_fraction_digits(self):
        self.assertEqual(parse_time("2026-11-02T01:32:33.0344630Z"), parse_time("2026-11-02T01:32:33.034463Z"))
        self.assertIsNone(parse_time(None))

    def test_stages_follow_the_share_of_the_window_left(self):
        self.assertEqual(stage_for(900, 1000), Stage.CALM)
        self.assertEqual(stage_for(500, 1000), Stage.HURRY)
        self.assertEqual(stage_for(200, 1000), Stage.CRITICAL)
        self.assertEqual(stage_for(-1, 1000), Stage.LATE)
        self.assertEqual(stage_for(None, None), Stage.CALM)

    def test_repeats_speed_up(self):
        calm, hurry, critical = (repeat_interval(s, 60) for s in (Stage.CALM, Stage.HURRY, Stage.CRITICAL))
        self.assertGreater(calm, hurry)
        self.assertGreater(hurry, critical)


class Alarms(Harness):
    def test_new_order_alarms_at_top_level(self):
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.assertEqual(self.channel.titles, ["New order"])
        self.assertEqual(self.channel.sent[0].level, 5)
        self.assertIn("left", self.channel.sent[0].title)

    def test_repeats_until_order_leaves_paid(self):
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.advance(60)
        self.assertEqual(len(self.channel.sent), 2)
        self.api.paid = []
        self.advance(60)
        self.advance(60)
        self.assertEqual(len(self.channel.sent), 2)
        self.assertEqual(self.engine.state["alarms"], {})

    def test_ack_silences_then_alarm_returns_when_critical(self):
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.channel.acks = {"o1"}
        self.advance(60)
        self.advance(60)
        self.assertEqual(len(self.channel.sent), 1)
        self.advance(1200 * 0.8 - 120)  # 20% of the window left: critical
        self.assertEqual(self.channel.titles[-1], "Deadline close")

    def test_an_answer_on_one_channel_reaches_the_others_once(self):
        phone, desk = Recorder(), Recorder()
        relayed = {phone: [], desk: []}
        for channel in (phone, desk):
            channel.acked = relayed[channel].append
        self.engine = self.build(phone, desk)
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        phone.acks = {"o1"}
        self.advance(60)
        desk.acks = {"o1"}      # the relay coming back: already answered, nothing more
        self.advance(60)
        self.assertEqual(relayed, {phone: [], desk: ["o1"]})

    def test_stage_change_fires_at_once_and_says_so(self):
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.advance(600)
        self.assertEqual(self.channel.titles[-1], "Deliver soon")
        self.assertFalse(self.channel.sent[-1].repeat)

    def test_budget_stops_repeats_on_long_orders(self):
        self.api.paid = [order(self.clock, window=7 * 86400)]
        self.engine.tick()
        for _ in range(40):
            self.advance(60)
        count = len(self.channel.sent)
        self.assertLess(count, 33)
        self.advance(60)
        self.assertEqual(len(self.channel.sent), count)

    def test_late_order_says_so(self):
        self.api.paid = [order(self.clock, used=0.9)]
        self.engine.tick()
        self.advance(200)
        self.assertEqual(self.channel.titles[-1], "Order is late")
        self.assertIn("over", self.channel.sent[-1].title)


class Delivery(Harness):
    def test_chat_rooms_skip_repeats(self):
        room = ChatRoom()
        self.engine = self.build(self.channel, room)
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.advance(60)
        self.assertEqual(len(self.channel.sent), 2)
        self.assertEqual(len(room.sent), 1)

    def test_broken_channel_does_not_silence_others(self):
        self.engine = self.build(Broken(), self.channel)
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.assertEqual(len(self.channel.sent), 1)
        health = {c["name"]: c for c in self.engine.snapshot["channels"]}
        self.assertFalse(health["broken"]["ok"])

    def test_dispute_alerts_once(self):
        self.api.disputed = [order(self.clock, order_id="d1")]
        self.engine.tick()
        self.advance(60)
        self.assertEqual(self.channel.titles, ["Order disputed"])

    def test_notices_skip_backlog_and_covered_events(self):
        self.engine.state["alert_prefs"] = {"paused": False, "off": []}    # announcements start off
        self.api.notices = [Notice("n1", "Custom", "Old", "", None)]
        self.engine.tick()
        self.assertEqual(self.channel.sent, [])
        self.api.notices += [Notice("n2", "Custom", "Fresh", "hello", None),
                             Notice("n3", "OrderCreated", "OrderCreated", "", None)]
        self.advance(30)
        self.assertEqual(self.channel.titles, ["Fresh"])

    def test_full_notice_memory_keeps_a_new_low_id(self):
        # Ids are UUIDs, so a new one can sort below everything remembered; it must still alert only once.
        self.engine.state["alert_prefs"] = {"paused": False, "off": []}
        self.engine.state["notices"] = [f"m{i:04d}" for i in range(2000)]
        self.engine.state["started"] = True
        self.api.notices = [Notice("a0", "OrderReceivedByBuyerAfterDispute", "Received", "x", None)]
        self.engine.tick()
        self.advance(120)
        self.assertEqual(self.channel.titles, ["Received"])


class DeadMan(Harness):
    def setUp(self):
        super().setUp()
        self.engine = self.build(deadman_enabled=True, deadman_minutes=10)
        self.api.paid = [order(self.clock, window=86400)]

    def test_off_by_default(self):
        self.engine = self.build()
        self.engine.tick()
        self.advance(3600)
        self.assertEqual(self.api.offline_calls, 0)

    def test_trips_once_after_unanswered_alarm(self):
        self.engine.tick()
        self.advance(599)
        self.assertEqual(self.api.offline_calls, 0)
        self.advance(2)
        self.advance(60)
        self.assertEqual(self.api.offline_calls, 1)
        self.assertTrue(self.engine.snapshot["deadman"]["tripped"])

    def test_ack_disarms_it(self):
        self.engine.tick()
        self.channel.acks = {"o1"}
        self.advance(30)
        self.advance(900)
        self.assertEqual(self.api.offline_calls, 0)


class Snapshot(Harness):
    def test_orders_sort_by_deadline(self):
        self.api.paid = [order(self.clock, window=7200, order_id="later"),
                         order(self.clock, window=600, order_id="sooner")]
        self.engine.tick()
        self.assertEqual([o["id"] for o in self.engine.snapshot["orders"]], ["sooner", "later"])


if __name__ == "__main__":
    unittest.main()


class Switches(Harness):
    """The person turns all SellerDesk alerts off, or some kinds of them."""

    def notice(self, event, title, notice_id):
        self.api.notices.append(Notice(notice_id, event, title, "", None))

    def test_alerts_fall_into_kinds(self):
        cases = [(Alert("order", 5, "New order: 19m left", "", headline="New order"), "order"),
                 (Alert("order", 5, "Deadline close: 3m left", "", headline="Deadline close"), "deadline"),
                 (Alert("dispute", 4, "Order disputed", ""), "dispute"),
                 (Alert("notice", 3, "x", "", event="OrderReceivedByAdminAfterDispute"), "dispute"),
                 (Alert("notice", 3, "x", "", event="BoostingRequestCreated"), "boosting"),
                 (Alert("notice", 3, "New game added", "", event="Custom"), "news"),
                 (Alert("notice", 3, "x", "", event="BuyerContactedSeller"), "other"),
                 (Alert("system", 5, "SellerDesk can't reach Eldorado", ""), "connection"),
                 (Alert("system", 5, "SellerDesk took you offline", ""), None)]
        for alert, kind in cases:
            self.assertEqual(alert_kind(alert), kind, alert.title)

    def test_noisy_kinds_start_off_and_can_be_switched_on(self):
        self.assertEqual(self.engine.alert_prefs()["off"], list(DEFAULT_OFF))
        self.engine.tick()
        self.notice("BoostingRequestCreated", "BoostingRequestCreated", "b1")
        self.advance(30)
        self.assertEqual(self.channel.sent, [])
        self.assertTrue(self.engine.recent[0]["muted"])
        self.engine.set_alert_prefs({"paused": False, "off": []})
        self.notice("BoostingRequestCreated", "BoostingRequestCreated", "b2")
        self.advance(30)
        self.assertEqual(self.channel.titles, ["BoostingRequestCreated"])

    def test_paused_sends_nothing_but_a_forwarder_still_gets_everything(self):
        class Forward(Recorder):
            name = "webhook"
        forward = Forward()
        self.engine = self.build(self.channel, forward)
        self.engine.set_alert_prefs({"paused": True, "off": []})
        self.api.paid = [order(self.clock)]
        self.engine.tick()
        self.assertEqual(self.channel.sent, [])
        self.assertEqual(len(forward.sent), 1)

    def test_prefs_are_checked(self):
        for bad in ([], {"paused": "yes"}, {"off": ["nope"]}, {"off": "order"}):
            with self.assertRaises(ValueError):
                clean_prefs(bad)
        self.assertEqual(clean_prefs({"off": ["news", "news"]}), {"paused": False, "off": ["news"]})


class DeadManSwitchedOff(Harness):
    def test_silence_with_order_alarms_off_never_takes_you_offline(self):
        self.engine = self.build(deadman_enabled=True, deadman_minutes=10)
        self.engine.set_alert_prefs({"off": ["order", "deadline"]})
        self.api.paid = [order(self.clock, window=86400)]
        self.engine.tick()
        self.advance(3600)
        self.assertEqual(self.api.offline_calls, 0)


def request_notice(notice_id, request_id, fields, category="Custom Request"):
    return Notice.from_api({"customNotification": None, "notification": {
        "id": notice_id, "event": "BoostingRequestCreated",
        "details": {"detailsId": request_id, "gameCategoryTitle": category, "buyerUsername": "amy"},
        "customNotificationData": {"requestFields": fields}}})


def request_order(clock, request_id, order_id="r1"):
    return Order(order_id, "Custom Request", 1, 2.1, "USD", "amy", f"https://x/order/{order_id}",
                 clock.now, 1200, kind="Custom Request", request_id=request_id)


class RequestOrders(Harness):
    def test_format_puts_the_buyer_words_first(self):
        self.assertEqual(format_request(["PC", "100  herbals\n"]), "100 herbals | PC")
        self.assertEqual(format_request(["1", "75", "PC"]), "1 → 75 | PC")
        self.assertEqual(format_request(["EU", "5 wins"]), "EU | 5 wins")
        self.assertEqual(format_request([]), "")

    def test_notice_carries_the_request(self):
        notice = request_notice("n1", "q1", ["PC", "50 Survivor"])
        self.assertEqual((notice.request_id, notice.request), ("q1", "50 Survivor | PC"))
        self.assertEqual(notice.text, "Custom Request: 50 Survivor | PC, amy")

    def test_order_named_from_an_earlier_notice(self):
        self.api.notices = [request_notice("n1", "q1", ["PC", "100 herbals"])]
        self.engine.tick()
        self.api.paid = [request_order(self.clock, "q1")]
        self.advance(5)
        self.assertEqual(self.api.request_lookups, [])
        self.assertIn("Custom Request | 100 herbals | PC", self.channel.sent[-1].body)

    def test_order_looks_up_a_missed_request_once(self):
        self.api.requests = {"q2": "4 Snap hook | PlayStation"}
        self.api.paid = [request_order(self.clock, "q2"), request_order(self.clock, "q3", "r2")]
        self.engine.tick()
        self.advance(60)
        self.assertEqual(self.api.request_lookups, [["q2", "q3"]])   # q3 not found: not asked again
        texts = [a.body for a in self.channel.sent]
        self.assertTrue(any("Custom Request | 4 Snap hook | PlayStation" in t for t in texts))
        self.assertTrue(any(t.startswith("Custom Request, ") for t in texts))

    def test_format_details_skips_completion_method(self):
        values = [{"label": "Current level", "value": "1"}, {"label": "Desired level", "value": "75"},
                  {"label": "Platform", "value": "PC"}, {"label": "Completion Method", "value": "Solo"},
                  {"label": "Provide any additional information", "value": "10 turbine"}]
        self.assertEqual(format_details(values), "1 → 75 | 10 turbine | PC")

    def test_details_page_beats_the_notice(self):
        # The notice has only the fields Eldorado puts in notifications; the details page has the extra note.
        self.api.notices = [request_notice("n1", "q5", ["1", "75", "PC"], "Power Leveling")]
        self.api.details = {"q5": "1 → 75 | 10 turbine | PC"}
        self.engine.tick()
        self.api.paid = [request_order(self.clock, "q5")]
        self.advance(5)
        self.advance(60)
        self.assertEqual(self.api.detail_reads, ["q5"])   # read once, then kept
        self.assertIn("Custom Request | 1 → 75 | 10 turbine | PC", self.channel.sent[-1].body)

    def test_failed_details_fall_back_to_the_notice(self):
        self.api.notices = [request_notice("n1", "q6", ["PC", "100 herbals"])]
        self.api.request_details = lambda request_id: (_ for _ in ()).throw(OSError("down"))
        self.engine.tick()
        self.api.paid = [request_order(self.clock, "q6")]
        self.advance(5)
        self.assertNotIn("q6", self.engine.state["requests_full"])   # asked again next time
        self.assertIn("Custom Request | 100 herbals | PC", self.channel.sent[-1].body)

    def test_failed_lookup_is_retried_later(self):
        self.api.paid = [request_order(self.clock, "q4")]
        self.api.find_requests = lambda ids: (_ for _ in ()).throw(OSError("down"))
        self.engine.tick()
        self.assertNotIn("q4", self.engine.state["requests"])


class Handover(Harness):
    """Delivered on Eldorado, not yet handed over in the game: rings after 10 minutes until Done."""

    def setUp(self):
        super().setUp()
        self.engine.tick()                       # the first look: from here on, deliveries count
        self.clock.now += 3600

    def deliver(self, order_id="o1", ago=0):
        self.api.delivered.append(replace(order(self.clock, order_id=order_id), delivered_at=self.clock.now - ago))

    def handover_titles(self):
        return [a.title for a in self.channel.sent if a.headline == "Hand over"]

    def test_listed_at_once_rings_after_ten_minutes(self):
        self.deliver()
        self.advance(30)
        self.assertEqual([o["id"] for o in self.engine.handover_view()["orders"]], ["o1"])
        self.advance(9 * 60)
        self.assertEqual(self.handover_titles(), [])
        self.advance(60)
        self.assertEqual(len(self.handover_titles()), 1)
        alert = self.channel.sent[-1]
        self.assertEqual((alert.ack_id, alert.level, alert_kind(alert)), (HANDOVER_PREFIX + "o1", 4, "handover"))
        self.assertIn("Delivered 10 min ago", alert.title)
        self.advance(9 * 60)
        self.assertEqual(len(self.handover_titles()), 1)          # a popup, not a ring: no minute-by-minute repeat
        self.advance(60)
        self.assertEqual(len(self.handover_titles()), 2)          # pops up again after another ten minutes
        self.assertTrue(self.channel.sent[-1].repeat)

    def test_done_takes_it_off_and_stops_the_alarm(self):
        self.deliver(ago=11 * 60)
        self.advance(30)
        self.assertEqual(len(self.handover_titles()), 1)
        self.assertTrue(self.engine.handover_done("o1"))
        self.assertEqual(self.engine.handover_view()["orders"], [])   # at once, before the poll thread runs
        self.advance(30)
        self.advance(5 * 60)
        self.assertEqual(len(self.handover_titles()), 1)
        self.assertEqual(self.engine.handover_view()["orders"], [])
        self.assertFalse(self.engine.handover_done("o1"))

    def test_got_it_buys_another_ten_minutes(self):
        self.deliver(ago=10 * 60)
        self.advance(30)
        self.channel.acks.add(HANDOVER_PREFIX + "o1")
        self.advance(30)
        rang = len(self.handover_titles())
        self.advance(9 * 60)
        self.assertEqual(len(self.handover_titles()), rang)
        self.advance(60)
        self.assertEqual(len(self.handover_titles()), rang + 1)
        self.assertEqual([o["id"] for o in self.engine.handover_view()["orders"]], ["o1"])   # still on the list

    def test_received_takes_it_off_the_list(self):
        self.deliver(ago=20 * 60)
        self.advance(30)
        self.api.delivered = []
        self.advance(30)
        self.assertEqual(self.engine.handover_view()["orders"], [])

    def test_orders_delivered_before_the_first_look_never_ring(self):
        api = FakeApi()
        api.delivered = [replace(order(self.clock), delivered_at=self.clock.now - 60)]
        self.api = api
        engine = self.build()
        engine.tick()
        self.clock.now += 3600
        engine.tick()
        self.assertEqual((engine.handover_view()["orders"], [a for a in self.channel.sent if a.headline == "Hand over"]), ([], []))

    def test_unanswered_rests_then_rings_again(self):
        self.deliver(ago=10 * 60)
        for _ in range(31):
            self.advance(60)
        rang = len(self.handover_titles())
        self.assertLessEqual(rang, 31)
        self.advance(5 * 60)
        self.assertEqual(len(self.handover_titles()), rang)
        self.advance(5 * 60)
        self.assertEqual(len(self.handover_titles()), rang + 1)

    def test_off_with_zero_minutes(self):
        engine = self.build(handover_minutes=0)
        engine.tick()
        self.deliver(ago=3600)
        self.clock.now += 60
        engine.tick()
        self.assertEqual(engine.handover_view()["orders"], [])

    def test_new_order_ack_does_not_touch_handover(self):
        self.deliver(ago=10 * 60)
        self.advance(30)
        self.channel.acks.add("o1")
        self.advance(10 * 60)
        self.assertTrue(self.channel.sent[-1].repeat)       # still pops up: the bare id is the new-order alarm


class HandoverWidget(Harness):
    """The Windows widget: the list goes out when it changes, and done-<id> on the ack topic counts as Done."""

    def setUp(self):
        super().setUp()
        self.engine.tick()
        self.clock.now += 3600

    deliver = Handover.deliver
    handover_titles = Handover.handover_titles

    def test_list_goes_out_on_change_with_picture_and_link_base(self):
        self.assertEqual(self.channel.lists[-1]["orders"], [])      # the first look sends the empty list once
        before = len(self.channel.lists)
        self.advance(30)
        self.assertEqual(len(self.channel.lists), before)            # unchanged: nothing sent
        self.api.delivered.append(replace(order(self.clock), quantity=3, picture="a_Small.jpg",
                                          delivered_at=self.clock.now - 60))
        self.advance(30)
        sent = self.channel.lists[-1]
        self.assertEqual((sent["minutes"], sent["base"], sent["more"]), (10, "https://x", 0))
        self.assertEqual(sent["orders"], [{"i": "o1", "t": "Gold", "q": 3, "p": "a_Small.jpg",
                                           "d": int(self.clock.now - 90)}])
        count = len(self.channel.lists)
        self.advance(30)
        self.assertEqual(len(self.channel.lists), count)

    def test_the_buyers_id_goes_along_once_it_is_known(self):
        class Ids:
            known = "", ""

            def of(self, order_id):
                return self.known

        ids = self.engine.buyer_ids = Ids()
        self.deliver(ago=60)
        self.advance(30)
        self.assertNotIn("b", self.channel.lists[-1]["orders"][0])
        ids.known = "", "Bob#4821"
        self.advance(30)
        self.assertEqual(self.channel.lists[-1]["orders"][0]["b"], "Bob#4821")
        ids.known = "", ""
        self.advance(30)
        self.assertEqual(self.channel.lists[-1]["orders"][0]["b"], "Bob#4821")      # a restart forgets nothing

    def test_a_different_id_from_the_chat_goes_beside_the_forms(self):
        class Ids:
            known = "Bob#4821", "bob#4821"

            def of(self, order_id):
                return self.known

        ids = self.engine.buyer_ids = Ids()
        self.deliver(ago=60)
        self.advance(30)
        self.assertNotIn("c", self.channel.lists[-1]["orders"][0])
        ids.known = "Bob#4821", "Bob#4812"
        self.advance(30)
        row = self.channel.lists[-1]["orders"][0]
        self.assertEqual((row["b"], row["c"]), ("Bob#4821", "Bob#4812"))

    def test_a_waiting_list_goes_out_again_every_hour(self):
        self.deliver(ago=60)
        self.advance(30)
        count = len(self.channel.lists)
        self.advance(3000)
        self.assertEqual(len(self.channel.lists), count)
        self.advance(700)
        self.assertEqual(len(self.channel.lists), count + 1)

    def test_done_from_the_widget_clears_it_everywhere(self):
        self.deliver(ago=11 * 60)
        self.advance(30)
        self.assertEqual(len(self.handover_titles()), 1)
        self.channel.acks.add(DONE_PREFIX + "o1")
        self.advance(30)
        self.assertEqual(self.engine.handover_view()["orders"], [])
        self.assertEqual(self.channel.lists[-1]["orders"], [])
        self.advance(20 * 60)
        self.assertEqual(len(self.handover_titles()), 1)             # no more reminders

    def test_done_in_the_dashboard_updates_the_widget(self):
        self.deliver(ago=60)
        self.advance(30)
        self.engine.handover_done("o1")
        self.advance(30)
        self.assertEqual(self.channel.lists[-1]["orders"], [])

    def test_a_long_list_fits_one_message(self):
        for n in range(40):
            self.api.delivered.append(replace(order(self.clock, order_id=f"order-{n:032d}"), title="T" * 80,
                                              picture="p" * 90 + ".jpg", delivered_at=self.clock.now - 60))
        self.advance(30)
        sent = self.channel.lists[-1]
        self.assertLessEqual(len(json.dumps(sent, separators=(",", ":"))), 3500)
        self.assertEqual(len(sent["orders"]) + sent["more"], 40)
        self.assertGreater(sent["more"], 0)

    def test_a_failed_send_goes_again_next_poll(self):
        failing = Recorder()
        calls = []

        def broken(payload):
            calls.append(payload)
            raise OSError("down")
        failing.handover_list = broken
        engine = self.build(failing)
        engine.tick()
        self.clock.now += 30
        engine.tick()
        self.assertEqual(len(calls), 2)


class StateFile(unittest.TestCase):
    def test_a_damaged_state_file_is_set_aside(self):
        import os
        import tempfile
        from sellerdesk.engine import load_state, save_state
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "state.json")
            with open(path, "w", encoding="utf-8") as file:
                file.write('{"half": ')
            self.assertEqual(load_state(path), {})
            self.assertFalse(os.path.exists(path))
            self.assertTrue(any(name.startswith("state.json.bad-") for name in os.listdir(folder)))
            save_state(path, {"a": 1})
            self.assertEqual(load_state(path), {"a": 1})
