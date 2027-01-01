import json
import os
import tempfile
import unittest
from dataclasses import replace

from sellerdesk.config import Settings
from sellerdesk.eldorado import Order
from sellerdesk.engine import Engine
from sellerdesk.market import Offer
from sellerdesk.stock import Stock, coin_pack, name_key, pack_of, read_accounts, split
from tests.test_engine import FakeApi, FakeClock, Recorder


def inventory(folder, name, items, updated="2026-12-23T02:00:00+00:00", label=None, coins=0, nested=True):
    raw = {"updatedAt": updated, "items": {f"id-{i}": {"title": t, "total": n, "value": 100}
                                           for i, (t, n) in enumerate(items.items())},
           "wallet": {"coins": coins}}
    if label:
        raw["label"] = label
    if nested:
        os.makedirs(os.path.join(folder, name), exist_ok=True)
        path = os.path.join(folder, name, "latest.json")
    else:
        path = os.path.join(folder, f"{name}.json")
    with open(path, "w", encoding="utf-8") as file:
        json.dump(raw, file)
    return path


def ts(iso):
    from datetime import datetime
    return datetime.fromisoformat(iso).timestamp()


class Parsing(unittest.TestCase):
    def test_name_key_evens_out_spellings(self):
        self.assertEqual(name_key("Extended Light Magazine III Blueprint"), name_key("extended light mag iii recipe"))
        self.assertEqual(name_key("Lance's Mixtape (5th Edition)"), "lancesmixtape5thedition")

    def test_pack_reads_the_description_first(self):
        self.assertEqual(pack_of("Shield Recharger x1 | ARC Raiders", "You get: 30 × Shield Recharger"), 30)
        self.assertEqual(pack_of("Rubber Duck x5 | ARC Raiders"), 5)
        self.assertEqual(pack_of("Anvil IV | Fast"), 1)

    def test_coin_pack(self):
        self.assertEqual(coin_pack("100K Coins"), 100_000)
        self.assertEqual(coin_pack("1M Coins"), 1_000_000)
        self.assertEqual(coin_pack("Rubber Duck"), 0)

    def test_split_prefers_one_account(self):
        self.assertEqual(split(3, {"Farm": 2, "Alt": 5, "Main": 4}), ([["Alt", 3]], 0))
        self.assertEqual(split(8, {"Farm": 2, "Alt": 5, "Main": 0}), ([["Alt", 5], ["Farm", 2]], 1))
        self.assertEqual(split(1, {}), ([], 1))


class Files(unittest.TestCase):
    def test_reads_both_layouts_and_skips_broken(self):
        with tempfile.TemporaryDirectory() as folder:
            inventory(folder, "alt", {"Rubber Duck": 3, "Rubber duck": 2}, label="Alt", coins=500)
            inventory(folder, "lady", {"Anvil IV": 1}, nested=False)
            with open(os.path.join(folder, "bad.json"), "w") as file:
                file.write("{")
            accounts = {a.label: a for a in read_accounts(folder)}
            self.assertEqual(set(accounts), {"Alt", "lady"})
            self.assertEqual(accounts["Alt"].items["rubberduck"]["total"], 5)
            self.assertEqual(accounts["Alt"].items["coins"]["total"], 500)


class Plans(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.folder = os.path.join(self.dir.name, "inv")
        self.clock = FakeClock()
        self.clock.now = ts("2026-12-23T03:00:00+00:00")
        inventory(self.folder, "alt", {"Rubber Duck": 4}, label="Alt", coins=250_000)
        inventory(self.folder, "lady", {"Rubber Duck": 3}, label="Main")
        self.offers = [Offer(id="off1", title="Rubber Duck x1 | ARC Raiders", environment_values=["Trinkets", "Rubber Duck"],
                             quantity=10, state="Active"),
                       Offer(id="off2", title="Assessor Matric x1", environment_values=["Recyclables", "Assessor Matric"],
                             quantity=2, state="Active")]
        self.stock = Stock(self.folder, os.path.join(self.dir.name, "stock.json"), lambda: self.offers, clock=self.clock)

    def test_two_orders_never_share_units(self):
        first = self.stock.plan("o1", "off1", "Rubber Duck", 3, 1)
        second = self.stock.plan("o2", "off1", "Rubber Duck", 3, 1)
        self.assertEqual(Stock.describe(first), "From Alt 3")
        self.assertEqual(Stock.describe(second), "From Main 3")
        third = self.stock.plan("o3", "off1", "Rubber Duck", 2, 1)
        self.assertEqual(Stock.describe(third), "Short 1: from Alt 1")

    def test_a_plan_is_made_once(self):
        first = self.stock.plan("o1", "off1", "Rubber Duck", 3, 1)
        self.assertIs(self.stock.plan("o1", "off1", "Rubber Duck", 1, 1), first)

    def test_units_free_up_only_after_a_newer_inventory(self):
        self.stock.plan("o1", "off1", "Rubber Duck", 4, 1)
        self.stock.closed("o1")
        self.assertIn("o1", self.stock.data["reserved"])          # the file still shows the 4 ducks
        inventory(self.folder, "alt", {"Rubber Duck": 0}, label="Alt", updated="2026-12-23T03:05:00+00:00")
        self.stock.refresh()
        self.assertNotIn("o1", self.stock.data["reserved"])

    def test_unknown_items_get_no_plan_until_linked(self):
        self.assertIsNone(self.stock.plan("o1", "off2", "Assessor Matric", 1, 1))
        inventory(self.folder, "lady", {"Rubber Duck": 3, "Assessor Matrix": 5}, label="Main")
        self.stock.links("off2", ["Assessor Matrix"])
        self.assertEqual(Stock.describe(self.stock.plan("o2", "off2", "Assessor Matric", 2, 1)), "From Main 2")
        self.stock.links("off2", [])
        self.assertNotIn("off2", self.stock.data["links"])

    def test_coins_come_from_the_wallet(self):
        record = self.stock.plan("o1", "offc", "100K Coins", 2, 1)
        self.assertEqual(Stock.describe(record), "From Alt 200K")

    def test_view_flags_offers_promising_more_than_held(self):
        view = self.stock.view()
        rows = {r["offerId"]: r for r in view["offers"]}
        self.assertEqual(rows["off1"]["real"], 7)
        self.assertTrue(rows["off1"]["over"])                    # 10 listed, 7 held
        self.assertFalse(rows["off2"]["matched"])
        self.assertEqual({a["label"] for a in view["accounts"]}, {"Alt", "Main"})

    def test_links_are_checked(self):
        with self.assertRaises(ValueError):
            self.stock.links("off1", "Rubber Duck")


def typed_inventory(folder, name, rows, coins=0, label=None, updated="2026-12-23T02:00:00+00:00"):
    """rows: {title: (total, value, type)}."""
    raw = {"updatedAt": updated, "label": label or name, "wallet": {"coins": coins},
           "items": {f"id-{i}": {"title": t, "total": n, "value": v, "type": k} for i, (t, (n, v, k)) in enumerate(rows.items())}}
    os.makedirs(os.path.join(folder, name), exist_ok=True)
    with open(os.path.join(folder, name, "latest.json"), "w", encoding="utf-8") as file:
        json.dump(raw, file)


class Recipes(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.folder = os.path.join(self.dir.name, "inv")
        self.clock = FakeClock()
        self.clock.now = ts("2026-12-23T03:00:00+00:00")
        typed_inventory(self.folder, "main", {"Yank Grenade": (1, 550, "Quick Use"), "Rope": (12, 50, "Material"),
                                              "Explosive Compound": (25, 300, "Material"), "Rubber Duck": (3, 1000, "Trinket"),
                                              "Expired Pasta": (2, 500, "Trinket")}, coins=5000, label="Main")
        typed_inventory(self.folder, "alt", {"Rope": (5, 50, "Material")}, coins=20000, label="Alt")
        with open(os.path.join(self.folder, "recipes.json"), "w", encoding="utf-8") as file:
            json.dump({"craft": {"Yank Grenade": {"makes": 1, "needs": {"Rope": 5, "Explosive Compound": 10}},
                                 "Snap Hook": {"makes": 1, "needs": {"Rope": 3}}},
                       "buy": {"Shield Recharger": {"coins": 1560}, "Medium Shield": {"coins": 6000, "perDay": 3}},
                       "coinItems": ["Trinket"]}, file)
        self.offers = [Offer(id="yank", title="Yank Grenade x1", environment_values=["Quick Use", "Yank Grenade"], quantity=3, state="Active"),
                       Offer(id="hook", title="Snap Hook x1", environment_values=["Quick Use", "Snap Hook"], quantity=4, state="Active"),
                       Offer(id="sr", title="Shield Recharger x5", environment_values=["Quick Use", "Shield Recharger"], quantity=2, state="Active"),
                       Offer(id="cash", title="4K Coins", environment_values=["Coins", "4K Coins"], quantity=1, state="Active")]
        self.stock = Stock(self.folder, os.path.join(self.dir.name, "stock.json"), lambda: self.offers, clock=self.clock)

    def test_recipes_file_is_not_an_account(self):
        self.assertEqual({a.label for a in read_accounts(self.folder)}, {"Main", "Alt"})

    def test_view_counts_held_crafted_and_bought(self):
        rows = {r["offerId"]: r for r in self.stock.view()["offers"]}
        self.assertEqual(rows["yank"]["from"], {"held": 1, "buy": 0, "craft": 2})       # 12 rope / 5, 25 explosive / 10
        self.assertEqual(rows["yank"]["real"], 3)
        self.assertFalse(rows["yank"]["over"])
        self.assertEqual(rows["sr"]["from"]["buy"], 3 + 12)                            # 5000 // 1560 + 20000 // 1560
        self.assertEqual(rows["sr"]["real"], 3)                                         # packs of 5
        self.assertEqual(rows["cash"]["real"], 1)                                       # 3 ducks + 2 pastas = 4000, wallet ignored

    def test_items_list_what_is_held_most_first_with_its_offers(self):
        self.stock.plan("o1", "yank", "Yank Grenade", 1, 1)
        items = self.stock.view()["items"]
        by = {r["title"]: r for r in items}
        self.assertEqual([r["total"] for r in items], sorted((r["total"] for r in items), reverse=True))
        self.assertEqual(by["Rope"]["held"], {"Main": 12, "Alt": 5})
        self.assertEqual((by["Rope"]["total"], by["Rope"]["offers"]), (17, []))
        self.assertEqual((by["Yank Grenade"]["total"], by["Yank Grenade"]["free"]), (1, 0))   # the open order took it
        self.assertEqual(by["Yank Grenade"]["offers"], ["yank"])
        self.assertEqual((by["Snap Hook"]["total"], by["Snap Hook"]["held"]), (0, {}))         # listed, only craftable
        self.assertEqual((by["Coins"]["total"], by["Coins"]["offers"]), (4000, ["cash"]))      # trinkets, not the wallet

    def test_offers_sharing_a_material_are_flagged_together(self):
        shared = self.stock.view()["shared"]
        rope = next(g for g in shared if g["resource"] == "Rope")
        self.assertEqual(rope["need"], 2 * 5 + 4 * 3)                                   # 2 grenades to craft, 4 hooks
        self.assertEqual(rope["have"], 17)
        self.assertEqual(rope["offers"], ["Snap Hook", "Yank Grenade"])

    def test_an_order_crafts_and_reserves_the_materials(self):
        record = self.stock.plan("o1", "yank", "Yank Grenade", 3, 1)
        self.assertEqual(Stock.describe(record), "From Main 3 (craft 2)")
        self.assertEqual(record["takes"]["Main"], {"yankgrenade": 1, "rope": 10, "explosivecompound": 20})
        rows = {r["offerId"]: r for r in self.stock.view()["offers"]}
        self.assertEqual(rows["yank"]["real"], 0)                                       # 2 rope left on Main, 5 on Alt, no explosive there

    def test_an_order_buys_with_the_account_coins(self):
        record = self.stock.plan("o1", "sr", "Shield Recharger", 1, 5)
        self.assertEqual(Stock.describe(record), "From Alt 5 (buy 5)")
        self.assertEqual(record["takes"]["Alt"], {"coins": 5 * 1560})

    def test_coin_orders_come_from_coin_items(self):
        record = self.stock.plan("o1", "cash", "4K Coins", 1, 1)
        self.assertEqual(Stock.describe(record), "From Main 4K")
        self.assertEqual(Stock.describe(self.stock.plan("o2", "cash", "4K Coins", 1, 1)), "Short 4K: no account holds it")

    def test_coin_items_can_be_named(self):
        with open(os.path.join(self.folder, "recipes.json"), "w", encoding="utf-8") as file:
            json.dump({"coinItems": ["Rubber Duck"]}, file)
        self.stock.seen = ()
        self.stock.refresh()
        self.assertEqual({a.label: a.coin_items for a in self.stock.accounts}, {"Main": 3000, "Alt": 0})

    def test_daily_buy_limit_caps_each_account(self):
        self.offers.append(Offer(id="ms", title="Medium Shield", environment_values=["Shield", "Medium Shield"], quantity=9, state="Active"))
        rows = {r["offerId"]: r for r in self.stock.view()["offers"]}
        self.assertEqual(rows["ms"]["from"]["buy"], 3)                                  # Alt: 20000 // 6000 = 3, limit 3; Main: 0
        self.assertTrue(rows["ms"]["over"])

    def test_unlimited_shop_items_are_never_over(self):
        self.offers[2] = replace(self.offers[2], quantity=9999)
        view = self.stock.view()
        row = next(r for r in view["offers"] if r["offerId"] == "sr")
        self.assertTrue(row["unlimited"])
        self.assertFalse(row["over"])
        self.assertFalse(any(g["resource"] == "Coins" for g in view["shared"]))

    def test_old_coin_orders_leave_the_wallet_alone(self):
        self.stock.view()
        self.stock.data["reserved"]["old"] = {"keys": ["coins"], "plan": [["Alt", 20000]], "short": 0, "units": 20000,
                                              "item": "20K Coins", "at": self.clock.now, "closed": None}
        rows = {r["offerId"]: r for r in self.stock.view()["offers"]}
        self.assertEqual(rows["sr"]["from"]["buy"], 15)

    def test_old_reservations_still_count(self):
        self.stock.data["reserved"]["old"] = {"keys": ["rope"], "plan": [["Main", 12]], "short": 0, "units": 12,
                                              "item": "Rope", "at": self.clock.now, "closed": None}
        rows = {r["offerId"]: r for r in self.stock.view()["offers"]}
        self.assertEqual(rows["yank"]["from"]["craft"], 0)


class Reports(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.folder = os.path.join(self.dir.name, "inv")
        self.stock = Stock(self.folder, os.path.join(self.dir.name, "data", "stock.json"))

    def tearDown(self):
        self.dir.cleanup()

    def read(self, name, items, updated, coins=0):
        inventory(self.folder, name, items, updated=updated, coins=coins)
        self.stock.seen = ()     # same-second writes keep the same mtime
        self.stock.refresh()

    def test_changes_between_reads_add_up_and_moves_cancel_in_all(self):
        self.read("main", {"Battery": 10, "Fabric": 5}, "2026-12-24T00:00:00+00:00", coins=1000)
        self.read("alt", {"Battery": 0}, "2026-12-24T00:00:00+00:00")
        self.read("main", {"Battery": 4, "Fabric": 9}, "2026-12-24T01:00:00+00:00", coins=1500)
        self.read("alt", {"Battery": 6}, "2026-12-24T01:00:00+00:00")
        self.read("main", {"Battery": 4, "Fabric": 7}, "2026-12-24T02:00:00+00:00", coins=1500)
        report = self.stock.report(ts("2026-12-23T23:00:00+00:00"), ts("2026-12-24T03:00:00+00:00"))
        main = next(a for a in report["accounts"] if a["label"] == "main")
        rows = {r["title"]: r for r in main["items"]}
        self.assertEqual((rows["Battery"]["lost"], rows["Fabric"]["gained"], rows["Fabric"]["lost"]), (6, 4, 2))
        self.assertEqual(main["coins"], 500)
        self.assertEqual(main["netValue"], (-6 + 2) * 100 + 500)
        everyone = {r["title"]: r for r in report["all"]["items"]}
        self.assertNotIn("Battery", everyone)               # 6 moved from main to alt
        self.assertEqual(everyone["Fabric"]["net"], 2)

    def test_range_and_stale_copy(self):
        self.read("main", {"Battery": 10}, "2026-12-24T00:00:00+00:00")
        self.read("main", {"Battery": 12}, "2026-12-24T01:00:00+00:00")
        self.read("main", {"Battery": 10}, "2026-12-23T22:00:00+00:00")     # older copy put back: ignored
        self.read("main", {"Battery": 15}, "2026-12-24T05:00:00+00:00")
        early = self.stock.report(ts("2026-12-24T00:30:00+00:00"), ts("2026-12-24T02:00:00+00:00"))
        self.assertEqual(early["accounts"][0]["items"][0]["net"], 2)
        late = self.stock.report(ts("2026-12-24T02:00:00+00:00"), ts("2026-12-24T06:00:00+00:00"))
        self.assertEqual(late["accounts"][0]["items"][0]["net"], 3)
        with self.assertRaises(ValueError):
            self.stock.report(10, 5)


class EngineSource(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        folder = os.path.join(self.dir.name, "inv")
        inventory(folder, "lady", {"Rubber Duck": 3}, label="Main")
        self.clock = FakeClock()
        self.clock.now = ts("2026-12-23T03:00:00+00:00")      # after the inventory was read
        self.api = FakeApi()
        self.channel = Recorder()
        self.stock = Stock(folder, os.path.join(self.dir.name, "stock.json"), clock=self.clock)
        self.engine = Engine(self.api, [self.channel], Settings(), clock=self.clock, stock=self.stock)
        self.order = Order("o1", "Rubber Duck x1", 2, 1.0, "USD", "bob", "https://x/order/o1",
                           self.clock.now, 1200, offer_id="off1", item="Rubber Duck", pack=1)

    def test_new_order_alert_and_handover_name_the_account(self):
        self.api.paid = [self.order]
        self.engine.tick()
        self.assertIn("From Main 2", self.channel.sent[0].body)
        self.assertEqual(self.engine.snapshot["orders"][0]["source"], "From Main 2")
        self.api.paid = []
        self.api.delivered = [replace(self.order, delivered_at=self.clock.now)]
        self.clock.now += 30
        self.engine.tick()
        self.assertEqual(self.channel.lists[-1]["orders"][0]["f"], "From Main 2")
        self.assertIsNone(self.stock.data["reserved"]["o1"]["closed"])   # still to hand over
        self.engine.handover_done("o1")
        self.engine.tick()
        self.assertIsNotNone(self.stock.data["reserved"]["o1"]["closed"])

    def test_an_order_a_member_took_uses_none_of_your_stock(self):
        taken = {}
        self.engine._taken_by = lambda order_id: taken.get(order_id, "")
        self.api.paid = [self.order]
        self.engine.tick()
        self.assertIn("o1", self.stock.data["reserved"])
        taken["o1"] = "Sam"
        self.engine.tick()
        self.assertEqual(self.engine.snapshot["orders"][0]["source"], "")
        self.assertNotIn("o1", self.stock.data["reserved"])
        self.api.paid, self.api.delivered = [], [replace(self.order, delivered_at=self.clock.now)]
        self.engine.tick()
        waiting = self.engine.handover_view()["orders"][0]
        self.assertEqual((waiting["taken"], waiting["source"]), ("Sam", ""))
        self.assertEqual(self.stock.view()["orders"], [])
        taken.clear()                   # given back: yours to hand over again
        self.engine.tick()
        waiting = self.engine.handover_view()["orders"][0]
        self.assertEqual((waiting["taken"], waiting["source"]), ("", "From Main 2"))

    def test_orders_already_handed_over_take_no_stock(self):
        self.engine.state["handover_since"] = self.clock.now - 600
        self.engine.state["handover"]["o1"] = {"delivered": self.clock.now - 300, "due": 0, "done": self.clock.now - 60,
                                               "ringing": None, "last": None}
        self.api.delivered = [replace(self.order, delivered_at=self.clock.now - 300)]
        self.engine.tick()
        self.assertNotIn("o1", self.stock.data["reserved"])

    def test_without_stock_nothing_changes(self):
        engine = Engine(self.api, [self.channel], Settings(), clock=self.clock)
        self.api.paid = [self.order]
        engine.tick()
        self.assertNotIn("From", self.channel.sent[-1].body)


if __name__ == "__main__":
    unittest.main()
