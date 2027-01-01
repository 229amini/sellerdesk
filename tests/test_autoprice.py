import json
import os
import tempfile
import time
import unittest
from unittest.mock import patch

from sellerdesk.autoprice import AutoPrice, decide, item_name, pack_size
from sellerdesk.market import MarketError, Offer


def row(seller, price, quantity, title="Snowball", offer_id=None, user="u-" + "x"):
    return {"offer": {"id": offer_id or f"o-{seller}", "userId": f"u-{seller}", "offerTitle": title,
                      "quantity": quantity, "pricePerUnitInUSD": {"amount": price}},
            "user": {"username": seller}}


def snowball(**kw):
    base = dict(id="mine", title="Snowball x1 | ARC Raiders | Fast Delivery", environment_values=["Other"],
                environment_id="27", game_id="319", category="CustomItem", price=0.03, quantity=200,
                min_quantity=2, state="Active", seller_id="u-me")
    base.update(kw)
    return Offer(**base)


class DecideTest(unittest.TestCase):
    def test_item_name(self):
        self.assertEqual(item_name("Snowball x1 | ARC Raiders | Fast Delivery"), "Snowball")
        self.assertEqual(item_name("1x Rubber Duck | Fast"), "Rubber Duck")

    def test_pack_size(self):
        for title, size in (("x30 Snowball", 30), ("30x Snowball", 30), ("30 Snowball", 30), ("Snowball x1 | Fast", 1),
                            ("\u2728 1\u00d7Snowball \u2728", 1), ("1*Snowball FAST", 1), ("x5 Snowball", 5),
                            ("Amplified Anvil Anvil Splitter (comp3 or silencer 3)", 1), ("Looting Mk. 3 (Survivor)", 1),
                            ("Amplified anvil X-rounds (min order4 )", 1)):
            self.assertEqual(pack_size(title, "Snowball" if "Snow" in title else "Amplified Anvil"), size, title)

    def test_small_stock_is_skipped_and_price_goes_up(self):
        rows = [row("tiny", 0.05, 10), row("big", 0.22, 999)]
        result = decide(snowball(), rows, {}, None)
        self.assertEqual(result["reference"]["seller"], "big")
        self.assertEqual(result["target"], 0.21)

    def test_huge_fake_stock_counts(self):
        rows = [row("fake", 0.09, 9999999), row("big", 0.22, 999)]
        self.assertEqual(decide(snowball(), rows, {}, None)["target"], 0.08)

    def test_bar_is_100_unless_the_rule_says_otherwise(self):
        rows = [row("mid", 0.10, 50), row("big", 0.30, 500)]
        self.assertEqual(decide(snowball(quantity=5), rows, {}, None)["target"], 0.29)   # few of your own: still 100
        self.assertEqual(decide(snowball(quantity=50), rows, {}, None)["target"], 0.29)
        self.assertEqual(decide(snowball(quantity=50), rows, {"big": 40}, None)["target"], 0.09)

    def test_rivals_count_at_the_price_the_site_shows(self):
        offer = snowball(title="1M Coins | ARC Raiders | Fast Delivery", environment_values=["Coins", "1M Coins"],
                         price=7.5, quantity=1, min_quantity=1)
        rows = [row("tiny", 5.80, 5, title="1 M Coin"), row("big", 5.87, 75074, title="1M Coins Not Ducks"),
                row("ducks", 24.99, 176, title="x150 ducks=1.05M")]
        result = decide(offer, rows, {"floor": 5.4}, None)
        self.assertEqual((result["reference"]["seller"], result["target"], result["limit"]), ("big", 5.86, None))
        rows = [row("bundle", 0.50, 100, title="x30 Snowball"), row("big", 0.55, 999)]
        self.assertEqual(decide(snowball(), rows, {}, None)["target"], 0.49)

    def test_own_pack_is_priced_for_all_it_holds(self):
        rows = [row("big", 0.25, 999)]
        self.assertEqual(decide(snowball(title="x30 Snowball | Fast"), rows, {}, None)["target"], 7.49)

    def test_own_offers_and_other_items_are_left_out(self):
        rows = [row("me", 0.01, 999, offer_id="mine"), row("me2", 0.01, 999), row("x", 0.01, 999, title="Herbal Bandage"),
                row("big", 0.30, 999)]
        rows[1]["offer"]["userId"] = "u-me"
        self.assertEqual(decide(snowball(), rows, {}, None)["target"], 0.29)

    def test_limits(self):
        rows = [row("big", 0.04, 999)]
        self.assertEqual(decide(snowball(), rows, {}, None)["target"], 0.03)
        low = decide(snowball(min_quantity=1), rows, {}, None)
        self.assertEqual((low["target"], low["limit"]), (0.05, "minimum"))
        floor = decide(snowball(), rows, {"floor": 0.035}, None)
        self.assertEqual((floor["target"], floor["limit"]), (0.04, "floor"))  # floors round up to a cent
        cost = decide(snowball(), rows, {}, 0.1)
        self.assertEqual((cost["target"], cost["limit"]), (0.1, "cost"))

    def test_a_cent_or_less_moves_in_fractions_of_a_cent(self):
        ammo = snowball(price=0.01, quantity=400, min_quantity=5)
        for rival, target in ((0.0011, 0.001), (0.0009, 0.00089), (0.009, 0.0089), (0.01, 0.0099), (0.02, 0.01), (0.03, 0.02)):
            self.assertEqual(decide(ammo, [row("big", rival, 999)], {}, None)["target"], target, rival)

    def test_limits_below_a_cent(self):
        rows = [row("big", 0.0011, 999)]
        few = decide(snowball(price=0.01, quantity=20, min_quantity=5), rows, {}, None)
        self.assertEqual((few["target"], few["limit"]), (0.0025, "minimum"))   # 20 in stock must make one $0.05 order
        floor = decide(snowball(quantity=400), rows, {"floor": 0.0015}, None)
        self.assertEqual((floor["target"], floor["limit"]), (0.0015, "floor"))
        cost = decide(snowball(quantity=400), rows, {}, 0.004)
        self.assertEqual((cost["target"], cost["limit"]), (0.004, "cost"))

    def test_no_big_seller_keeps_price(self):
        result = decide(snowball(), [row("tiny", 0.05, 3)], {}, None)
        self.assertIsNone(result["target"])

    def test_leaf_items_skip_name_match(self):
        offer = snowball(title="Medium Gun Parts x1 | Materials", environment_values=["Materials", "Medium Gun Parts"])
        rows = [row("big", 0.08, 500, title="🔥 cheap gun parts")]
        self.assertEqual(decide(offer, rows, {}, None)["target"], 0.07)


class FakeApi:
    def __init__(self, rows):
        self.rows = rows
        self.writes = []
        self.queries = []

    def listing(self, query):
        self.queries.append(query)
        return {"results": self.rows, "totalPages": 1}

    def signed_write(self, method, path, body=None):
        self.writes.append((method, path, body))
        return "{}"


class AutoPriceTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "autoprice.json")

    def tearDown(self):
        self.dir.cleanup()

    def test_pass_writes_once_and_logs(self):
        api = FakeApi([row("big", 0.22, 999)])
        offer = snowball()
        auto = AutoPrice(api, self.path, lambda: [offer])
        auto.set_rule("mine", {"on": True, "floor": "0,04", "title": offer.title})
        self.assertTrue(auto.run_pass())
        self.assertEqual(api.writes, [("PUT", "/api/v1/item-management/me/offers/mine/price",
                                       {"amount": 0.21, "currency": "USD"})])
        self.assertEqual(api.queries[0]["searchQuery"], "Snowball")
        auto.run_pass()   # already there: no second write
        self.assertEqual(len(api.writes), 1)
        auto._save()
        with open(self.path, encoding="utf-8") as file:
            saved = json.load(file)
        self.assertEqual(saved["rules"]["mine"]["floor"], 0.04)
        self.assertEqual(saved["log"][0]["to"], 0.21)

    def test_reads_only_as_far_as_the_first_seller_who_counts(self):
        class Paged(FakeApi):
            def listing(self, query):
                self.queries.append(query)
                rows = {"1": [row("tiny", 0.05, 3)], "2": [row("big", 0.22, 999)], "3": [row("late", 0.30, 999)]}
                return {"results": rows[query["pageIndex"]], "totalPages": 3}
        api, offer = Paged([]), snowball()
        auto = AutoPrice(api, self.path, lambda: [offer])
        auto.set_rule("mine", {"on": True})
        auto.run_pass()
        self.assertEqual([q["pageIndex"] for q in api.queries], ["1", "2"])
        self.assertEqual(api.writes[0][2]["amount"], 0.21)

    def test_a_move_below_a_cent_is_sent(self):
        api = FakeApi([row("big", 0.0011, 999)])
        offer = snowball(price=0.0011, quantity=400, min_quantity=46)
        auto = AutoPrice(api, self.path, lambda: [offer])
        auto.set_rule("mine", {"on": True})
        auto.run_pass()
        self.assertEqual([body["amount"] for _, _, body in api.writes], [0.001])
        auto.run_pass()
        self.assertEqual(len(api.writes), 1)   # already there: nothing to send

    def test_off_and_unready(self):
        api = FakeApi([row("big", 0.22, 999)])
        auto = AutoPrice(api, self.path, lambda: [])
        auto.set_rule("mine", {"on": True})
        self.assertFalse(auto.run_pass())   # offers not read yet
        auto.set_rule("mine", {"on": False})
        self.assertTrue(auto.run_pass())
        self.assertEqual(api.writes, [])

    def test_offer_that_comes_back_is_priced_before_the_next_pass(self):
        offer = snowball(state="Closed")
        offers = [offer]
        api = FakeApi([row("big", 0.22, 999)])
        auto = AutoPrice(api, self.path, lambda: offers)
        auto.set_rule("mine", {"on": True})
        auto.run_pass()
        self.assertEqual((api.writes, auto._back()), ([], set()))
        offers[0] = snowball(state="Active")
        self.assertEqual(auto._back(), {"mine"})
        auto.run_pass(auto._back())
        self.assertEqual(api.writes[0][2]["amount"], 0.21)
        self.assertEqual(auto._back(), set())

    def test_failed_offer_is_retried_once_and_clears_the_problem(self):
        api = FakeApi([row("big", 0.22, 999)])
        good, calls = api.listing, []

        def listing(query):
            calls.append(query)
            if len(calls) == 1:
                raise MarketError("no answer")
            return good(query)
        api.listing = listing
        auto = AutoPrice(api, self.path, lambda: [snowball()])
        auto.set_rule("mine", {"on": True})
        auto._wake.clear()
        auto.run_pass()
        self.assertEqual((auto.view()["problem"], set(auto._failed)), ("no answer", {"mine"}))
        with patch("sellerdesk.autoprice.LOOK_SECONDS", 0.01):
            auto._rest(time.monotonic() + 0.2, 0)
        self.assertEqual((len(calls), auto.view()["problem"]), (2, None))
        self.assertEqual(api.writes[0][2]["amount"], 0.21)

    def test_a_price_that_stays_is_explained_once(self):
        api = FakeApi([row("big", 0.22, 999)])
        auto = AutoPrice(api, self.path, lambda: [snowball(price=0.21)])
        auto.set_rule("mine", {"on": True})
        with self.assertLogs("sellerdesk", "INFO") as logs:
            auto.run_pass()
            auto.run_pass()
        self.assertEqual(len(logs.output), 1)
        self.assertIn("stays 0.21 (big at 0.22 with 999 in stock)", logs.output[0])

    def test_quote_prices_a_closed_offer_and_writes_nothing(self):
        api = FakeApi([row("mid", 0.10, 26), row("big", 0.22, 999)])
        auto = AutoPrice(api, self.path, lambda: [snowball(state="Closed", quantity=0)])
        auto.set_rule("mine", {"on": True, "floor": 0.05})
        self.assertEqual(auto.quote("mine")["target"], 0.21)
        self.assertEqual((api.writes, auto.view()["log"], auto.view()["results"]), ([], [], {}))
        with self.assertRaises(ValueError):
            auto.quote("other")

    def test_bad_input(self):
        auto = AutoPrice(FakeApi([]), self.path, lambda: [])
        with self.assertRaises(ValueError):
            auto.set_rule("mine", {"floor": "abc"})
        with self.assertRaises(ValueError):
            auto.set_rule("../x", {"on": True})

    def test_eldorado_error_is_reported(self):
        class Failing(FakeApi):
            def listing(self, query):
                raise MarketError("Eldorado asked for fewer requests.", 429)
        offer = snowball()
        auto = AutoPrice(Failing([]), self.path, lambda: [offer])
        auto.set_rule("mine", {"on": True})
        auto.run_pass()
        view = auto.view()
        self.assertEqual(view["problem"], "Eldorado asked for fewer requests.")
        self.assertIsNone(view["results"]["mine"]["target"])


if __name__ == "__main__":
    unittest.main()
