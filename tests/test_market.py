import json
import os
import tempfile
import threading
import time
import unittest
import urllib.parse
from datetime import datetime, timedelta, timezone

from sellerdesk.config import Settings
from sellerdesk.market import (BACKGROUND, BIGGEST_FALL, MAX_PAGES, NORMAL, URGENT, CallGate, Listed, MarketApi,
                                     MarketError, MarketHub, Offer,
                                     bundle_size, filter_of, new_watched, span_minutes, take, to_listed, to_offer)

NOW = datetime(2026, 11, 10, 12, 0, tzinfo=timezone.utc)
TOKEN = json.dumps({"accessToken": "AT", "expiresIn": 900})


def row(offer_id, price, seller="s", unit=None, quantity=10):
    offer = {"id": offer_id, "pricePerUnitInUSD": {"amount": price, "currency": "USD"}, "quantity": quantity}
    if unit:
        offer["unitSystem"] = unit
    return {"offer": offer, "user": {"username": seller},
            "userOrderInfo": {"feedbackScore": 99.5, "ratingCount": 42},
            "deliveryTime": {"deliveryTimeMedian": "00:20:00"}}


def page(rows, pages=1, records=None):
    return json.dumps({"results": rows, "totalPages": pages, "recordCount": records or len(rows)})


class FakeTransport:
    """Answers by path. Each route holds a list of replies, or a function of the query."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def __call__(self, method, url, headers, body):
        parsed = urllib.parse.urlparse(url)
        query = dict(urllib.parse.parse_qsl(parsed.query))
        self.calls.append((method, parsed.path, query, headers, body))
        answer = self.routes[parsed.path]
        if callable(answer):
            answer = answer(query)
        elif isinstance(answer, list):
            answer = answer.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


class Clock:
    def __init__(self):
        self.now = 1000.0
        self.slept = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.now += seconds


def api(routes, clock=None):
    clock = clock or Clock()
    transport = FakeTransport(routes)
    return MarketApi("https://e", "id", "secret", transport=transport, clock=clock, sleep=clock.sleep), transport


def listed(offer_id, product, quantity, price=1.0, seller="rival", size=1):
    return Listed(id=offer_id, product=product, name="Rifle", kind="Weapon", seller=seller,
                  link=f"/g/oi/{offer_id}", quantity=quantity, price=price, size=size)


class Take(unittest.TestCase):
    def test_counts_falls_and_skips_own_offers(self):
        watched, stock = new_watched(), {}
        take(watched, stock, [listed("a", "p", 10, 2.0), listed("me", "p", 10, 1.0)], {"me"}, NOW)
        self.assertEqual(watched["Items"]["p"]["Days"], {})
        take(watched, stock, [listed("a", "p", 7, 2.0), listed("me", "p", 4, 1.0)], {"me"}, NOW)
        day = watched["Items"]["p"]["Days"]["2026-11-10"]
        self.assertEqual((day["Drops"], day["Units"], day["Offers"]), (1, 3, ["a"]))
        self.assertEqual(day["Falls"], [{"Offer": "a", "Seller": "rival", "Link": "/g/oi/a", "Price": 2.0, "Units": 3,
                                         "Size": 1}])
        self.assertEqual(watched["Sweeps"], 2)
        self.assertEqual(watched["Seen"], 2)

    def test_biggest_fall_and_rises_are_ignored(self):
        watched, stock = new_watched(), {"a": BIGGEST_FALL + 5, "b": 3, "c": BIGGEST_FALL}
        take(watched, stock, [listed("a", "p", 4), listed("b", "p", 9), listed("c", "p", 0)], set(), NOW)
        day = watched["Items"]["p"]["Days"]["2026-11-10"]
        self.assertEqual((day["Drops"], day["Units"], day["Offers"]), (1, BIGGEST_FALL, ["c"]))

    def test_item_stats_and_old_days_dropped(self):
        watched = new_watched()
        watched["Items"]["p"] = {"Name": "", "Kind": "", "Picture": "", "Sellers": 0, "Low": 0, "Typical": 0,
                                 "Days": {"2026-10-01": {"Drops": 1, "Units": 1, "Offers": [], "Falls": []},
                                          "2026-11-09": {"Drops": 1, "Units": 1, "Offers": [], "Falls": []}}}
        take(watched, {}, [listed("a", "p", 1, 3.0), listed("b", "p", 1, 1.0), listed("c", "p", 1, 2.0),
                           listed("x", "", 1, 9.0)], set(), NOW)
        item = watched["Items"]["p"]
        self.assertEqual((item["Sellers"], item["Low"], item["Typical"]), (3, 1.0, 2.0))
        self.assertEqual(list(item["Days"]), ["2026-11-09"])
        self.assertEqual(list(watched["Items"]), ["p"])
        self.assertTrue(watched["Started"].endswith("Z"))

    def test_each_prices_one_item_across_bundle_sizes(self):
        watched, stock = new_watched(), {}
        rows = [listed("a", "p", 10, 0.8, size=100), listed("b", "p", 10, 3.99, size=500), listed("c", "p", 10, 0.005)]
        take(watched, stock, rows, set(), NOW)
        self.assertEqual(watched["Items"]["p"]["Each"], [0.005, 0.00798, 0.008])
        take(watched, stock, [listed("a", "p", 8, 0.8, size=100)], set(), NOW)
        fall = watched["Items"]["p"]["Days"]["2026-11-10"]["Falls"][0]
        self.assertEqual((fall["Price"], fall["Units"], fall["Size"]), (0.8, 2, 100))

    def test_old_falls_take_the_size_of_their_offer_still_listed(self):
        watched = new_watched()
        old = [{"Offer": "a", "Seller": "r", "Link": "", "Price": 0.8, "Units": 1},
               {"Offer": "gone", "Seller": "r", "Link": "", "Price": 4.0, "Units": 1}]
        watched["Items"]["p"] = {"Name": "", "Kind": "", "Picture": "", "Sellers": 0, "Low": 0, "Typical": 0,
                                 "Days": {"2026-11-09": {"Drops": 2, "Units": 2, "Offers": [], "Falls": old}}}
        take(watched, {}, [listed("a", "p", 10, 0.8, size=100)], set(), NOW)
        self.assertEqual([f.get("Size") for f in old], [100, None])

    def test_stock_and_items_do_not_grow_without_end(self):
        watched, stock = new_watched(), {"gone": 5}
        watched["Items"]["old"] = {"Name": "", "Kind": "", "Picture": "", "Sellers": 1, "Low": 1, "Typical": 1,
                                   "Days": {"2026-10-01": {"Drops": 1, "Units": 1, "Offers": [], "Falls": []}}}
        watched["Items"]["kept"] = {"Name": "", "Kind": "", "Picture": "", "Sellers": 1, "Low": 1, "Typical": 1,
                                    "Days": {"2026-11-09": {"Drops": 1, "Units": 1, "Offers": [], "Falls": []}}}
        take(watched, stock, [listed("a", "p", 3)], set(), NOW)
        self.assertEqual(stock, {"a": 3})
        self.assertEqual(sorted(watched["Items"]), ["kept", "p"])


class Look(unittest.TestCase):
    ITEM = Offer(id="me", title="Rifle", game_id="g", category="CustomItem", environment_id="env",
                 environment_values=["Weapon", "Rifle"], price=5.0, currency="USD", state="Active")

    def test_price_walk_counts_cheaper_tied_next(self):
        pages = [page([row("a", 3.0), row("b", 5.0), row("me", 5.0)], pages=3, records=120),
                 page([row("c", 5.0), row("d", 6.0), row("e", 7.0)], pages=3, records=120)]
        market, transport = api({"/api/v1/item-management/offers": pages})
        standing = market.look(self.ITEM, False)
        self.assertEqual(standing["Total"], 120)
        self.assertEqual(standing["Lowest"], 3.0)
        self.assertEqual(standing["Cheaper"], 1)
        self.assertEqual(standing["Tied"], 2)
        self.assertEqual(standing["Next"], 6.0)
        self.assertEqual(standing["PricePlace"], 3)
        self.assertEqual(standing["You"]["Place"], 3)
        self.assertTrue(standing["You"]["IsYou"])
        self.assertEqual(standing["You"]["Minutes"], 20.0)
        self.assertIsNone(standing["SitePlace"])
        self.assertIsNone(standing["Rivals"])
        self.assertEqual(len(transport.calls), 2)  # stopped at the page that passed your price
        query = transport.calls[0][2]
        self.assertEqual(query["offerSortingCriterion"], "Price")
        self.assertEqual(query["tradeEnvironmentValue1"], "Rifle")
        self.assertNotIn("Authorization", transport.calls[0][3])

    def test_site_place_comes_from_the_items_own_page(self):
        offer = Offer(id="mine", title="1M Coins", price=5.4, environment_values=["Coins", "1M Coins"], environment_id="9-2",
                      game_id="319", category="CustomItem", state="Active", seller_id="me")
        listing = "/api/v1/item-management/offers"
        cheap = page([row("mine", 5.4), row("b", 6.0)])
        client, transport = api({listing: [cheap],
                                 listing + "/mine/product": [page([row("a", 7.4), row("mine", 5.4)])]})
        self.assertEqual(client.look(offer, True)["SitePlace"], 2)
        client, transport = api({listing: [cheap, page([row("mine", 5.4)]), page([row("mine", 5.4)])],
                                 listing + "/mine/product": [MarketError("Eldorado said: Provided offer is not a product", 400)]})
        self.assertEqual(client.look(offer, True)["SitePlace"], 1)   # no product page: the listing stands in
        client.walk_site(offer, {})                                  # and it isn't asked for again
        self.assertEqual(len([c for c in transport.calls if c[1].endswith("/product")]), 1)

    def test_site_walk_finds_place_and_top_rivals(self):
        price = [page([row("a", 4.0), row("me", 5.0), row("z", 9.0)])]
        site = [page([row(f"r{i}", 6.0) for i in range(6)], pages=2), page([row("me", 5.0)], pages=2)]

        def listing(query):
            return (price if "offerSortingCriterion" in query else site).pop(0)

        market, _ = api({"/api/v1/item-management/offers": listing, "/api/v1/item-management/offers/me/product": listing})
        standing = market.look(self.ITEM, True)
        self.assertEqual(standing["PricePlace"], 2)
        self.assertEqual(standing["SitePlace"], 7)
        self.assertEqual([r["Place"] for r in standing["Rivals"]], [1, 2, 3, 4, 5])
        self.assertEqual(standing["You"]["Place"], 7)
        self.assertEqual(standing["Rivals"][0]["Ratings"], 42)

    def test_currency_skips_other_units_and_places_by_cheaper(self):
        offer = Offer(id="me", game_id="g", category="Currency", price=2.0, currency="USD", unit="1M", state="Active")
        rows = [row("a", 1.0, unit="Unit1000"), row("b", 1.5, unit="Unit1000000"), row("me", 2.0, unit="Unit1000000"),
                row("c", 1.8, unit="Unit1000000")]
        market, _ = api({"/api/v1/currency-management/offers": [page(rows)]})
        standing = market.look(offer, False)
        self.assertEqual(standing["Lowest"], 1.5)
        self.assertEqual(standing["Cheaper"], 2)
        self.assertEqual(standing["PricePlace"], 3)

    def test_filter_without_environment_searches_title(self):
        query = filter_of(Offer(title="Gold bar", game_id="g", category="CustomItem"), 2)
        self.assertEqual(query["searchQuery"], "Gold bar")
        self.assertEqual(query["pageIndex"], "2")


class Transport(unittest.TestCase):
    def test_calls_are_spaced_and_429_holds(self):
        clock = Clock()
        replies = [page([]), MarketError("slow", 429, retry_after=30), page([]), page([])]
        market, transport = api({"/api/v1/item-management/offers": replies}, clock)
        market.sweep("g", "CustomItem", 1)
        market.sweep("g", "CustomItem", 1)   # refused once, and goes again after the hold
        self.assertEqual((len(transport.calls), clock.slept), (3, [1.0, 30]))
        market.sweep("g", "CustomItem", 1)
        self.assertEqual(clock.slept, [1.0, 30, 1.5])   # slower after a limit

    def test_an_urgent_read_hears_about_the_limit_at_once(self):
        clock = Clock()
        gate = CallGate(clock, clock.sleep)
        transport = FakeTransport({"/api/v1/item-management/offers": [MarketError("slow", 429)]})
        desk = MarketApi("https://e", "id", "secret", transport=transport, clock=clock, sleep=clock.sleep, gate=gate, patience=URGENT)
        with self.assertRaises(MarketError):
            desk.sweep("g", "CustomItem", 1)
        other = MarketApi("https://e", "id", "secret", transport=transport, clock=clock, sleep=clock.sleep, gate=gate)
        self.assertTrue(other.holding)   # one limit holds everybody

    def test_the_gap_comes_back_after_a_calm_while(self):
        clock = Clock()
        gate = CallGate(clock, clock.sleep)
        for _ in range(9):
            gate.hold(1)
            clock.now += 2
        self.assertEqual(gate._gap, 4.0)
        for _ in range(9):
            clock.now += 601
            gate.wait()
        self.assertEqual(gate._gap, 1.0)

    def test_callers_leave_one_at_a_time_and_the_urgent_one_first(self):
        gate, left, lock = CallGate(gap=0.05), [], threading.Lock()

        def call(name, patience):
            gate.wait(patience)
            with lock:
                left.append((name, time.monotonic()))
        gate.wait()   # takes the free slot, so the rest line up behind it
        gate._next_call += 0.3
        threads = [threading.Thread(target=call, args=(name, patience)) for name, patience in
                   [("shop", BACKGROUND), ("shop", BACKGROUND), ("market", NORMAL), ("market", NORMAL), ("buyer", URGENT)]]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(10)
        self.assertEqual([name for name, _ in left], ["buyer", "market", "market", "shop", "shop"])
        times = [at for _, at in left]
        self.assertTrue(all(b - a >= 0.045 for a, b in zip(times, times[1:])), times)

    def test_a_long_wait_beats_a_newer_call(self):
        gate, left = CallGate(gap=0.05), []
        gate.wait()
        gate._next_call += 0.5
        shop = threading.Thread(target=lambda: (gate.wait(0.2), left.append("shop")))
        shop.start()
        time.sleep(0.3)
        market = threading.Thread(target=lambda: (gate.wait(0.1), left.append("market")))
        market.start()
        shop.join(10)
        market.join(10)
        self.assertEqual(left, ["shop", "market"])

    def test_a_read_that_cannot_reach_eldorado_goes_again(self):
        clock = Clock()
        down = MarketError("Can't reach Eldorado. [Errno -3] Try again")
        market, transport = api({"/api/v1/item-management/offers": [down, down, page([]), down, down, down]}, clock)
        market.sweep("g", "CustomItem", 1)
        self.assertEqual(len(transport.calls), 3)
        self.assertIn(5, clock.slept)
        self.assertIn(20, clock.slept)
        with self.assertRaises(MarketError):
            market.sweep("g", "CustomItem", 1)  # three failures in a row: it gives up
        self.assertEqual(len(transport.calls), 6)

    def test_a_refused_read_is_not_repeated(self):
        market, transport = api({"/api/v1/item-management/offers": [MarketError("no", 404), page([])]})
        with self.assertRaises(MarketError):
            market.sweep("g", "CustomItem", 1)
        self.assertEqual(len(transport.calls), 1)

    def test_currency_offers_are_a_get_with_a_body_and_signed(self):
        mine = page([{"id": "o1", "gameId": "g", "category": "CustomItem", "offerState": "Active",
                      "pricePerUnit": {"amount": 1, "currency": "USD"}, "quantity": 3}])
        currency = page([{"id": "c1", "gameId": "g", "category": "Currency", "unitSystem": "Unit1000000",
                          "pricePerUnit": {"amount": 2, "currency": "USD"}, "gameSeoAlias": "rust-coins"}])
        market, transport = api({"/api/authentication/seller/token": [TOKEN],
                                 "/api/v1/item-management/me/offers": [mine],
                                 "/api/v1/currency-management/me/offers": [currency]})
        offers = market.offers()
        self.assertEqual([o.id for o in offers], ["o1", "c1"])
        self.assertEqual(offers[1].unit, "1M")
        self.assertEqual(offers[1].title, "Rust Coins")
        method, path, _, headers, body = transport.calls[-1]
        self.assertEqual((method, path), ("GET", "/api/v1/currency-management/me/offers"))
        self.assertEqual(json.loads(body), {"augmentedGameFilter": {"gameId": "g", "category": "Currency"}})
        self.assertEqual(headers["Authorization"], "Bearer AT")

    def test_walks_stop_on_empty_pages(self):
        # A reply that claims 999 pages but holds no rows must not loop.
        market, transport = api({"/api/authentication/seller/token": [TOKEN],
                                 "/api/v1/item-management/me/offers": lambda q: page([], pages=999)})
        self.assertEqual(market.offers(), [])
        self.assertEqual(sum(1 for call in transport.calls if call[1] == "/api/v1/item-management/me/offers"), 1)

    def test_currency_walk_has_a_page_cap(self):
        coin = Offer(id="me", title="Coins", game_id="g", category="Currency", environment_id="", environment_values=[],
                     price=5.0, currency="USD", state="Active", unit="1M")
        endless = lambda q: page([row(f"r{q.get('pageIndex')}", 1.0, unit="Unit1000000")], pages=10 ** 6)
        market, transport = api({"/api/v1/currency-management/offers": endless})
        market.look(coin, False)
        self.assertEqual(len(transport.calls), MAX_PAGES)

    def test_span_and_offer_parsing(self):
        self.assertEqual(span_minutes("1.02:03:00"), 1563.0)
        self.assertIsNone(span_minutes("soon"))
        self.assertEqual(to_offer({"offerState": "Closed"}).currency, "USD")


class Hub(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.dir.name, "market.json")

    def tearDown(self):
        self.dir.cleanup()

    def test_pass_keeps_site_walk_between_site_passes_and_skips_closed(self):
        offers = [Offer(id="o1", state="Active", category="CustomItem"), Offer(id="o2", state="Closed")]
        looks = []

        class FakeApi:
            def offers(self):
                return offers

            def look(self, offer, walk_site):
                looks.append((offer.id, walk_site))
                return {"Total": 3, "Lowest": 1.0, "Cheaper": 0, "Tied": 0, "Next": None, "PricePlace": 1,
                        "SitePlace": 2 if walk_site else None, "Rivals": [] if walk_site else None,
                        "You": {"Place": 2} if walk_site else None}

        clock = [NOW]
        hub = MarketHub(FakeApi(), Settings(), self.path, now=lambda: clock[0], sleep=lambda s: None)
        hub.standings_pass()
        clock[0] = NOW + timedelta(minutes=3)
        hub.standings_pass()
        snap = hub.snapshot()
        self.assertEqual(looks, [("o1", True), ("o1", False)])
        standing = snap["standings"]["o1"]
        self.assertEqual((standing["SitePlace"], standing["Rivals"], standing["You"]), (2, [], {"Place": 2}))
        self.assertEqual(standing["SiteAt"], "2026-11-10T12:00:00.000000Z")
        self.assertEqual(standing["At"], "2026-11-10T12:03:00.000000Z")
        self.assertEqual(snap["siteChecked"], "2026-11-10T12:00:00.000000Z")
        self.assertNotIn("o2", snap["standings"])

    def test_errors_are_kept_as_problem_and_state_survives_restart(self):
        class Broken:
            def offers(self):
                raise MarketError("Eldorado asked for fewer requests.", 429)

        hub = MarketHub(Broken(), Settings(), self.path)
        hub._guarded("pass", hub.standings_pass)
        self.assertEqual(hub.snapshot()["problem"], "Eldorado asked for fewer requests.")
        again = MarketHub(Broken(), Settings(), self.path)
        self.assertEqual(again.snapshot()["problem"], "Eldorado asked for fewer requests.")
        self.assertEqual(set(again.snapshot()), {"watched", "standings", "checked", "siteChecked", "problem"})


class Bundle(unittest.TestCase):
    # Real titles from the Assorted Seeds listing, 2026-11-10.
    def test_reads_the_count_from_the_title(self):
        cases = {
            "100x Assorted Seeds": 100, "100x ASSORTED SEEDS": 100, "500 Assorted Seeds": 500, "x500 Assorted Seeds": 500,
            "1000 Assorted Seeds": 1000, "Assorted Seeds X200": 200, "50 Assorted Seeds": 50, "Assorted Seeds": 1,
            "Assorted Seeds - Trade in 8 min": 1, "500x Seeds": 500, "Seeds": 1, "1x Assorted Seeds": 1,
            "✅ 1,000 Assorted Seeds ✅": 1000, "10k Assorted Seeds": 10000, "Assorted Seeds 50": 50,
            "Assorted Seeds Tier 3": 1, "5 min delivery Assorted Seeds": 1, "Assorted Seeds 24/7": 1,
            "Assorted Seeds x 250 | Fast": 250, "Assorted Seeds 100%": 1,
        }
        for title, size in cases.items():
            self.assertEqual(bundle_size(title, "Assorted Seeds"), size, title)

    def test_a_digit_in_the_item_name_is_not_a_count(self):
        self.assertEqual(bundle_size("MK2 Rifle", "MK2 Rifle"), 1)
        self.assertEqual(bundle_size("3x MK2 Rifle", "MK2 Rifle"), 3)
        self.assertEqual(bundle_size("Box of Ammo", "Box of Ammo"), 1)

    def test_listing_rows_carry_the_size(self):
        row = {"offer": {"id": "a", "offerTitle": "100x Assorted Seeds", "quantity": 5,
                         "tradeEnvironmentValues": [{"value": "Nature"}, {"value": "Assorted Seeds"}],
                         "pricePerUnitInUSD": {"amount": 0.8}}}
        self.assertEqual(to_listed(row).size, 100)


if __name__ == "__main__":
    unittest.main()


class Gzip(unittest.TestCase):
    def test_unpacks_only_when_eldorado_says_gzip(self):
        import gzip
        from sellerdesk.market import _unpack
        self.assertEqual(_unpack(gzip.compress(b'{"a":1}'), {"Content-Encoding": "gzip"}), b'{"a":1}')
        self.assertEqual(_unpack(b'{"a":1}', {}), b'{"a":1}')
        with self.assertRaises(MarketError):
            _unpack(b"not gzip", {"Content-Encoding": "gzip"})
