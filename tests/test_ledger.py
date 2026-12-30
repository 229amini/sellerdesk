import json
import os
import tempfile
import unittest
from datetime import datetime, timezone

from sellerdesk.ledger import Conflict, Ledger, NotFound, fee_rates, parse_moment, parse_sales

CSV_HEAD = "﻿Order Date,Description,Amount $,Seller Fees $,Net Income $,Category\n"


def order(total=10.0, quantity=4, category="CustomItem", placed="2026-11-01T10:00:00Z", shares=None):
    return {"title": "Rifle", "placed": placed, "quantity": quantity, "total": total, "currency": "USD",
            "category": category, "shares": shares if shares is not None else []}


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "ledger.json")
        self.ledger = Ledger(self.path)
        self.ann, _ = self.ledger.add_person("Ann", "")
        self.bob, _ = self.ledger.add_person("Bob", "partner")

    def tearDown(self):
        self.dir.cleanup()

    def test_people_and_revision(self):
        self.assertEqual(len(self.ann["id"]), 8)
        self.assertEqual(self.ledger.revision, 2)
        person, revision = self.ledger.update_person(self.bob["id"], {"archived": True})
        self.assertTrue(person["archived"])
        self.assertEqual(revision, 3)
        with self.assertRaises(NotFound):
            self.ledger.update_person("nobody", {"name": "x"})
        with self.assertRaises(ValueError):
            self.ledger.add_person("  ", "")

    def test_share_validation(self):
        a, b = self.ann["id"], self.bob["id"]
        bad = [
            [{"person": a, "units": 0}],
            [{"person": a, "units": -0.5}],
            [{"person": a, "units": "1"}],
            [{"person": a, "units": 3}, {"person": b, "units": 2}],  # 5 > 4
            [{"person": a, "units": 2.5}, {"person": b, "units": 1.6}],  # 4.1 > 4
            [{"person": "ghost", "units": 1}],
            [{"person": a, "units": 1}, {"person": a, "units": 1}],
        ]
        for shares in bad:
            with self.assertRaises(ValueError, msg=shares):
                self.ledger.put_order("o1", order(shares=shares))
        self.assertEqual(self.ledger.revision, 2)  # nothing stored
        stored, _ = self.ledger.put_order("o1", order(shares=[{"person": a, "units": 4}]))
        self.assertEqual(stored["net"], 8.5)  # 15 % fallback for items
        self.assertFalse(stored["netExact"])

    def fees_on(self):
        self.ledger.set_fees({"fees": [{"id": "e", "name": "Eldorado", "items": 0.1, "currency": 0.1}]})

    def owed(self, person):
        return next(r["earned"] for r in self.ledger.summary() if r["person"] == person["id"])

    def shared(self, order_id="o1", placed="2026-11-01T10:00:00Z"):
        self.ledger.put_order(order_id, order(total=12.0, quantity=10, placed=placed, shares=[
            {"person": self.ann["id"], "units": 5}, {"person": self.bob["id"], "units": 5}]))

    def test_one_person_counted_at_what_the_buyer_paid(self):
        self.fees_on()
        self.shared()
        self.ledger.set_order_each("o1", {"each": 1.0})
        self.assertEqual((self.owed(self.ann), self.owed(self.bob)), (4.5, 4.5))
        self.ledger.set_order_skip("o1", {"person": self.ann["id"], "skip": True})
        self.assertEqual((self.owed(self.ann), self.owed(self.bob)), (5.4, 4.5))   # $6 less 10%, Bob's stays
        self.assertEqual(Ledger(self.path).snapshot()["orders"]["o1"]["skip"], [self.ann["id"]])
        self.ledger.set_order_each("o1", {"each": None})    # no price of yours: nothing left to leave out
        saved = self.ledger.snapshot()["orders"]["o1"]
        self.assertTrue("sale" not in saved and "skip" not in saved)
        self.assertEqual(self.owed(self.ann), 5.4)

    def test_a_person_always_at_the_sale_price_from_now_on(self):
        self.fees_on()
        for name, day in (("old", 1), ("new", 3), ("later", 5)):
            self.shared(name, f"2026-11-0{day}T10:00:00Z")
            self.ledger.set_order_each(name, {"each": 1.0})
        ann = self.ann["id"]
        self.ledger.update_person(ann, {"salePrice": True}, now=parse_moment("2026-11-02T00:00:00Z"))
        self.ledger.update_person(ann, {"salePrice": True, "note": "x"}, now=parse_moment("2026-11-02T01:00:00Z"))
        self.ledger.update_person(ann, {"salePrice": False}, now=parse_moment("2026-11-04T00:00:00Z"))
        skips = lambda: {k: o.get("skip", []) for k, o in self.ledger.snapshot()["orders"].items()}
        self.assertEqual(skips(), {"old": [], "new": [ann], "later": []})
        self.assertEqual(len(self.ledger.snapshot()["people"][0]["saleLog"]), 2)
        self.ledger.set_order_skip("new", {"person": ann, "skip": False})       # the order comes first
        self.ledger.set_order_skip("old", {"person": ann, "skip": True})
        self.assertEqual(skips(), {"old": [ann], "new": [], "later": []})
        self.ledger.set_order_skip("new", {"person": ann, "skip": None})
        self.assertEqual(skips()["new"], [ann])

    def test_the_offers_price_is_left_out_too(self):
        self.fees_on()
        self.ledger.set_offer_each("gun", {"each": 1.1}, now=parse_moment("2026-10-01T00:00:00Z"))
        self.ledger.put_order("o1", {**order(total=12.0, quantity=10, shares=[
            {"person": self.ann["id"], "units": 10}]), "offer": "gun"})
        self.ledger.set_order_each("o1", {"each": 1.0})
        self.ledger.set_order_skip("o1", {"person": self.ann["id"], "skip": True})
        self.assertEqual(self.owed(self.ann), 10.8)

    def test_a_settled_order_keeps_who_was_left_out(self):
        self.fees_on()
        self.shared()
        self.ledger.set_order_each("o1", {"each": 1.0})
        self.ledger.set_order_skip("o1", {"person": self.ann["id"], "skip": True})
        self.ledger.add_payment({"person": self.ann["id"], "amount": 5.4, "date": "2026-11-02",
                                 "from": "2026-11-01", "until": "2026-11-01"})
        self.ledger.set_order_skip("o1", {"person": self.ann["id"], "skip": False})
        self.ledger.set_order_each("o1", {"each": 0.5})
        self.assertEqual((self.owed(self.ann), self.owed(self.bob)), (5.4, 4.5))
        self.shared()       # saved over, like a changed split
        self.assertEqual((self.owed(self.ann), self.owed(self.bob)), (5.4, 4.5))

    def test_bad_exclusions(self):
        for body in ({"person": self.ann["id"], "skip": 1}, {"skip": True}):
            with self.assertRaises(ValueError):
                self.ledger.set_order_skip("o1", body)
        with self.assertRaises(NotFound):
            self.ledger.set_order_skip("o1", {"person": "ghost", "skip": True})
        with self.assertRaises(ValueError):
            self.ledger.update_person(self.ann["id"], {"salePrice": "yes"})

    def test_part_of_a_unit(self):
        a, b = self.ann["id"], self.bob["id"]
        # A one-unit custom order split 70/30, given as decimals the way the percent box sends them.
        stored, _ = self.ledger.put_order("o1", order(total=10.0, quantity=1,
                                                      shares=[{"person": a, "units": 0.7}, {"person": b, "units": 0.3}]))
        self.assertEqual([s["units"] for s in stored["shares"]], [0.7, 0.3])
        # 0.1 + 0.2 + 0.7 adds up a hair over 1 in floats; it must still fit a one-unit order.
        self.ledger.put_order("o4", order(quantity=1, shares=[{"person": a, "units": 0.1}, {"person": b, "units": 0.2},
                                                              {"person": self.ledger.add_person("Cy")[0]["id"], "units": 0.7}]))
        self.ledger.put_order("o4", order(shares=[]))
        # Long tails are cut to six places.
        self.ledger.put_order("o2", order(quantity=1, shares=[{"person": a, "units": 1 / 3}, {"person": b, "units": 2 / 3}]))
        self.assertEqual([s["units"] for s in self.ledger.snapshot()["orders"]["o2"]["shares"]], [0.333333, 0.666667])
        whole, _ = self.ledger.put_order("o3", order(shares=[{"person": a, "units": 2.0}]))
        self.assertIsInstance(whole["shares"][0]["units"], int)
        rows = {r["person"]: r for r in self.ledger.summary()}
        self.assertEqual(rows[a]["earned"], round(8.5 * 0.7 + 8.5 / 3 + 8.5 * 2 / 4, 2))
        self.assertEqual(rows[b]["units"], 0.966667)
        self.assertEqual(rows[a]["units"], 3.033333)
        # A saved ledger with split units loads back without anything set aside as damaged.
        again = Ledger(self.path)
        self.assertEqual(again.snapshot()["orders"]["o1"]["shares"][1]["units"], 0.3)
        self.assertFalse([f for f in os.listdir(self.dir.name) if ".bad-" in f])

    def test_empty_shares_delete_the_order(self):
        self.ledger.put_order("o1", order(shares=[{"person": self.ann["id"], "units": 1}]))
        result, _ = self.ledger.put_order("o1", order(shares=[]))
        self.assertIsNone(result)
        self.assertEqual(self.ledger.snapshot()["orders"], {})

    def test_payment_validation_and_delete(self):
        with self.assertRaises(ValueError):
            self.ledger.add_payment({"person": self.ann["id"], "amount": 0, "date": "2026-11-01"})
        with self.assertRaises(ValueError):
            self.ledger.add_payment({"person": self.ann["id"], "amount": 5, "date": "1/11/2026"})
        with self.assertRaises(ValueError):
            self.ledger.add_payment({"person": "ghost", "amount": 5, "date": "2026-11-01"})
        payment, _ = self.ledger.add_payment({"person": self.ann["id"], "amount": -2.5, "date": "2026-11-01"})
        self.assertNotIn("from", payment)
        self.ledger.delete_payment(payment["id"])
        with self.assertRaises(NotFound):
            self.ledger.delete_payment(payment["id"])

    def test_settlement_keeps_its_days(self):
        base = {"person": self.ann["id"], "amount": 12.5, "date": "2026-11-16"}
        for bad in ({"from": "2026-11-01"}, {"from": "2026-11-15", "until": "2026-11-01"}, {"from": "1/11/2026", "until": "2026-11-15"}):
            with self.assertRaises(ValueError):
                self.ledger.add_payment({**base, **bad})
        payment, _ = self.ledger.add_payment({**base, "from": "2026-11-01", "until": "2026-11-15"})
        self.assertEqual((payment["from"], payment["until"]), ("2026-11-01", "2026-11-15"))
        self.assertEqual(self.ledger.snapshot()["payments"][-1]["until"], "2026-11-15")
        self.ledger.delete_payment(payment["id"])
        with self.assertRaises(NotFound):
            self.ledger.delete_payment(payment["id"])

    def test_summary_math(self):
        a, b = self.ann["id"], self.bob["id"]
        self.ledger.put_order("o1", order(total=20.0, quantity=4, shares=[{"person": a, "units": 3},
                                                                          {"person": b, "units": 1}]))
        self.ledger.put_order("o2", order(total=100.0, quantity=1, category="Currency",
                                          shares=[{"person": a, "units": 1}]))
        self.ledger.add_payment({"person": a, "amount": 50, "date": "2026-11-02", "note": "cash"})
        rows = {row["person"]: row for row in self.ledger.summary()}
        # o1 net 17.00 (15 %), o2 net 95.00 (5 %)
        self.assertEqual(rows[a], {"person": a, "units": 4, "earned": 107.75, "paid": 50.0, "balance": 57.75,
                                   "orders": 2})
        self.assertEqual(rows[b]["earned"], 4.25)
        self.assertEqual(rows[b]["balance"], 4.25)

    def test_csv_exact_match_vs_estimate(self):
        a = self.ann["id"]
        self.ledger.put_order("exact", order(total=10.0, shares=[{"person": a, "units": 1}]))
        self.ledger.put_order("twins1", order(total=7.0, placed="2026-11-02T10:00:00Z",
                                              shares=[{"person": a, "units": 1}]))
        self.ledger.put_order("late", order(total=12.0, placed="2026-10-01T10:00:00Z",
                                            shares=[{"person": a, "units": 1}]))
        self.ledger.put_order("coins", order(total=50.0, category="Currency", shares=[{"person": a, "units": 1}]))
        csv_text = CSV_HEAD + "\n".join([
            "2026-11-03 08:00:00,Items,10.00,1.60,8.40,Items",
            "2026-11-04 08:00:00,Items,7.00,1.00,6.00,Items",
            "2026-11-05 08:00:00,Items,7.00,1.00,6.00,Items",     # two lines for one order: ambiguous
            "2026-11-05 08:00:00,Items,12.00,2.00,10.00,Items",   # 35 days after placed: too late
            "2026-11-02 08:00:00,Coins,50.00,2.00,48.00,Currency",
        ]) + "\n"
        before = self.ledger.revision
        self.assertTrue(self.ledger.reconcile(csv_text))
        orders = self.ledger.snapshot()["orders"]
        self.assertEqual((orders["exact"]["net"], orders["exact"]["netExact"]), (8.4, True))
        self.assertEqual((orders["coins"]["net"], orders["coins"]["netExact"]), (48.0, True))
        rate = (1.6 + 1.0 + 1.0 + 2.0) / (10 + 7 + 7 + 12)
        self.assertEqual(orders["twins1"]["net"], round(7.0 * (1 - rate), 2))
        self.assertFalse(orders["twins1"]["netExact"])
        self.assertFalse(orders["late"]["netExact"])
        self.assertEqual(self.ledger.revision, before + 1)
        # A second run changes nothing, and the used line is not handed to a later twin.
        self.assertFalse(self.ledger.reconcile(csv_text))
        # Re-saving shares keeps the exact net.
        stored, _ = self.ledger.put_order("exact", order(total=10.0, shares=[{"person": a, "units": 2}]))
        self.assertTrue(stored["netExact"])

    def test_sync_asks_for_45_days(self):
        asked = []
        self.ledger.sync(lambda since, until: asked.append((since, until)) or CSV_HEAD,
                         now=datetime(2026, 11, 10, tzinfo=timezone.utc))
        self.assertEqual((asked[0][1] - asked[0][0]).days, 45)

    def test_saved_atomically_and_reloaded(self):
        self.assertFalse(os.path.exists(self.path + ".new"))
        with open(self.path, encoding="utf-8") as file:
            self.assertEqual(json.load(file)["revision"], 2)
        again = Ledger(self.path)
        self.assertEqual([p["name"] for p in again.snapshot()["people"]], ["Ann", "Bob"])
        self.assertEqual(set(again.snapshot()), {"revision", "people", "orders", "payments", "summary", "feeRates", "costs", "buyers", "feesOn", "fees", "orderEach", "offerEach", "offerEachLog", "orderSkip"})

    def test_missing_shares_is_refused(self):
        self.ledger.put_order("o1", order(shares=[{"person": self.ann["id"], "units": 1}]))
        body = order()
        del body["shares"]
        with self.assertRaises(ValueError):
            self.ledger.put_order("o1", body)
        with self.assertRaises(ValueError):
            self.ledger.put_order("o1", {})
        self.assertIn("o1", self.ledger.snapshot()["orders"])

    def test_stale_edit_is_refused(self):
        a, b = self.ann["id"], self.bob["id"]
        stored, _ = self.ledger.put_order("o1", order(shares=[{"person": a, "units": 1}]), expect=0)
        seen = stored["changed"]
        # Another PC saves first; this PC's save, based on what it saw, must not overwrite it.
        self.ledger.put_order("o1", order(shares=[{"person": b, "units": 2}]), expect=seen)
        with self.assertRaises(Conflict):
            self.ledger.put_order("o1", order(shares=[{"person": a, "units": 4}]), expect=seen)
        with self.assertRaises(Conflict):
            self.ledger.put_order("o1", order(shares=[]), expect=seen)
        self.assertEqual(self.ledger.snapshot()["orders"]["o1"]["shares"], [{"person": b, "units": 2}])
        with self.assertRaises(Conflict):
            self.ledger.put_order("o2", order(shares=[{"person": a, "units": 1}]), expect=5)  # it isn't there
        # Without If-Match the write goes through, as before.
        self.ledger.put_order("o1", order(shares=[{"person": a, "units": 4}]))
        person = self.ledger.snapshot()["people"][0]
        self.ledger.update_person(a, {"note": "x"}, expect=person["changed"])
        with self.assertRaises(Conflict):
            self.ledger.update_person(a, {"note": "y"}, expect=person["changed"])

    def test_sync_does_not_count_as_a_change(self):
        stored, _ = self.ledger.put_order("o1", order(total=10.0, shares=[{"person": self.ann["id"], "units": 1}]))
        self.assertTrue(self.ledger.reconcile(CSV_HEAD + "2026-11-03 08:00:00,Items,10.00,1.00,9.00,Items\n"))
        self.ledger.put_order("o1", order(total=10.0, shares=[{"person": self.ann["id"], "units": 2}]),
                              expect=stored["changed"])

    def test_number_limits(self):
        a = self.ann["id"]
        for amount in (10 ** 400, 1e308, -2e9, float("inf")):
            with self.assertRaises(ValueError, msg=amount):
                self.ledger.add_payment({"person": a, "amount": amount, "date": "2026-11-02"})
        with self.assertRaises(ValueError):
            self.ledger.put_order("o1", order(quantity=10 ** 400, shares=[{"person": a, "units": 1}]))
        with self.assertRaises(ValueError):
            self.ledger.put_order("o1", order(total=1e300, shares=[{"person": a, "units": 1}]))
        with self.assertRaises(ValueError):
            self.ledger.put_order("o1", order(shares=[{"person": a, "units": 10 ** 400}]))

    def test_duplicate_names(self):
        with self.assertRaises(ValueError):
            self.ledger.add_person("ann", "")
        with self.assertRaises(ValueError):
            self.ledger.update_person(self.bob["id"], {"name": "ANN"})
        self.ledger.update_person(self.ann["id"], {"name": "Ann"})  # renaming to itself is fine

    def test_costs_and_buyer_notes(self):
        stored, _ = self.ledger.set_cost("offer-1", {"cost": 0.25, "title": "Seeds"})
        self.assertEqual(stored["cost"], 0.25)
        self.ledger.set_buyer_note("NightOwl_77", {"note": "  Big orders, pays fast  "})
        snap = Ledger(self.path).snapshot()   # survives a reload
        self.assertEqual(snap["costs"]["offer-1"]["cost"], 0.25)
        self.assertEqual(snap["buyers"]["nightowl_77"], {"name": "NightOwl_77", "note": "Big orders, pays fast",
                                                         "changed": snap["buyers"]["nightowl_77"]["changed"]})
        self.assertIn("Items", snap["feeRates"])
        for bad in ({"cost": -1}, {"cost": "cheap"}, {"cost": True}, {"cost": 1e12}):
            with self.assertRaises(ValueError):
                self.ledger.set_cost("offer-1", bad)
        with self.assertRaises(ValueError):
            self.ledger.set_buyer_note("x", {"note": "n" * 301})
        self.ledger.set_cost("offer-1", {"cost": None})
        self.ledger.set_buyer_note("nightowl_77", {"note": ""})   # any case finds the same buyer
        snap = self.ledger.snapshot()
        self.assertEqual((snap["costs"], snap["buyers"]), ({}, {}))

    def test_damaged_cost_or_note_is_left_out(self):
        self.ledger.set_cost("good", {"cost": 1})
        with open(self.path, encoding="utf-8") as file:
            data = json.load(file)
        data["costs"]["bad"] = {"cost": "x"}
        data["buyers"] = {"a": {"name": "A"}}
        with open(self.path, "w", encoding="utf-8") as file:
            json.dump(data, file)
        snap = Ledger(self.path).snapshot()
        self.assertEqual((list(snap["costs"]), snap["buyers"]), (["good"], {}))

    def test_damaged_record_is_left_out(self):
        with open(self.path, encoding="utf-8") as file:
            data = json.load(file)
        data["orders"] = {"good": {"quantity": 1, "net": 1.0, "shares": [{"person": self.ann["id"], "units": 1}]},
                          "bad": {"quantity": 1, "shares": [{"units": 1}]}}
        data["payments"] = [{"id": "p1", "person": self.ann["id"], "amount": "lots"}]
        with open(self.path, "w", encoding="utf-8") as file:
            json.dump(data, file)
        again = Ledger(self.path)
        snap = again.snapshot()
        self.assertEqual(list(snap["orders"]), ["good"])
        self.assertEqual(snap["payments"], [])
        self.assertEqual(snap["summary"][0]["earned"], 1.0)
        self.assertTrue(any(name.startswith("ledger.json.bad-") for name in os.listdir(self.dir.name)))

    def test_unreadable_file_is_not_replaced(self):
        os.remove(self.path)
        os.mkdir(self.path)  # opening a directory raises an OSError that isn't damage
        with self.assertRaises(OSError):
            Ledger(self.path)
        self.assertTrue(os.path.isdir(self.path))

    def test_broken_json_is_moved_aside(self):
        with open(self.path, "w", encoding="utf-8") as file:
            file.write("{broken")
        again = Ledger(self.path)
        self.assertEqual(again.snapshot()["people"], [])
        self.assertTrue(any(name.startswith("ledger.json.bad-") for name in os.listdir(self.dir.name)))

    def test_fee_rates_fallback(self):
        rates = fee_rates(parse_sales(CSV_HEAD + "2026-11-03 08:00:00,Items,100.00,15.20,84.80,Items\n"))
        self.assertAlmostEqual(rates["Items"], 0.152)
        self.assertEqual(rates["Currency"], 0.05)


FEES = [{"id": "eldorado", "name": "Eldorado", "items": 0.15, "currency": 0.10},
        {"id": "withdraw", "name": "Withdrawal", "items": 0.02, "currency": 0.02},
        {"id": "manage", "name": "Management", "items": 0.05, "currency": 0.05}]


class FeeTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "ledger.json")
        self.ledger = Ledger(self.path)
        self.ann = self.ledger.add_person("Ann", "")[0]["id"]

    def tearDown(self):
        self.dir.cleanup()

    def put(self, order_id, total=100.0, quantity=4, offer="of1", **extra):
        body = order(total=total, quantity=quantity, shares=[{"person": self.ann, "units": quantity}])
        body.update(offer=offer, **extra)
        return self.ledger.put_order(order_id, body)[0]

    def stored(self, order_id):
        return self.ledger.snapshot()["orders"][order_id]

    def test_old_rule_until_fees_are_saved(self):
        self.put("o1")
        o = self.stored("o1")
        self.assertEqual(o["pay"], 85.0)   # net after the 15 % fallback, as before
        self.assertEqual(o["cuts"][0]["amount"], 15.0)

    def test_every_fee_on_every_order_from_the_same_base(self):
        self.put("o1")
        self.put("c1", category="Currency")
        self.put("r1", offer="req-offer", request=True)
        self.ledger.set_fees({"fees": FEES})
        o = self.stored("o1")
        self.assertEqual([c["amount"] for c in o["cuts"]], [15.0, 2.0, 5.0])
        self.assertEqual(o["pay"], 78.0)
        self.assertEqual(self.stored("c1")["pay"], 83.0)   # 10 % Eldorado on currency
        self.assertEqual(self.stored("r1")["pay"], 78.0)
        self.assertEqual(self.ledger.summary()[0]["earned"], 239.0)

    def test_price_per_unit_for_one_order(self):
        self.ledger.set_fees({"fees": FEES})
        # 10 guns sold at 1.20 each, counted at 1.10 each.
        self.put("o1", total=12.0, quantity=10)
        self.ledger.set_order_each("o1", {"each": 1.1})
        o = self.stored("o1")
        self.assertEqual((o["base"], o["pay"]), (11.0, 8.58))
        self.ledger.set_order_each("o1", {"each": None})
        self.assertEqual(self.stored("o1")["pay"], 9.36)
        for bad in (0, -1, "x"):
            with self.assertRaises(ValueError):
                self.ledger.set_order_each("o1", {"each": bad})

    def gun(self, order_id, placed, **extra):
        self.put(order_id, **{"total": 12.0, "quantity": 10, "offer": "gun", "placed": placed, **extra})

    def price(self, each, when, **extra):
        self.ledger.set_offer_each("gun", {"each": each, **extra}, now=parse_moment(when))

    def bases(self, *ids):
        return [self.stored(i)["base"] for i in ids]

    def test_offer_price_counts_from_the_day_it_is_set(self):
        self.ledger.set_fees({"fees": FEES})
        self.gun("o1", "2026-11-01T10:00:00Z")
        self.price(1.1, "2026-11-02T10:00:00Z")
        self.gun("o2", "2026-11-03T10:00:00Z")
        self.gun("other", "2026-11-03T10:00:00Z", offer="other")
        self.assertEqual(self.bases("o1", "o2", "other"), [12.0, 11.0, 12.0])
        self.price(1.0, "2026-11-04T10:00:00Z")
        self.gun("o3", "2026-11-04T10:00:00Z")               # the very moment counts as new
        self.gun("late", "2026-11-03T12:00:00Z")             # assigned after the change, placed before it
        self.gun("zone", "2026-11-04T13:00:00+03:30")        # 09:30 UTC, still before the change
        self.assertEqual(self.bases("o1", "o2", "o3", "late", "zone"), [12.0, 11.0, 10.0, 11.0, 11.0])
        self.price(None, "2026-11-05T10:00:00Z")             # cleared: the sale price again, from now on
        self.gun("o4", "2026-11-06T10:00:00Z")
        self.assertEqual(self.bases("o1", "o2", "o3", "o4"), [12.0, 11.0, 10.0, 12.0])
        self.ledger.set_order_each("o2", {"each": 0.9})      # the order's own price wins
        self.assertEqual(self.bases("o2"), [9.0])
        self.ledger = Ledger(self.path)                      # kept over a restart
        self.assertEqual(self.bases("o1", "o2", "o3", "o4"), [12.0, 9.0, 10.0, 12.0])
        with self.assertRaises(ValueError):
            self.ledger.set_offer_each("gun", {"each": 0})

    def test_offer_price_from_before_the_history(self):
        self.ledger.set_fees({"fees": FEES})
        self.gun("o1", "2026-11-01T10:00:00Z")
        self.gun("o2", "2026-11-01T10:00:00Z", offer="")     # an older order the desktop knows the offer of
        data = json.load(open(self.path, encoding="utf-8"))
        data["offerEach"] = {"gun": 1.1}                     # saved by 1.30: it counted for every order
        del data["offerEachLog"]
        json.dump(data, open(self.path, "w", encoding="utf-8"))
        self.ledger = Ledger(self.path)
        self.assertEqual(self.bases("o1"), [11.0])
        self.price(1.1, "2026-11-02T10:00:00Z")              # the same price again changes nothing
        self.assertEqual(self.ledger.snapshot()["offerEachLog"], {})
        self.price(1.0, "2026-11-02T10:00:00Z", known={"o2": {"offer": "gun"}})
        self.gun("o3", "2026-11-03T10:00:00Z")
        self.assertEqual(self.bases("o1", "o2", "o3"), [11.0, 11.0, 10.0])

    def test_removed_settlement_goes_back_to_the_price_of_its_time(self):
        self.ledger.set_fees({"fees": FEES})
        self.price(1.1, "2026-11-01T00:00:00Z")
        self.gun("o1", "2026-11-02T10:00:00Z")
        payment = self.ledger.add_payment({"person": self.ann, "amount": 8.58, "date": "2026-11-03",
                                           "from": "2026-11-02", "until": "2026-11-02", "tz": 0})[0]
        self.price(1.0, "2026-11-04T00:00:00Z")
        self.ledger.delete_payment(payment["id"])
        self.assertEqual(self.bases("o1"), [11.0])

    def test_settled_orders_keep_their_numbers(self):
        self.put("o1", placed="2026-11-01T22:00:00Z")   # 2 Nov in Tehran (+3:30)
        self.put("o2", placed="2026-11-05T10:00:00Z")
        self.ledger.add_payment({"person": self.ann, "amount": 85, "date": "2026-11-03",
                                 "from": "2026-11-02", "until": "2026-11-02", "tz": 210})
        self.ledger.set_fees({"fees": FEES})
        self.assertEqual(self.stored("o1")["pay"], 85.0)    # settled under the old rule
        self.assertEqual(self.stored("o2")["pay"], 78.0)    # follows the fees
        self.ledger.set_fees({"fees": FEES[:1]})
        self.assertEqual(self.stored("o1")["pay"], 85.0)
        self.assertEqual(self.stored("o2")["pay"], 85.0)
        payment = self.ledger.snapshot()["payments"][0]
        self.ledger.delete_payment(payment["id"])
        self.assertEqual(self.stored("o1")["pay"], 85.0)    # now the Eldorado fee alone

    def test_migration_uses_the_tz_sent_with_fees(self):
        self.put("o1", placed="2026-11-01T22:00:00Z")
        # A settlement made before this version: no tz kept with it.
        data = json.load(open(self.path, encoding="utf-8"))
        data["payments"].append({"id": "old1", "person": self.ann, "amount": 85, "date": "2026-11-03",
                                 "note": "", "from": "2026-11-02", "until": "2026-11-02"})
        json.dump(data, open(self.path, "w", encoding="utf-8"))
        again = Ledger(self.path)
        again.set_fees({"fees": FEES, "tz": 210})
        self.assertTrue(again.snapshot()["orders"]["o1"]["frozen"])

    def test_fee_validation(self):
        for bad in ([{"id": "a", "name": "A", "items": 1.0, "currency": 0}],
                    [{"id": "a", "name": "A", "items": 0.1, "currency": 0}, {"id": "a", "name": "B", "items": 0, "currency": 0}],
                    [{"id": "a b", "name": "A", "items": 0, "currency": 0}],
                    [{"id": "a", "name": "A", "items": 0.6, "currency": 0}, {"id": "b", "name": "B", "items": 0.4, "currency": 0}]):
            with self.assertRaises(ValueError):
                self.ledger.set_fees({"fees": bad})

    def test_old_rule_settlement_still_follows_the_exact_net(self):
        self.put("o1", placed="2026-11-01T10:00:00Z")
        self.ledger.add_payment({"person": self.ann, "amount": 85, "date": "2026-11-03",
                                 "from": "2026-11-01", "until": "2026-11-01", "tz": 0})
        self.assertNotIn("frozen", self.stored("o1"))
        self.ledger.reconcile(CSV_HEAD + "2026-11-03 08:00:00,Items,100.00,12.00,88.00,Items\n")
        self.assertEqual(self.stored("o1")["pay"], 88.0)
        self.assertEqual(self.ledger.summary()[0]["balance"], 3.0)

    def test_known_orders_get_their_offer(self):
        self.put("o1", offer="")
        self.ledger.set_fees({"fees": FEES, "known": {"o1": {"offer": "of7", "request": False}}})
        self.assertEqual(self.stored("o1")["offer"], "of7")


if __name__ == "__main__":
    unittest.main()
