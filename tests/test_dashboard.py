import gzip
import http.client
import json
import os
import socket
import tempfile
import unittest

from sellerdesk import dashboard, parts
from sellerdesk.ledger import Ledger
from sellerdesk.market import MarketError, empty_snapshot
from sellerdesk.team import Team


class FakeEngine:
    snapshot = {"orders": []}

    def __init__(self):
        self.acked = []

    def acknowledge(self, order_id):
        self.acked.append(order_id)

    def go_online(self):
        pass

    waiting = {"o1"}

    def handover_view(self):
        return {"minutes": 10, "orders": [{"id": i} for i in sorted(self.waiting)]}

    def handover_done(self, order_id):
        if order_id not in self.waiting:
            return False
        self.waiting = self.waiting - {order_id}
        return True

    prefs = {"paused": False, "off": ["news"]}

    def alert_prefs(self):
        return dict(self.prefs)

    def set_alert_prefs(self, raw):
        from sellerdesk.engine import clean_prefs
        self.prefs = clean_prefs(raw)
        return dict(self.prefs)


class FakeHub:
    def snapshot(self):
        snap = empty_snapshot()
        snap["standings"] = {"o1": {"Total": 3, "PricePlace": 1}}
        return snap


class Dashboard(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ledger = Ledger(os.path.join(self.dir.name, "ledger.json"))
        self.engine = FakeEngine()
        self.server = dashboard.start(self.engine, "127.0.0.1", 0, "sekrit", market=FakeHub(), ledger=self.ledger)
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.dir.cleanup()

    def call(self, method, path, body=None, token="sekrit", manager=True, raw=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        headers = dict(headers or {})
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if manager:
            headers["X-Manager"] = "1"
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        if data is not None:
            headers["Content-Type"] = "application/json"
        connection.request(method, path, body=data, headers=headers)
        response = connection.getresponse()
        reply = json.loads(response.read() or b"null")
        connection.close()
        return response.status, reply

    def test_auth(self):
        self.assertEqual(self.call("GET", "/api/market", token="")[0], 401)
        self.assertEqual(self.call("GET", "/api/ledger", token="wrong")[0], 401)
        self.assertEqual(self.call("POST", "/api/ledger/people", {"name": "Ann"}, manager=False)[0], 401)
        self.assertEqual(self.call("DELETE", "/api/ledger/payments/x", token="")[0], 401)
        self.assertEqual(self.call("GET", "/healthz", token="")[0], 200)
        self.assertEqual(self.call("PUT", "/api/ledger/nothing", {})[0], 404)

    def test_alert_switches(self):
        self.assertEqual(self.call("GET", "/api/alerts", token="")[0], 401)
        self.assertEqual(self.call("PUT", "/api/alerts", {"paused": True}, manager=False)[0], 401)
        status, reply = self.call("PUT", "/api/alerts", {"paused": True, "off": ["boosting"]})
        self.assertEqual((status, reply), (200, {"paused": True, "off": ["boosting"]}))
        self.assertEqual(self.call("GET", "/api/alerts")[1]["off"], ["boosting"])
        self.assertEqual(self.call("PUT", "/api/alerts", {"off": ["nope"]})[0], 400)

    def test_handover_routes(self):
        self.assertEqual(self.call("GET", "/api/handover", token="")[0], 401)
        self.assertEqual(self.call("GET", "/api/handover")[1], {"minutes": 10, "orders": [{"id": "o1"}]})
        self.assertEqual(self.call("POST", "/api/handover/o1/done", manager=False)[0], 401)
        self.assertEqual(self.call("POST", "/api/handover/o1/done"), (200, {"minutes": 10, "orders": []}))
        self.assertEqual(self.call("POST", "/api/handover/o1/done")[0], 404)

    def test_team_routes(self):
        self.assertEqual(self.call("GET", "/api/team", token="")[0], 401)
        self.assertEqual(self.call("GET", "/api/team")[0], 404)     # no alert server, or one without teams
        path = os.path.join(self.dir.name, "team.json")
        team = Team(path, self.ledger, lambda: [{"id": "7", "name": "Sam"}])
        server = dashboard.start(self.engine, "127.0.0.1", 0, "sekrit", ledger=self.ledger, team=team)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.port = server.server_address[1]
        ann = self.ledger.add_person("Ann")[0]["id"]
        self.assertEqual(self.call("PUT", "/api/team/offers/a-1", {"on": True}, manager=False)[0], 401)
        self.assertEqual(self.call("PUT", "/api/team/offers/a-1", {"on": True})[1]["offers"], ["a-1"])
        self.assertEqual(self.call("PUT", "/api/team/offers/a-1", {})[0], 400)
        self.assertEqual(self.call("PUT", "/api/team/members/7/items", {"add": ["b-2"]}, manager=False)[0], 401)
        self.assertEqual(self.call("PUT", "/api/team/members/7/items", {"add": ["b-2"]})[1]["given"], {"a-1": True, "b-2": ["7"]})
        self.assertEqual(self.call("PUT", "/api/team/members/9/items", {"add": ["b-2"]})[0], 400)
        self.assertEqual(self.call("PUT", "/api/team/members/7", {"person": "ghost"})[0], 400)
        self.assertEqual(self.call("PUT", "/api/team/members/7", {"person": ann})[1]["members"],
                         [{"id": "7", "name": "Sam", "person": ann}])
        self.assertEqual(self.call("GET", "/api/team")[1]["offers"], ["a-1", "b-2"])

    def test_market(self):
        status, reply = self.call("GET", "/api/market")
        self.assertEqual(status, 200)
        self.assertEqual(set(reply), {"watched", "standings", "checked", "siteChecked", "problem"})
        self.assertEqual(set(reply["watched"]), {"Started", "Last", "Sweeps", "Seen", "Total", "Items"})
        self.assertEqual(reply["standings"]["o1"]["PricePlace"], 1)

    def test_gzip_only_when_asked_and_worth_it(self):
        self.engine.waiting = {f"order-{i}" for i in range(200)}

        def get(path, accept):
            connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            connection.request("GET", path, headers={"Authorization": "Bearer sekrit", **accept})
            response = connection.getresponse()
            raw = response.read()
            connection.close()
            self.assertEqual(int(response.headers["Content-Length"]), len(raw))
            return response.headers.get("Content-Encoding"), raw

        plain = get("/api/handover", {})
        packed = get("/api/handover", {"Accept-Encoding": "gzip, deflate"})
        self.assertEqual((plain[0], packed[0]), (None, "gzip"))
        self.assertEqual(gzip.decompress(packed[1]), plain[1])
        self.assertLess(len(packed[1]), len(plain[1]) / 2)
        self.assertIsNone(get("/healthz", {"Accept-Encoding": "gzip"})[0])

    def test_second_read_sends_only_what_changed(self):
        whole = self.call("GET", "/api/market")[1]
        first = self.call("GET", "/api/market", headers={"X-Have": "-"})[1]
        self.assertEqual({k: first["new"][h] for k, h in first["parts"].items()}, whole)
        again = self.call("GET", "/api/market", headers={"X-Have": ",".join(first["new"])})[1]
        self.assertEqual(again, {"parts": first["parts"], "new": {}})
        # An error and the answer to a write stay whole.
        self.assertIn("error", self.call("GET", "/api/market", token="", headers={"X-Have": "-"})[1])
        self.assertIn("revision", self.call("POST", "/api/ledger/people", {"name": "Bo"}, headers={"X-Have": "-"})[1])

    def test_ledger_routes(self):
        status, person = self.call("POST", "/api/ledger/people", {"name": "Ann", "note": "n"})
        self.assertEqual(status, 200)
        self.assertEqual(person["revision"], 1)
        pid = person["id"]

        status, person = self.call("PUT", f"/api/ledger/people/{pid}", {"note": "changed"})
        self.assertEqual((status, person["note"], person["revision"]), (200, "changed", 2))

        body = {"title": "Rifle", "placed": "2026-11-01T10:00:00Z", "quantity": 2, "total": 10.0,
                "currency": "USD", "category": "CustomItem", "shares": [{"person": pid, "units": 2}]}
        status, stored = self.call("PUT", "/api/ledger/orders/ord-1", body)
        self.assertEqual(status, 200)
        self.assertEqual(stored["net"], 8.5)
        self.assertEqual(stored["revision"], 3)

        status, payment = self.call("POST", "/api/ledger/payments",
                                    {"person": pid, "amount": 3, "date": "2026-11-02", "note": ""})
        self.assertEqual((status, payment["amount"], payment["revision"]), (200, 3, 4))

        status, ledger = self.call("GET", "/api/ledger")
        self.assertEqual(status, 200)
        self.assertEqual(set(ledger), {"revision", "people", "orders", "payments", "summary", "feeRates", "costs", "buyers",
                                       "feesOn", "fees", "orderEach", "offerEach", "offerEachLog", "orderSkip"})
        self.assertEqual(ledger["summary"][0]["balance"], 5.5)

        fees = [{"id": "manage", "name": "Management", "items": 0.05, "currency": 0.05}]
        self.assertEqual(self.call("PUT", "/api/ledger/fees", {"fees": fees, "tz": 210})[0], 200)
        self.assertEqual(self.call("PUT", "/api/ledger/each/ord-1", {"each": 3})[0], 200)
        self.assertEqual(self.call("PUT", "/api/ledger/each/ord-1", {"each": -1})[0], 400)
        self.assertEqual(self.call("PUT", "/api/ledger/skip/ord-1", {"person": "ghost", "skip": True})[0], 404)
        self.assertEqual(self.call("PUT", "/api/ledger/offer-each/of-1", {"each": 2})[0], 200)
        self.assertEqual(self.call("PUT", "/api/ledger/offer-each/of-1", {"each": "x"})[0], 400)
        status, ledger = self.call("GET", "/api/ledger")
        self.assertEqual(ledger["orders"]["ord-1"]["pay"], 5.7)   # 2 units at 3, less 5 %

        status, cost = self.call("PUT", "/api/ledger/costs/offer-9", {"cost": 0.4, "title": "Seeds"})
        self.assertEqual((status, cost["cost"]), (200, 0.4))
        status, note = self.call("PUT", "/api/ledger/buyers/Night%20Owl", {"note": "slow to reply"})
        self.assertEqual((status, note["name"]), (200, "Night Owl"))
        self.assertEqual(self.call("PUT", "/api/ledger/costs/offer-9", {"cost": -2})[0], 400)
        snap = self.call("GET", "/api/ledger")[1]
        self.assertEqual((snap["costs"]["offer-9"]["cost"], snap["buyers"]["night owl"]["note"]), (0.4, "slow to reply"))
        status, reply = self.call("DELETE", f"/api/ledger/payments/{payment['id']}")
        self.assertEqual((status, reply["revision"]), (200, 10))
        self.assertEqual(self.call("DELETE", f"/api/ledger/payments/{payment['id']}")[0], 404)

    def test_bad_requests(self):
        status, reply = self.call("POST", "/api/ledger/payments", {"person": "ghost", "amount": 1, "date": "2026-11-02"})
        self.assertEqual(status, 400)
        self.assertIn("error", reply)
        self.assertEqual(self.call("POST", "/api/ledger/people", raw=b"{not json")[0], 400)
        self.assertEqual(self.call("POST", "/api/ledger/people", raw=b"x" * (64 * 1024 + 1))[0], 413)
        self.assertEqual(self.call("PUT", "/api/ledger/people/nobody", {"name": "x"})[0], 404)

    def raw(self, request: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as connection:
            connection.sendall(request)
            reply = b""
            while chunk := connection.recv(4096):
                reply += chunk
        return reply

    def test_body_without_length_never_deletes(self):
        pid = self.call("POST", "/api/ledger/people", {"name": "Ann"})[1]["id"]
        body = {"title": "Rifle", "placed": "2026-11-01T10:00:00Z", "quantity": 1, "total": 10.0,
                "category": "CustomItem", "shares": [{"person": pid, "units": 1}]}
        self.assertEqual(self.call("PUT", "/api/ledger/orders/o1", body)[0], 200)
        head = b"Authorization: Bearer sekrit\r\nX-Manager: 1\r\nConnection: close\r\n"
        chunked = (b"PUT /api/ledger/orders/o1 HTTP/1.1\r\nHost: x\r\n" + head
                   + b"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n")
        self.assertIn(b" 400 ", self.raw(chunked).split(b"\r\n")[0])
        bare = b"PUT /api/ledger/orders/o1 HTTP/1.1\r\nHost: x\r\n" + head + b"\r\n"
        self.assertIn(b" 411 ", self.raw(bare).split(b"\r\n")[0])
        self.assertIn("o1", self.ledger.snapshot()["orders"])

    def test_if_match(self):
        pid = self.call("POST", "/api/ledger/people", {"name": "Ann"})[1]["id"]
        body = {"title": "Rifle", "placed": "2026-11-01T10:00:00Z", "quantity": 2, "total": 10.0,
                "category": "CustomItem", "shares": [{"person": pid, "units": 1}]}
        status, stored = self.call("PUT", "/api/ledger/orders/o1", body, headers={"If-Match": '"0"'})
        self.assertEqual(status, 200)
        seen = stored["changed"]
        self.assertEqual(self.call("PUT", "/api/ledger/orders/o1", body, headers={"If-Match": f'"{seen}"'})[0], 200)
        status, reply = self.call("PUT", "/api/ledger/orders/o1", body, headers={"If-Match": f'"{seen}"'})
        self.assertEqual(status, 409)
        self.assertIn("another PC", reply["error"])
        self.assertEqual(self.call("PUT", "/api/ledger/orders/o1", body, headers={"If-Match": "abc"})[0], 400)

    def test_non_ascii_token_is_refused_cleanly(self):
        request = ("GET /api/ledger HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer sékrit\r\n"
                   "Connection: close\r\n\r\n").encode("latin-1")
        self.assertIn(b" 401 ", self.raw(request).split(b"\r\n")[0])

    def test_empty_token_keeps_market_and_finance_closed(self):
        server = dashboard.start(self.engine, "127.0.0.1", 0, "", market=FakeHub(), ledger=self.ledger)
        try:
            port, self.port = self.port, server.server_address[1]
            self.assertEqual(self.call("GET", "/api/market", token="")[0], 403)
            self.assertEqual(self.call("GET", "/api/ledger", token="")[0], 403)
            self.assertEqual(self.call("POST", "/api/ledger/people", {"name": "Eve"}, token="")[0], 403)
            self.assertEqual(self.call("DELETE", "/api/ledger/payments/x", token="")[0], 403)
            self.assertEqual(self.ledger.snapshot()["people"], [])
            # The local page keeps working without a token, as it did before.
            self.assertEqual(self.call("GET", "/api/state", token="")[0], 200)
            self.assertEqual(self.call("POST", "/api/ack/z", token="")[0], 202)
        finally:
            self.port = port
            server.shutdown()
            server.server_close()

    def test_handler_has_a_timeout(self):
        self.assertGreater(self.server.RequestHandlerClass.timeout or 0, 0)

    def test_existing_routes_still_work(self):
        self.assertEqual(self.call("POST", "/api/ack/abc")[0], 202)
        self.assertEqual(self.engine.acked, ["abc"])
        self.assertEqual(self.call("GET", "/api/state")[1], {"orders": []})


class FakeAuto:
    def view(self):
        return {"rules": {}}

    def quote(self, offer_id):
        if offer_id == "busy":
            raise MarketError("Eldorado asked for fewer requests.")
        if offer_id != "mine":
            raise ValueError("This offer isn't in your list yet.")
        return {"target": 5.97, "reference": {"seller": "big", "price": 5.98}}


class AutoPriceQuote(unittest.TestCase):
    def setUp(self):
        self.server = dashboard.start(FakeEngine(), "127.0.0.1", 0, "sekrit", market=FakeHub(), autoprice=FakeAuto())
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def ask(self, offer_id, token="sekrit"):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=5)
        self.addCleanup(client.close)
        client.request("GET", f"/api/autoprice/{offer_id}/quote", headers={"Authorization": f"Bearer {token}"} if token else {})
        reply = client.getresponse()
        return reply.status, json.loads(reply.read())

    def test_quote(self):
        self.assertEqual(self.ask("mine")[1]["target"], 5.97)
        self.assertEqual([self.ask("mine", None)[0], self.ask("other")[0], self.ask("busy")[0]], [401, 400, 502])


class Parts(unittest.TestCase):
    @staticmethod
    def whole(reply, held):
        pieces = {**held, **reply["new"]}
        out, now = {}, {}
        for key, part in reply["parts"].items():
            hashes = [part] if isinstance(part, str) else next(iter(part.values()))
            now.update({h: pieces[h] for h in hashes})
            if isinstance(part, str):
                out[key] = pieces[part]
            elif "list" in part:
                out[key] = [row for h in hashes for row in pieces[h]]
            else:
                out[key] = {k: v for h in hashes for k, v in pieces[h].items()}
        return out, now

    def test_long_lists_and_dicts_go_out_in_chunks(self):
        value = {"rows": [{"id": f"r{i}", "n": 0} for i in range(900)],
                 "orders": {f"o{i}": {"n": 0} for i in range(600)}, "settings": {"a": 1}, "none": None}
        first = parts.answer(value, "-")
        self.assertLess(len(first["parts"]["rows"]["list"]), 250)
        self.assertLess(max(len(first["new"][h]) for h in first["parts"]["rows"]["list"]), 60)
        got, held = self.whole(first, {})
        self.assertEqual(got, value)
        self.assertEqual(list(got["orders"]), list(value["orders"]))
        # One row changed, one added at the top, one gone: little is sent, and order survives.
        rows = [{"id": "new", "n": 1}] + [dict(r) for r in value["rows"] if r["id"] != "r700"]
        rows[300]["n"] = 5
        value = dict(value, rows=rows, orders=dict(value["orders"], o9={"n": 2}))
        second = parts.answer(value, ",".join(held))
        self.assertLessEqual(len(second["new"]), 4)
        self.assertEqual(self.whole(second, held)[0], value)

    def test_header_stays_short_when_lists_grow(self):
        reply = parts.answer({"orders": {f"order-{i}": i for i in range(30000)}}, "-")
        self.assertLess(len(",".join(reply["new"])), 6000)


if __name__ == "__main__":
    unittest.main()
