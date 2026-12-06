import json
import os
import tempfile
import unittest

from sellerdesk.market import MarketError, Offer
from sellerdesk.requests import (RequestDesk, budget_of, clean_settings, coins_of, default_settings, delivery_for,
                                 item_name, level_price, level_steps, match_items, quote, rule_reason, verdict)


def offer(oid, title, price, quantity=10, state="Active"):
    return Offer(id=oid, title=title, price=price, quantity=quantity, state=state, game_id="319", category="CustomItem")


OFFERS = [
    offer("snap", "Snap Hook x1 | ARC Raiders Quick Use | Fast Delivery", 0.36, 20),
    offer("anvil", "Anvil IV x1 | ARC Raiders Weapons | Fast Delivery", 0.54, 12),
    offer("tempest", "Tempest IV x1 | ARC Raiders Weapons", 1.10, 30),
    offer("seeds", "100x Seeds | ARC Raiders", 0.50, 50),
]


def request(category, fields, rid="r1", **extra):
    row = {"id": rid, "category": category, "fields": fields, "buyer": "amy", "text": "", "platform": "",
           "state": "Active", "mine": {}, "spam": False, "blocked": False}
    row.update(extra)
    return row


class Parsing(unittest.TestCase):
    def test_item_name(self):
        self.assertEqual(item_name("Snap Hook x1 | ARC Raiders Quick Use | Fast Delivery"), "Snap Hook")
        self.assertEqual(item_name("Looting Mk. 3 (Survivor) Augment x1 | ARC"), "Looting Mk. 3 Survivor Augment")

    def test_match_items_reads_counts(self):
        found, maybe = match_items("10 SnapHook less than 3", OFFERS)
        self.assertEqual([(f["offer"], f["count"]) for f in found], [("snap", 10)])
        found, _ = match_items("12 Tempest IV Best attachment", OFFERS)
        self.assertEqual([(f["offer"], f["count"]) for f in found], [("tempest", 12)])
        found, _ = match_items("snap hooks x5", OFFERS)
        self.assertEqual(found[0]["count"], 5)

    def test_tier_missing_is_a_near_miss(self):
        found, maybe = match_items("25 Anvils", OFFERS)
        self.assertEqual(found, [])
        self.assertEqual(maybe, ["Anvil IV"])

    def test_bundle_price_is_per_item(self):
        found, _ = match_items("300 seeds", OFFERS)
        self.assertEqual(found[0]["each"], 0.005)
        self.assertEqual(found[0]["stock"], 5000)

    def test_budget_and_coins(self):
        self.assertEqual(budget_of("10 SnapHook less than 3"), 3)
        self.assertEqual(budget_of("need 4 snaphooks"), None)
        self.assertEqual(budget_of("100 herbal 1$ = good review"), 1)
        self.assertEqual(coins_of("I need 1 mil coins"), 1_000_000)
        self.assertEqual(coins_of("500k"), 500_000)
        self.assertEqual(coins_of("1,000,000 coins please"), 1_000_000)
        self.assertIsNone(coins_of("10 turbine"))

    def test_level_price(self):
        bands = [{"upTo": 20, "each": 0.02}, {"upTo": 75, "each": 0.04}]
        self.assertAlmostEqual(level_price(bands, 1, 75), 19 * 0.02 + 55 * 0.04)
        self.assertIsNone(level_price(bands, 70, 80))   # level 76+ has no price
        self.assertIsNone(level_price([], 1, 10))


class Quotes(unittest.TestCase):
    def setUp(self):
        self.settings = clean_settings({"minPrice": 0.5, "categories": {
            "Power Leveling": {"bands": [{"upTo": 75, "each": 0.0324}]},
            "Coins Farm": {"perMillion": 2.5},
        }})

    def test_levels(self):
        q = quote(request("Power Leveling", [["Current level", "1"], ["Desired level", "75"], ["Platform", "PC"]]),
                  self.settings, OFFERS)
        self.assertEqual(q["price"], 2.4)
        self.assertTrue(q["sure"])

    def test_levels_without_price_waits_for_you(self):
        q = quote(request("Stash Upgrade", [["Current level", "1"], ["Desired level", "10"]]), self.settings, OFFERS)
        self.assertIsNone(q["price"])
        self.assertIn("Add them in Prices", q["why"])

    def test_coins(self):
        q = quote(request("Coins Farm", [["Request description", "I need 2M coins"]]), self.settings, OFFERS)
        self.assertEqual(q["price"], 5.0)

    def test_items_sure_only_when_plain(self):
        q = quote(request("Custom Request", [["Platform", "PC"], ["Request description", "12 Tempest IV"]]),
                  self.settings, OFFERS)
        self.assertEqual((q["price"], q["sure"]), (13.2, True))
        q = quote(request("Custom Request", [["Request description", "10 SnapHook less than 3"]]), self.settings, OFFERS)
        self.assertEqual(q["price"], 3.6)
        self.assertFalse(q["sure"])
        self.assertIn("under $3", q["why"])
        q = quote(request("Custom Request", [["Request description", "12 Tempest IV and 3 Ferro"]]), self.settings, OFFERS)
        self.assertFalse(q["sure"])   # "3 Ferro" isn't yours: a person checks
        q = quote(request("Custom Request", [["Request description", "40 tempest iv"]]), self.settings, OFFERS)
        self.assertFalse(q["sure"])
        self.assertIn("stock", q["why"])

    def test_min_price(self):
        q = quote(request("Custom Request", [["Request description", "1 snap hook"]]), self.settings, OFFERS)
        self.assertEqual(q["price"], 0.5)

    def test_review_kinds(self):
        q = quote(request("Trials", [["Request description", "do my trials"]]), self.settings, OFFERS)
        self.assertIsNone(q["price"])

    def test_delivery_fixed_or_by_job_size(self):
        levels = request("Power Leveling", [["Current level", "1"], ["Desired level", "75"]])
        small = request("Power Leveling", [["Current level", "1"], ["Desired level", "20"]])
        coins = request("Coins Farm", [["Request description", "I need 2M coins"]])
        settings = clean_settings({"delivery": "Hour1", "categories": self.settings["categories"]})
        self.assertEqual(quote(levels, settings, OFFERS)["delivery"], "Hour1")            # fixed: always yours
        settings = clean_settings({"deliveryMode": "auto"}, settings)
        self.assertEqual(quote(small, settings, OFFERS)["delivery"], "Hour1")             # one job
        self.assertEqual(quote(levels, settings, OFFERS)["delivery"], "Hour3")            # 74 levels = 3 jobs
        self.assertEqual(quote(coins, settings, OFFERS)["delivery"], "Hour2")             # 2M = 2 jobs
        settings["categories"]["Power Leveling"]["delivery"] = "Day1"                     # the kind's own time wins
        self.assertEqual(delivery_for("Power Leveling", settings, 3), "Day1")
        with self.assertRaises(ValueError):
            clean_settings({"deliveryMode": "fast"})


class Settings(unittest.TestCase):
    def test_refuses_bad_values(self):
        for bad in ({"mode": "on"}, {"delivery": "Hour4"}, {"minPrice": -1}, {"platforms": ["Switch"]},
                    {"categories": {"Power Leveling": {"bands": [{"upTo": 0, "each": 1}]}}},
                    {"categories": {"Power Leveling": {"auto": "yes"}}}, {"message": "x" * 600}):
            with self.assertRaises(ValueError, msg=bad):
                clean_settings(bad)

    def test_defaults_are_off(self):
        settings = default_settings()
        self.assertEqual(settings["mode"], "off")
        self.assertFalse(any(rule["auto"] for rule in settings["categories"].values()))


class FakeApi:
    def __init__(self):
        self.requests = {}
        self.writes = []
        self.offer_ids = {}

    def offers(self):
        return OFFERS

    def signed_read(self, path, query=None):
        if path.endswith("/received"):
            rows = [{"id": rid, "createdDate": r["createdDate"], "buyerUsername": "amy"}
                    for rid, r in self.requests.items()]
            size, start = int((query or {}).get("pageSize", 1000)), int((query or {}).get("cursorValue") or 0)
            more = start + size < len(rows)
            return {"results": rows[start:start + size], "nextPageCursor": str(start + size) if more else None}
        rid = path.rsplit("/", 1)[-1]
        if rid not in self.requests:
            raise MarketError("gone", 404)
        raw = dict(self.requests[rid])
        if rid in self.offer_ids:
            raw["offers"] = [{"id": self.offer_ids[rid], "pricing": {"pricePerUnit": {"amount": 2.4}},
                              "offerDetails": {"guaranteedDeliveryTime": "Minute20"}}]
            raw["sellerDetails"] = {"boostingRequestSellerState": "OfferPlaced"}
        return raw

    def signed_write(self, method, path, body=None):
        self.writes.append((method, path, body))
        if method == "POST":
            rid = body["details"]["boostingRequestId"]
            self.offer_ids[rid] = "o-" + rid
        if method == "DELETE":
            self.offer_ids = {k: v for k, v in self.offer_ids.items() if not path.startswith(f"/api/boostingOffers/{v}/")}
        return "{}"


def raw_request(category, values, state="Active"):
    return {"gameName": "Arc Raiders", "gameId": "319", "gameCategoryTitle": category, "state": state,
            "createdDate": "2099-01-01T00:00:00Z", "availableSellersCount": 770, "viewersCount": 5,
            "buyerInfo": {"user": {"username": "amy", "id": "b1"}, "userOrderInfo": {"ratingCount": 3}},
            "sellerDetails": {"boostingRequestSellerState": "WaitingForOffer"},
            "boostingRequestDetails": {"descriptionValues": [{"label": l, "value": v} for l, v in values]}}


class Desk(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "requests.json")
        self.api = FakeApi()
        self.desk = RequestDesk(self.api, self.path, clock=lambda: 4_070_908_800.0 + 60)  # 2099-01-01 + 1 min
        self.desk.set_settings({"categories": {"Power Leveling": {"auto": True, "bands": [{"upTo": 75, "each": 0.0324}]}},
                                "message": "Hi {buyer}, {price} in {delivery}."})
        self.api.requests["pl1"] = raw_request("Power Leveling", [("Current level", "1"), ("Desired level", "75"),
                                                                  ("Platform", "PC")])
        self.api.requests["spam"] = raw_request("Custom Request", [("Request description", "SnapBid automates your requests, snapbid.net")])

    def tearDown(self):
        self.dir.cleanup()

    def test_off_sends_nothing(self):
        self.desk.poll()
        self.assertEqual(self.api.writes, [])
        rows = {r["id"]: r for r in self.desk.snapshot()["requests"]}
        self.assertEqual(rows["pl1"]["quote"]["price"], 2.4)
        self.assertTrue(rows["spam"]["spam"])

    def test_simulate_marks_without_sending(self):
        self.desk.set_settings({"mode": "simulate"})
        self.desk.poll()
        self.assertEqual(self.api.writes, [])
        snap = self.desk.snapshot()
        self.assertEqual({r["id"]: r["mine"].get("by") for r in snap["requests"]}["pl1"], "simulate")
        self.assertEqual(snap["stats"]["simulated"], 1)

    def test_live_sends_once_with_the_site_body(self):
        self.desk.set_settings({"mode": "live"})
        self.desk.poll()
        self.desk.poll()
        self.assertEqual(len(self.api.writes), 1)
        method, path, body = self.api.writes[0]
        self.assertEqual((method, path), ("POST", "/api/boostingOffers"))
        self.assertEqual(list(body), ["details"])
        body = body["details"]
        self.assertEqual(body["boostingRequestId"], "pl1")
        self.assertEqual(body["pricing"]["pricePerUnit"], {"amount": 2.4, "currency": "USD"})
        self.assertEqual(body["guaranteedDeliveryTime"], "Minute20")
        self.assertEqual(body["message"], "Hi amy, $2.4 in 20 minutes.")
        row = {r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]
        self.assertEqual((row["mine"]["offerId"], row["mine"]["by"]), ("o-pl1", "auto"))

    def test_live_leaves_old_requests_for_you(self):
        # Back after downtime: page 1 still lists a request from days ago. It is read, never auto-sent.
        self.api.requests["pl1"]["createdDate"] = "2098-12-29T00:00:00Z"
        self.desk.set_settings({"mode": "live"})
        self.desk.poll()
        self.assertEqual(self.api.writes, [])
        row = {r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]
        self.assertEqual(row["quote"]["price"], 2.4)

    def test_a_gone_request_is_not_read_every_pass(self):
        reads = []
        real = self.api.signed_read
        def counting(path, query=None):
            if path.endswith("/ghost"):
                reads.append(path)
                raise MarketError("gone", 404)
            return real(path, query)
        self.api.signed_read = counting
        listed = self.api.signed_read
        def with_ghost(path, query=None):
            reply = listed(path, query)
            if path.endswith("/received"):
                reply["results"] = reply["results"] + [{"id": "ghost", "createdDate": "2099-01-01T00:00:00Z"}]
            return reply
        self.api.signed_read = with_ghost
        for _ in range(4):
            self.desk.poll()
        self.assertEqual(len(reads), 1)

    def test_absurd_levels_wait_for_you(self):
        for current, desired in (("inf", "75"), ("1e400", "2"), ("-99999999", "10"), ("1", "99999999")):
            q = quote(request("Power Leveling", [("Current level", current), ("Desired level", desired)]),
                      self.desk.data["settings"], [])
            self.assertIsNone(q["price"], (current, desired))
            self.assertFalse(q["sure"])

    def test_category_switch_and_platform_filter(self):
        self.desk.set_settings({"mode": "live", "platforms": ["PlayStation"]})
        self.desk.poll()
        self.assertEqual(self.api.writes, [])

    def test_manual_send_change_and_withdraw(self):
        self.desk.poll()
        self.desk.send("pl1", 3, "Hour1", "")
        self.desk.send("pl1", 2.8, "Hour1", "")
        self.assertEqual([w[0] for w in self.api.writes], ["POST", "PUT"])
        self.assertEqual(self.api.writes[1][1], "/api/boostingOffers/o-pl1/update")
        row = self.desk.withdraw("pl1")
        self.assertEqual(self.api.writes[2][:2], ("DELETE", "/api/boostingOffers/o-pl1/delete"))
        self.assertNotIn("offerId", row["mine"])
        with self.assertRaises(ValueError):
            self.desk.withdraw("pl1")
        with self.assertRaises(KeyError):
            self.desk.send("nope", 1)

    def test_bought_request_leaves_the_open_list(self):
        self.desk.poll()
        self.api.requests["pl1"]["state"] = "Bought"

        def refuse(method, path, body=None):
            raise MarketError("Eldorado said: Cannot perform this action on boosting request in state: Bought.", 400)

        self.api.signed_write = refuse
        with self.assertRaises(MarketError) as caught:
            self.desk.send("pl1", 3, "Hour1", "")
        self.assertIn("already bought", str(caught.exception))
        row = {r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]
        self.assertEqual(row["state"], "Bought")

    def test_other_refusals_pass_through(self):
        self.desk.poll()

        def refuse(method, path, body=None):
            raise MarketError("price too low", 400)

        self.api.signed_write = refuse
        with self.assertRaises(MarketError) as caught:
            self.desk.send("pl1", 3, "Hour1", "")
        self.assertEqual(str(caught.exception), "price too low")

    def test_old_open_requests_are_read_again(self):
        self.desk.poll()
        self.api.requests["pl1"]["state"] = "Bought"
        self.desk.clock = lambda: 4_070_908_800.0 + 7200        # two hours on: past the young window
        self.desk.poll()
        row = {r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]
        self.assertEqual(row["state"], "Bought")

    def test_skip_keeps_auto_away_and_survives_reload(self):
        self.desk.poll()
        self.desk.skip("pl1")
        row = {r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]
        self.assertTrue(row["skipped"])
        self.desk.set_settings({"mode": "live"})
        self.assertEqual(self.desk._decide(dict(row, mine={"state": ""})), None)
        self.desk.skip("pl1", False)
        self.assertEqual(self.desk._decide(dict(row, mine={"state": ""})), "send")
        self.desk.skip("pl1")
        again = RequestDesk(self.api, self.path, clock=lambda: 4_070_908_800.0 + 60)
        self.assertTrue({r["id"]: r for r in again.snapshot()["requests"]}["pl1"]["skipped"])
        self.desk.skip("pl1", False)
        self.assertFalse({r["id"]: r for r in self.desk.snapshot()["requests"]}["pl1"]["skipped"])

    def test_older_pages_are_read_too(self):
        for n in range(40):
            self.api.requests[f"old{n}"] = raw_request("Trials", [("Request description", f"trial {n}")])
        self.desk.set_settings({"mode": "live"})
        for _ in range(12):
            self.desk.poll()
        ids = {r["id"] for r in self.desk.snapshot()["requests"]}
        self.assertEqual(len(ids), 42)                          # page 1 holds 30; the rest come from the back read
        self.assertEqual(len([w for w in self.api.writes if w[0] == "POST"]), 1)   # only pl1, a new one, auto-sent

    def test_open_requests_outlive_the_closed_cap(self):
        now = self.desk.clock()
        rows = {f"c{n}": {"id": f"c{n}", "state": "Bought", "created": now - n} for n in range(400)}
        rows["open"] = {"id": "open", "state": "Active", "created": now - 50 * 3600}
        rows["week"] = {"id": "week", "state": "Active", "created": now - 8 * 24 * 3600}
        self.desk.data["requests"] = rows
        self.desk._trim()
        kept = self.desk.data["requests"]
        self.assertIn("open", kept)                             # two days old and open: still shown
        self.assertNotIn("week", kept)                          # past Eldorado's week
        self.assertEqual(len(kept), 301)
        self.assertIn("c399", self.desk.data["forgotten"])      # the back read won't read it again

    def test_saved_and_reloaded(self):
        self.desk.set_settings({"mode": "simulate"})
        self.desk.poll()
        again = RequestDesk(self.api, self.path, clock=lambda: 4_070_908_800.0 + 60)
        self.assertEqual(again.snapshot()["settings"]["mode"], "simulate")
        self.assertEqual(len(again.snapshot()["requests"]), 2)
        with open(self.path, encoding="utf-8") as file:
            self.assertIn("settings", json.load(file))


class Rules(unittest.TestCase):
    def setUp(self):
        self.settings = clean_settings({"mode": "live", "categories": {
            "Power Leveling": {"auto": True, "bands": [{"upTo": 20, "each": 0.02}, {"upTo": 75, "each": 0.04}]}}})

    def row(self, text="", **extra):
        fields = [["Current level", "1"], ["Desired level", "75"]] + ([["Request description", text]] if text else [])
        values = dict(text=text, created=1_000_000.0, buyerOrders=5, buyerScore=100.0)
        values.update(extra)
        r = request("Power Leveling", fields, rid=values.pop("rid", "r1"), **values)
        r["quote"] = quote(r, self.settings, OFFERS)
        return r

    def rules(self, **given):
        self.settings = clean_settings({"rules": given}, self.settings)

    def test_no_rules_skip_nothing(self):
        self.assertEqual(rule_reason(self.row("fast please"), self.settings), "")
        self.assertEqual(verdict(self.row(), self.settings), ("send", ""))

    def test_words(self):
        self.rules(skipWords=["Refund", "elo"])
        self.assertIn("refund", rule_reason(self.row("no refund pls"), self.settings))
        self.assertEqual(rule_reason(self.row("my elometer"), self.settings), "")      # whole words by default
        self.rules(wholeWords=False)
        self.assertIn("elo", rule_reason(self.row("my elometer"), self.settings))
        self.rules(skipWords=[], needWords=["ranked"])
        self.assertIn("must-have", rule_reason(self.row("casual"), self.settings))
        self.assertEqual(rule_reason(self.row("Ranked only"), self.settings), "")

    def test_buyer_rules_use_only_what_eldorado_gave(self):
        self.rules(skipSellers=True, minAccountDays=30, minReviews=3, minPositive=95, skipDisputed=True)
        self.assertEqual(rule_reason(self.row(), self.settings), "")   # no seller flag, no join date: not held against
        self.assertIn("seller", rule_reason(self.row(buyerSeller=True), self.settings))
        self.assertIn("2 days old", rule_reason(self.row(buyerSince=1_000_000.0 - 2 * 86400), self.settings))
        self.assertIn("1 reviews", rule_reason(self.row(buyerOrders=1), self.settings))
        self.assertIn("80% positive", rule_reason(self.row(buyerScore=80.0), self.settings))
        self.assertIn("disputed", rule_reason(self.row(buyerDisputes=0.1), self.settings))

    def test_max_price_and_repeat(self):
        self.rules(maxPrice=2)
        self.assertIn("over your highest price", rule_reason(self.row(), self.settings))
        self.rules(maxPrice=0, skipRepeat=True)
        first, again = self.row("same"), self.row("same", rid="r2", created=1_003_600.0)
        self.assertIn("same thing", rule_reason(again, self.settings, [first, again]))
        self.assertEqual(rule_reason(first, self.settings, [first, again]), "")       # the first one still goes

    def test_refuses_bad_rules(self):
        for bad in ({"minReviews": -1}, {"minPositive": 101}, {"skipWords": "refund"}, {"skipSellers": "yes"},
                    {"skipWords": [str(n) for n in range(51)]}):
            with self.assertRaises(ValueError):
                clean_settings({"rules": bad})

    def test_steps_show_how_the_price_was_made(self):
        self.assertEqual(level_steps([{"upTo": 20, "each": 0.02}, {"upTo": 75, "each": 0.04}], 1, 75),
                         ["1 → 20: 19 × $0.02 = $0.38", "20 → 75: 55 × $0.04 = $2.20"])
        q = self.row()["quote"]
        self.assertEqual(q["price"], 2.58)
        self.assertEqual(q["steps"][-1], "Delivery 20 minutes")


class TryAndHealth(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.api = FakeApi()
        self.desk = RequestDesk(self.api, os.path.join(self.dir.name, "r.json"), clock=lambda: 4_070_908_800.0 + 60)
        self.desk.set_settings({"categories": {"Power Leveling": {"auto": True, "bands": [{"upTo": 75, "each": 0.0324}]}}})
        self.api.requests["pl1"] = raw_request("Power Leveling", [("Current level", "1"), ("Desired level", "75")])
        seller = raw_request("Power Leveling", [("Current level", "1"), ("Desired level", "50")])
        seller["buyerInfo"] = {"user": {"username": "bob", "id": "b2", "isVerifiedSeller": True,
                                        "createdDate": "2098-12-31T00:00:00Z"}, "userOrderInfo": {"ratingCount": 3}}
        self.api.requests["pl2"] = seller

    def tearDown(self):
        self.dir.cleanup()

    def test_rules_keep_auto_away_in_live(self):
        self.desk.set_settings({"mode": "live", "rules": {"skipSellers": True}})
        self.desk.poll()
        sent = [w[2]["details"]["boostingRequestId"] for w in self.api.writes if w[0] == "POST"]
        self.assertEqual(sent, ["pl1"])
        rows = {r["id"]: r for r in self.desk.snapshot()["requests"]}
        self.assertEqual(rows["pl2"]["ruleSkip"], "The buyer is a verified seller.")
        self.assertTrue(rows["pl2"]["buyerSeller"])
        self.assertEqual(self.desk.snapshot()["stats"]["ruleSkipped"], 1)

    def test_try_sends_and_saves_nothing(self):
        self.desk.poll()
        before = json.dumps(self.desk.data["settings"], sort_keys=True)
        out = self.desk.trial({"rules": {"minAccountDays": 7}},
                              {"category": "Power Leveling", "current": "10", "desired": "30"})
        self.assertEqual(self.api.writes, [])
        self.assertEqual(json.dumps(self.desk.data["settings"], sort_keys=True), before)
        rows = {r["id"]: r for r in out["rows"]}
        self.assertEqual(rows["pl1"]["outcome"], "send")              # judged as if Live were on
        self.assertEqual(rows["pl2"]["outcome"], "rule")
        self.assertIn("1 days old", rows["pl2"]["why"])
        self.assertEqual(out["counts"], {"send": 1, "rule": 1, "you": 0})
        self.assertEqual(out["sample"]["price"], 1.0)                  # the default lowest price
        self.assertEqual(out["sample"]["steps"][:2], ["10 → 30: 20 × $0.0324 = $0.65", "Raised to your lowest price $1"])
        with self.assertRaises(ValueError):
            self.desk.trial({}, {"category": "Power Leveling", "current": "ten"})

    def test_health_and_speed(self):
        self.desk.set_settings({"mode": "live"})
        self.desk.pass_once()
        snap = self.desk.snapshot()
        self.assertEqual(snap["health"]["passes"], 1)
        self.assertEqual(snap["health"]["errors"], 0)
        self.assertEqual(snap["stats"]["seenAfter"], 60.0)            # read a minute after the buyer posted
        self.assertEqual(snap["stats"]["reaction"], 60.0)

        def broken(path, query=None):
            raise MarketError("down", 0)
        self.api.signed_read = broken
        self.desk.pass_once()
        self.assertEqual(self.desk.health()["errors"], 1)


NOW = 4_070_908_800.0 + 60


def with_offer(raw, rid, price, user, state, name="rival", reviews=10):
    raw = dict(raw, sellerDetails={"boostingRequestSellerState": state})
    raw["offers"] = [{"id": "o-" + rid + user, "userId": user, "pricePerUnitInUSD": {"amount": price},
                      "offerDetails": {"guaranteedDeliveryTime": "Hour1"},
                      "sellerInfo": {"user": {"id": user, "username": name}, "userOrderInfo": {"ratingCount": reviews}}}]
    return raw


class History(unittest.TestCase):
    """Stats and "Why am I losing?": your offers kept for 90 days, the winner told apart from yours."""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "requests.json")
        self.api = FakeApi()
        self.desk = RequestDesk(self.api, self.path, clock=lambda: NOW)
        self.desk.data["me"] = "me1"
        self.desk.set_settings({"categories": {"Power Leveling": {"bands": [{"upTo": 75, "each": 0.04}]}}})
        self.base = raw_request("Power Leveling", [("Current level", "1"), ("Desired level", "51"), ("Platform", "PC")])
        self.api.signed_read = self.read
        self.raw = {}

    def tearDown(self):
        self.dir.cleanup()

    def read(self, path, query=None):
        if path.endswith("/received"):
            return {"results": [{"id": rid, "createdDate": r["createdDate"]} for rid, r in self.raw.items()]}
        return self.raw[path.rsplit("/", 1)[-1]]

    def test_the_winner_is_not_your_offer(self):
        self.raw["a"] = with_offer(self.base, "a", 3.0, "me1", "OfferSubmitted", name="me")
        self.desk.poll()
        row = self.desk.data["requests"]["a"]
        self.assertEqual(row["mine"]["price"], 3.0)
        self.raw["a"] = with_offer(dict(self.base, state="Bought"), "a", 2.5, "rival1", "OfferLost", name="NightOwl")
        self.desk.data["requests"]["a"]["read"] = 0
        self.desk.poll()
        row = self.desk.data["requests"]["a"]
        self.assertEqual(row["mine"]["price"], 3.0)                    # yours, not the winner's
        self.assertEqual(row["mine"]["offerId"], "o-ame1")
        self.assertEqual((row["winner"]["price"], row["winner"]["seller"]), (2.5, "NightOwl"))
        entry = self.desk.history["offers"]["a"]
        self.assertEqual((entry["outcome"], entry["price"], entry["winner"]["price"]), ("lost", 3.0, 2.5))
        losing = self.desk.report(210)["periods"]["7"]["losing"]
        self.assertEqual((losing["won"], losing["lost"], losing["winRate"], losing["above"]), (0, 1, 0, 1))
        self.assertEqual(losing["over"], 20.0)
        self.assertEqual(losing["rivals"], [{"seller": "NightOwl", "wins": 1}])
        again = RequestDesk(self.api, self.path, clock=lambda: NOW)    # the history file survives a restart
        self.assertEqual(again.history["offers"]["a"]["outcome"], "lost")

    def test_lost_without_knowing_you(self):
        self.desk.data.pop("me")
        self.raw["b"] = with_offer(dict(self.base, state="Bought"), "b", 1.9, "rival1", "OfferLost")
        self.desk.poll()
        row = self.desk.data["requests"]["b"]
        self.assertIsNone(row["offer"])
        self.assertNotIn("offerId", row["mine"])
        self.assertEqual(row["winner"]["price"], 1.9)
        self.assertEqual(self.desk.snapshot()["stats"]["sent"], 0)

    def test_old_rows_are_unmixed_on_load(self):
        self.desk.data["requests"]["c"] = {"id": "c", "state": "Bought", "created": NOW,
                                          "mine": {"state": "OfferLost", "offerId": "x", "price": 2.87},
                                          "offer": {"id": "x", "price": 2.87, "delivery": "Hour8"}}
        self.desk._save()
        again = RequestDesk(self.api, self.path, clock=lambda: NOW)
        row = again.data["requests"]["c"]
        self.assertEqual(row["mine"], {"state": "OfferLost"})
        self.assertEqual(row["winner"]["price"], 2.87)

    def test_history_starts_from_kept_requests(self):
        self.desk.data["requests"]["g"] = {"id": "g", "state": "Bought", "created": NOW - 7200, "read": NOW - 3600,
                                          "category": "Power Leveling", "quote": {"price": 2.0},
                                          "mine": {"state": "OfferLost"}, "winner": {"price": 1.8, "seller": "NightOwl"}}
        self.desk.data["requests"]["h"] = {"id": "h", "state": "Bought", "created": NOW - 600, "quote": {},
                                          "mine": {"state": "OfferWon", "offerId": "o-h", "price": 2.5}}
        self.desk._save()
        again = RequestDesk(self.api, self.path, clock=lambda: NOW)
        self.assertEqual(again.history["offers"]["g"]["closed"], NOW - 3600)
        week = again.report(0)["periods"]["7"]
        self.assertEqual((week["seen"], week["won"], week["sold"]), (2, 1, 2.5))
        self.assertEqual((week["losing"]["won"], week["losing"]["lost"]), (1, 1))
        self.assertEqual(again.report(0)["lost"][0]["winner"]["seller"], "NightOwl")
        again._save_history()
        self.desk.data["requests"]["i"] = dict(self.desk.data["requests"]["h"], id="i")
        self.desk._save()
        third = RequestDesk(self.api, self.path, clock=lambda: NOW)       # seeded once, never again
        self.assertNotIn("i", third.history["offers"])

    def test_counts_for_today_and_won_sales(self):
        self.raw["d"] = with_offer(dict(self.base, state="Bought"), "d", 2.0, "me1", "OfferWon")
        self.raw["e"] = raw_request("Stash Upgrade", [("Current level", "1"), ("Desired level", "10")])
        self.raw["f"] = raw_request("Trials", [("Request description", "all trials")])
        self.desk.poll()
        today = self.desk.report(0)["periods"]["today"]
        self.assertEqual((today["seen"], today["noPrice"], today["review"]), (3, 1, 1))
        self.assertEqual((today["offers"], today["won"], today["sold"]), (1, 1, 2.0))
        self.assertEqual(today["byKind"][0]["kind"], "Power Leveling")
        snap = self.desk.snapshot(0)
        self.assertIn("report", snap)
        self.assertNotIn("report", self.desk.snapshot())


class Messages(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.api = FakeApi()
        self.desk = RequestDesk(self.api, os.path.join(self.dir.name, "r.json"), clock=lambda: NOW)
        self.desk.set_settings({"categories": {"Power Leveling": {"bands": [{"upTo": 75, "each": 0.04}]}},
                                "messages": ["A {nick} {from}-{to} {price}", "B {buyer}"]})
        for rid in ("m1", "m2", "m3"):
            self.api.requests[rid] = raw_request("Power Leveling", [("Current level", "1"), ("Desired level", "26")])
        self.desk.poll()

    def tearDown(self):
        self.dir.cleanup()

    def test_versions_take_turns(self):
        for rid in ("m1", "m2", "m3"):
            self.desk.send(rid, 1.5, "Hour1")
        said = [w[2]["details"]["message"] for w in self.api.writes]
        self.assertEqual(said, ["A amy 1-26 $1.5", "B amy", "A amy 1-26 $1.5"])

    def test_offer_only_sends_no_message(self):
        self.desk.set_settings({"offerOnly": True})
        self.desk.send("m1", 1.5, "Hour1")
        self.assertNotIn("message", self.api.writes[0][2]["details"])

    def test_one_message_from_an_older_app_replaces_the_first(self):
        settings = clean_settings({"message": "new"}, self.desk.data["settings"])
        self.assertEqual(settings["messages"], ["new", "B {buyer}"])
        self.assertEqual(settings["message"], "new")
        old = dict(default_settings(), message="kept")
        old.pop("messages")
        self.assertEqual(clean_settings({}, old)["messages"], ["kept"])

    def test_try_shows_the_message(self):
        out = self.desk.trial({}, {"category": "Power Leveling", "current": "1", "desired": "26"})
        self.assertEqual(out["sample"]["message"], "A buyer123 1-26 $1")


class TableAndMethods(unittest.TestCase):
    def test_a_pair_in_the_full_table_wins(self):
        settings = clean_settings({"categories": {"Power Leveling": {
            "bands": [{"upTo": 75, "each": 0.04}], "pairs": {"1-75": {"price": 2.2, "delivery": "Hour3"}}}}})
        q = quote(request("Power Leveling", [["Current level", "1"], ["Desired level", "75"]]), settings, [])
        self.assertEqual((q["price"], q["delivery"], q["sure"]), (2.2, "Hour3", True))
        q = quote(request("Power Leveling", [["Current level", "1"], ["Desired level", "74"]]), settings, [])
        self.assertEqual(q["price"], 2.92)                             # other pairs still use the ranges
        for bad in ({"75-1": {"price": 1}}, {"1-75": {"price": 0}}, {"1-75": {"price": 1, "delivery": "Week1"}}):
            with self.assertRaises(ValueError):
                clean_settings({"categories": {"Power Leveling": {"pairs": bad}}})

    def test_a_method_you_dont_serve_is_skipped(self):
        settings = clean_settings({"rules": {"skipMethods": ["Duo", "duo", " "]}})
        self.assertEqual(settings["rules"]["skipMethods"], ["Duo"])
        row = request("Power Leveling", [["Completion Method", "duo"]])
        self.assertEqual(rule_reason(row, settings), "You don't serve duo.")
        self.assertEqual(rule_reason(request("Power Leveling", [["Completion Method", "Solo"]]), settings), "")


if __name__ == "__main__":
    unittest.main()
