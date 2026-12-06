import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

from sellerdesk.market import MarketError, Offer
from sellerdesk.rivals import FAKE_STOCK, RivalWatch, advise, offer_price, parse_name

NOW = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
SELF = "me-id"


def row(oid, uid, qty, price, item="Pressure Regulator", item_id="20-7", kind="Materials", title=None):
    return {"offer": {"id": oid, "offerTitle": title or item, "quantity": qty,
                      "pricePerUnitInUSD": {"amount": price, "currency": "USD"},
                      "tradeEnvironmentValues": [{"value": kind, "id": "20"}, {"value": item, "id": item_id}]},
            "user": {"id": uid, "username": uid.upper()},
            "userOrderInfo": {"ratingCount": 120, "feedbackScore": 99.84}}


class FakeApi:
    def __init__(self):
        self.shops = {}       # uid -> list of rows (empty = offline)
        self.profiles = {}    # username -> profile
        self.kinds = [("20", "Materials")]
        self.top = {}         # kind id -> rows in site order
        self.calls = []
        self.holding = False

    def listing(self, query):
        self.calls.append(query)
        if "userId" in query:
            rows = self.shops.get(query["userId"], [])
        else:
            rows = self.top.get(query["tradeEnvironmentId"], [])
        return {"results": rows, "totalPages": 1}

    def library(self, game, category):
        return {"tradeEnvironments": [{"id": i, "value": v, "name": "Item type", "parentId": None} for i, v in self.kinds]
                + [{"id": "20-7", "value": "Pressure Regulator", "name": "Item name", "parentId": "20"}]}

    def user_by_name(self, name):
        if name not in self.profiles:
            raise MarketError("not found", 404)
        return self.profiles[name]


class Clock:
    def __init__(self):
        self.now = NOW

    def __call__(self):
        return self.now


class Watch(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "rivals.json")
        self.api = FakeApi()
        self.clock = Clock()
        self.ours = []
        self.watch = RivalWatch(self.api, self.path, lambda: self.ours, 60, now=self.clock, sleep=lambda s: None)

    def tearDown(self):
        self.dir.cleanup()

    def add_shop(self, uid, starred=False):
        self.api.profiles[uid.upper()] = {"id": uid, "username": uid.upper()}
        return self.watch.add(uid.upper(), starred)

    def test_names_and_links(self):
        self.assertEqual(parse_name("https://www.eldorado.gg/users/RaidSupply/shop?x=1"), "RaidSupply")
        self.assertEqual(parse_name(" @Mr_4S "), "Mr_4S")
        self.assertEqual(parse_name("CurvyDream-P64S"), "CurvyDream-P64S")
        with self.assertRaises(ValueError):
            parse_name("two words")

    def test_prices_round_down_like_eldorado(self):
        self.assertEqual(offer_price(0.2449, 1), 0.24)
        self.assertEqual(offer_price(0.0049, 1), 0.0049)
        self.assertEqual(offer_price(0.0018, 100), 0.18)

    def test_add_by_name_and_unknown_name(self):
        seller = self.add_shop("rival")
        self.assertEqual((seller["id"], seller["name"], seller["by"]), ("rival", "RIVAL", "you"))
        with self.assertRaises(ValueError):
            self.watch.add("Nobody")

    def test_sales_from_stock_falls_ignore_rises_fake_stock_and_offline(self):
        self.add_shop("rival")
        self.api.shops["rival"] = [row("o1", "rival", 50, 0.5), row("o2", "rival", 9_000_000, 0.1, item="Battery",
                                                                    item_id="20-1")]
        self.watch.watch_pass()
        self.api.shops["rival"] = []  # offline for a pass: stock is kept, nothing counted
        self.watch.watch_pass()
        self.api.shops["rival"] = [row("o1", "rival", 40, 0.5), row("o2", "rival", 8_000_000, 0.1, item="Battery",
                                                                    item_id="20-1")]
        self.watch.watch_pass()
        self.api.shops["rival"] = [row("o1", "rival", 60, 0.5), row("o2", "rival", 7_000_000, 0.1, item="Battery",
                                                                    item_id="20-1")]
        self.watch.watch_pass()
        snap = self.watch.snapshot()
        items = {i["key"]: i for i in snap["items"]}
        self.assertEqual((items["20-7"]["units"], items["20-7"]["usd"]), (10, 5.0))
        self.assertEqual(items["20-1"]["units"], 0)
        shop = snap["sellers"][0]
        self.assertEqual((shop["seen"], shop["online"], shop["units"], shop["ratings"], shop["score"]),
                         (4, 75, 10, 120, 99.8))
        self.assertGreater(9_000_000, FAKE_STOCK)

    def test_names_of_retitled_bundles_do_not_pile_up(self):
        self.add_shop("rival")
        for n in range(5):   # the seller retypes the bundle title every pass, nothing sells
            self.api.shops["rival"] = [row("o1", "rival", 10, 1.0, item="Bundle", item_id="", title=f"PvP Bundle v{n}")]
            self.watch.watch_pass()
        names = self.watch._data["names"]
        self.assertEqual(len(names), 1)   # only the title still listed; without pruning, all five

    def test_bundles_count_items_not_offer_units(self):
        self.add_shop("rival")
        self.api.shops["rival"] = [row("o1", "rival", 10, 1.0, item="Assorted Seeds", item_id="30-1",
                                       title="100x Assorted Seeds")]
        self.watch.watch_pass()
        self.api.shops["rival"][0]["offer"]["quantity"] = 8
        self.watch.watch_pass()
        item = self.watch.snapshot()["items"][0]
        self.assertEqual((item["units"], item["usd"], item["soldEach"], item["low"]), (200, 2.0, 0.01, 0.01))

    def test_top_read_adds_shops_but_never_one_you_removed_or_yourself(self):
        self.ours = [Offer(id="m1", seller_id=SELF, game_id="319", category="CustomItem", item_id="20-7")]
        self.api.top["20"] = [row("a", "top1", 5, 1), row("b", "top1", 5, 1), row("c", "top2", 5, 1),
                              row("d", SELF, 5, 1)]
        self.watch.watch_pass()  # learns which shop is yours
        self.watch.top_pass()
        names = {s["id"]: s["by"] for s in self.watch.snapshot()["sellers"]}
        self.assertEqual(names, {"top1": "top", "top2": "top"})
        self.watch.remove("top2")
        self.watch.top_pass()
        sellers = {s["id"]: s for s in self.watch.snapshot()["sellers"]}
        self.assertTrue(sellers["top2"]["removed"])
        self.api.profiles["TOP2"] = {"id": "top2", "username": "TOP2"}
        self.assertFalse(self.watch.add("TOP2")["removed"])  # adding by hand brings it back

    def test_removed_shop_is_not_read(self):
        self.add_shop("rival")
        self.watch.remove("rival")
        self.watch.watch_pass()
        self.assertFalse([c for c in self.api.calls if c.get("userId") == "rival"])
        with self.assertRaises(KeyError):
            self.watch.remove("ghost")

    def test_raise_needs_two_shops_and_outliers_are_dropped(self):
        self.add_shop("a")
        self.add_shop("b")
        self.add_shop("c")
        self.ours = [Offer(id="m1", title="Turbine", seller_id=SELF, game_id="319", category="CustomItem",
                           item_id="20-2", environment_values=["Recyclables", "Turbine"], price=0.10, state="Active")]
        self.api.shops["a"] = [row("o1", "a", 5, 0.5, item="Turbine", item_id="20-2")]
        self.watch.watch_pass()
        item = self.watch.snapshot()["items"][0]
        self.assertEqual((item["shops"], item["action"]), (1, "keep"))  # one shop: too thin to raise on
        self.api.shops["b"] = [row("o2", "b", 5, 0.6, item="Turbine", item_id="20-2")]
        self.api.shops["c"] = [row("o3", "c", 5, 0.00001, item="Turbine", item_id="20-2")]  # a misread bundle
        self.watch.watch_pass()
        item = self.watch.snapshot()["items"][0]
        self.assertEqual((item["low"], item["action"], item["suggest"]), (0.5, "raise", 0.48))

    def test_advice_add_raise_lower_keep(self):
        self.add_shop("rival")
        self.add_shop("other")
        self.api.shops["other"] = [row("x2", "other", 50, 0.6, item="Turbine", item_id="20-2")]
        self.ours = [
            Offer(id="m1", title="Turbine", seller_id=SELF, game_id="319", category="CustomItem", item_id="20-2",
                  environment_values=["Recyclables", "Turbine"], price=0.10, state="Active", quantity=5),
            Offer(id="m2", title="1M Coins", seller_id=SELF, game_id="319", category="CustomItem", item_id="9-1",
                  environment_values=["Coins", "1M Coins"], price=7.2, state="Active", quantity=5),
        ]
        self.api.shops[SELF] = []
        self.api.shops["rival"] = [row("o1", "rival", 50, 0.5),
                                   row("o2", "rival", 50, 0.5, item="Turbine", item_id="20-2"),
                                   row("o3", "rival", 50, 5.75, item="1M Coins", item_id="9-1", kind="Coins")]
        self.watch.watch_pass()
        for offer in self.api.shops["rival"]:
            offer["offer"]["quantity"] = 40
        self.watch.watch_pass()
        items = {i["key"]: i for i in self.watch.snapshot()["items"]}
        self.assertEqual((items["20-7"]["action"], items["20-7"]["suggest"]), ("add", 0.45))
        self.assertEqual((items["20-2"]["action"], items["20-2"]["suggest"]), ("raise", 0.48))
        self.assertEqual((items["9-1"]["action"], items["9-1"]["suggest"]), ("lower", 5.69))
        self.assertEqual(items["9-1"]["ours"]["offer"], "m2")
        self.assertEqual(advise({"soldEach": None, "low": 1.0, "ours": None, "mineUnits": 0}), ("", None))

    def test_saved_and_loaded(self):
        self.add_shop("rival")
        again = RivalWatch(self.api, self.path, lambda: [], 60, now=self.clock, sleep=lambda s: None)
        self.assertEqual([s["id"] for s in again.snapshot()["sellers"]], ["rival"])

    def test_a_file_from_before_stars_loads(self):
        with open(self.path, "w", encoding="utf-8") as file:
            file.write('{"sellers": {"old": {"id": "old", "name": "OLD", "by": "you", "removed": false, "ratings": 5, "score": null, "offers": 0, "lastOnline": null}}, "checked": null}')
        again = RivalWatch(self.api, self.path, lambda: [], 60, now=self.clock, sleep=lambda s: None)
        snap = again.snapshot()
        self.assertEqual((snap["starChecked"], snap["sellers"][0]["starred"]), (None, False))

    def test_old_days_are_dropped(self):
        self.add_shop("rival")
        self.api.shops["rival"] = [row("o1", "rival", 50, 0.5)]
        self.watch.watch_pass()
        self.clock.now = NOW + timedelta(days=20)
        self.watch.watch_pass()
        self.assertEqual(list(self.watch._data["days"]), [(NOW + timedelta(days=20)).strftime("%Y-%m-%d")])

    def test_a_shop_that_fails_does_not_stop_the_pass(self):
        self.add_shop("bad")
        self.add_shop("good")
        original = self.api.listing

        def listing(query):
            if query.get("userId") == "bad":
                raise MarketError("boom", 500)
            return original(query)

        self.api.listing = listing
        self.api.shops["good"] = [row("o1", "good", 5, 1.0)]
        self.watch.watch_pass()
        snap = self.watch.snapshot()
        self.assertIn("1 of 2", snap["problem"])
        self.assertEqual({s["id"]: s["offers"] for s in snap["sellers"]}["good"], 1)

    def reads_of(self, uid):
        return len([c for c in self.api.calls if c.get("userId") == uid])

    def test_added_by_hand_starts_starred_and_star_can_flip(self):
        self.api.profiles["FAV"] = {"id": "fav", "username": "FAV"}
        self.assertTrue(self.watch.add("FAV")["starred"])
        self.assertFalse(self.watch.star("fav", False)["starred"])
        self.assertTrue(self.watch.star("fav", True)["starred"])
        with self.assertRaises(KeyError):
            self.watch.star("ghost", True)
        self.watch.remove("fav")
        self.assertFalse(self.watch.snapshot()["sellers"][0]["starred"])
        with self.assertRaises(KeyError):
            self.watch.star("fav", True)  # a removed shop comes back through Watch shop, not the star

    def test_starred_shops_are_read_on_their_own_clock(self):
        self.add_shop("fav", starred=True)
        self.add_shop("plain")
        self.assertTrue(self.watch.star_due())
        self.watch.watch_pass()  # the starred shop falls due during the hourly pass
        self.assertEqual((self.reads_of("fav"), self.reads_of("plain")), (1, 1))
        self.watch.watch_pass()  # not due again yet; the hourly pass leaves it alone
        self.assertEqual((self.reads_of("fav"), self.reads_of("plain")), (1, 2))
        self.assertFalse(self.watch.star_due())
        self.clock.now = NOW + timedelta(minutes=10)
        self.assertTrue(self.watch.star_due())
        self.watch.star_pass()
        self.assertEqual((self.reads_of("fav"), self.reads_of("plain")), (2, 2))
        self.assertIsNotNone(self.watch.snapshot()["starChecked"])

    def test_starred_shop_counts_small_falls_of_fake_stock(self):
        self.add_shop("fav", starred=True)
        self.add_shop("plain")
        fake = 3_456_345
        self.api.shops["fav"] = [row("f1", "fav", fake, 0.14, item="Survivor", item_id="40-1")]
        self.api.shops["plain"] = [row("p1", "plain", fake, 0.14, item="Survivor", item_id="40-1")]
        self.watch.star_pass()
        self.watch.watch_pass()
        for step, qty in enumerate([fake - 3, fake - 3 - 500, fake + 9_000, fake + 8_999], start=1):
            self.clock.now = NOW + timedelta(minutes=10 * step)
            self.api.shops["fav"][0]["offer"]["quantity"] = qty
            self.api.shops["plain"][0]["offer"]["quantity"] = qty
            self.watch.star_pass()
            self.watch._next_star = None
        self.watch.watch_pass()
        sellers = {s["id"]: s for s in self.watch.snapshot()["sellers"]}
        # 3 sold, 500 at once is a retype, a rise is a restock, then 1 more sold
        self.assertEqual(sellers["fav"]["units"], 4)
        self.assertEqual(sellers["plain"]["units"], 0)

    def test_starred_shop_lists_what_it_sold_with_bundles_by_title(self):
        self.add_shop("fav", starred=True)
        self.add_shop("plain")
        bundle = {"offer": {"id": "b1", "offerTitle": "PvP Bundle 10 Survivor 10 Medium Shield", "quantity": 900_000,
                            "pricePerUnitInUSD": {"amount": 2.99, "currency": "USD"},
                            "tradeEnvironmentValues": [{"value": "Bundles", "id": "99"}]},
                  "user": {"id": "fav", "username": "FAV"}}
        self.api.shops["fav"] = [row("s1", "fav", 50, 0.14, item="Survivor", item_id="40-1"), bundle]
        self.watch.star_pass()
        self.clock.now = NOW + timedelta(minutes=10)
        self.api.shops["fav"][0]["offer"]["quantity"] = 30
        self.api.shops["fav"][1]["offer"]["quantity"] = 899_998
        self.watch.star_pass()
        sellers = {s["id"]: s for s in self.watch.snapshot()["sellers"]}
        self.assertNotIn("items", sellers["plain"])
        self.assertEqual(self.watch.snapshot()["sellers"][0]["id"], "fav")  # starred shops come first
        got = [(i["name"], i["offers"], i["usd"], i["bundle"]) for i in sellers["fav"]["items"]]
        self.assertEqual(got, [("PvP Bundle 10 Survivor 10 Medium Shield", 2, 5.98, True), ("Survivor", 20, 2.8, False)])


if __name__ == "__main__":
    unittest.main()
