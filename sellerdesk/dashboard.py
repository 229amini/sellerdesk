"""Local web dashboard: serves one page and a small JSON API from the engine's snapshot.

Also serves the market hub (GET /api/market) and the finance ledger (/api/ledger...) to the desktop app.
"""

from __future__ import annotations

import gzip
import hmac
import json
import logging
import mimetypes
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import parts
from .ledger import Conflict, NotFound
from .market import MarketError, empty_snapshot

log = logging.getLogger("sellerdesk")
STATIC = Path(__file__).parent / "static"
MAX_BODY = 64 * 1024
GZIP_FROM = 1024      # bytes; below this the header costs more than it saves
REQUEST_TIMEOUT = 30  # seconds a client may take to send its request; a stalled one would hold a thread
NEEDS_TOKEN = b'{"error":"set DASHBOARD_TOKEN on the server to share market and finance data"}'
mimetypes.add_type("font/woff2", ".woff2")


class BadRequest(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def make_handler(engine, token: str, market=None, ledger=None, g2g=None, desk=None, rivals=None, thanks=None,
                 autoprice=None, stock=None, team=None):
    class Handler(BaseHTTPRequestHandler):
        server_version = "SellerDesk"
        timeout = REQUEST_TIMEOUT

        def log_message(self, *args):
            pass

        def _send(self, status, body=b"", content_type="application/json"):
            packed = (content_type == "application/json" and len(body) >= GZIP_FROM
                      and "gzip" in self.headers.get("Accept-Encoding", "").lower())
            if packed:
                body = gzip.compress(body, 5)
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            if packed:
                self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status, value):
            have = self.headers.get("X-Have")
            if have is not None and self.command == "GET" and status == 200 and isinstance(value, dict):
                value = parts.answer(value, have)
            self._send(status, json.dumps(value).encode())

        def _error(self, status, message):
            self._json(status, {"error": message})

        def _authorized(self) -> bool:
            if not token:
                return True
            # Compared as bytes: compare_digest refuses str with non-ASCII characters.
            sent = self.headers.get("Authorization", "").encode("utf-8", "surrogateescape")
            return hmac.compare_digest(sent, f"Bearer {token}".encode("utf-8"))

        def _shared(self) -> bool:
            """Market and finance data never go out without a token, even when the page itself runs open."""
            if not token:
                self._send(403, NEEDS_TOKEN)
                return False
            return True

        def _may_change(self) -> bool:
            # The custom header forces a CORS preflight, so other websites can't post here.
            if not self._authorized() or self.headers.get("X-Manager") != "1":
                self._send(401, b'{"error":"token required"}')
                return False
            return True

        def _expect(self):
            """The revision from If-Match ("12", W/"12" or 12), or None when the header is absent."""
            value = self.headers.get("If-Match")
            if value is None:
                return None
            value = value.strip()
            if value.startswith("W/"):
                value = value[2:]
            value = value.strip('"')
            if not value.isdigit() or len(value) > 18:
                raise BadRequest(400, "If-Match must be a revision number")
            return int(value)

        @property
        def _path(self) -> str:
            return self.path.split("?")[0]

        def _raw(self) -> bytes:
            # http.server can't read a chunked body; reading it as empty once turned a PUT into a delete.
            if self.headers.get("Transfer-Encoding"):
                self.close_connection = True
                raise BadRequest(400, "chunked bodies aren't supported; send Content-Length")
            if self.headers.get("Content-Length") is None:
                self.close_connection = True
                raise BadRequest(411, "Content-Length is required")
            try:
                length = int(self.headers["Content-Length"])
            except ValueError:
                length = -1
            if length < 0:
                self.close_connection = True
                raise BadRequest(400, "bad Content-Length")
            if length > MAX_BODY:
                self.close_connection = True
                raise BadRequest(413, "request body is over 64 KB")
            try:
                raw = self.rfile.read(length) if length > 0 else b""
            except OSError:  # includes the socket timeout
                self.close_connection = True
                raise BadRequest(408, "the body took too long") from None
            if len(raw) < length:
                raise BadRequest(400, "the body ended early")
            return raw

        def _body(self) -> dict:
            raw = self._raw()
            if not raw.strip():
                return {}
            try:
                value = json.loads(raw)
            except ValueError:
                raise BadRequest(400, "body must be JSON") from None
            if not isinstance(value, dict):
                raise BadRequest(400, "body must be a JSON object")
            return value

        def do_GET(self):
            path = self._path
            if path == "/healthz":
                self._send(200, b'{"ok":true}')
            elif path == "/api/alerts":
                if self._authorized():
                    self._json(200, engine.alert_prefs())
                else:
                    self._send(401, b'{"error":"token required"}')
            elif path == "/api/requests":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif desk is None:
                    self._error(404, "the request desk is turned off on the server")
                else:
                    # ?tz=<minutes east of UTC> adds Stats, with "today" starting at the caller's midnight.
                    tz = parse_qs(urlsplit(self.path).query).get("tz", [""])[0]
                    self._json(200, desk.snapshot(int(tz) if re.fullmatch(r"-?\d{1,4}", tz) else None))
            elif path == "/api/thanks":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                else:
                    self._json(200, thanks.view() if thanks else {"available": False})
            elif path == "/api/handover":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                else:
                    self._json(200, engine.handover_view())
            elif path == "/api/stock":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif stock is None:
                    self._error(404, "stock is turned off on the server; see docs/stock.md")
                else:
                    self._json(200, stock.view())
            elif path == "/api/stock/report":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif stock is None:
                    self._error(404, "stock is turned off on the server; see docs/stock.md")
                else:
                    query = parse_qs(urlsplit(self.path).query)
                    try:
                        start, end = float(query.get("from", [""])[0]), float(query.get("to", [""])[0])
                        self._json(200, stock.report(start, end))
                    except ValueError as error:
                        self._error(400, str(error) if "range" in str(error) else "from and to must be Unix seconds")
            elif path == "/api/autoprice":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif autoprice is None:
                    self._error(404, "auto price is turned off on the server")
                else:
                    self._json(200, autoprice.view())
            elif re.fullmatch(r"/api/autoprice/[\w-]{1,64}/quote", path):
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif autoprice is None:
                    self._error(404, "auto price is turned off on the server")
                else:
                    try:
                        self._json(200, autoprice.quote(path.split("/")[3]))
                    except ValueError as error:
                        self._error(400, str(error))
                    except MarketError as error:
                        self._error(502, str(error))
            elif path == "/api/team":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                else:
                    self._team(lambda: team.view())
            elif path == "/api/rivals":
                if not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif rivals is None:
                    self._error(404, "the rival watch is turned off on the server")
                else:
                    self._json(200, rivals.snapshot())
            elif path in ("/api/state", "/api/market", "/api/ledger"):
                if path != "/api/state" and not self._shared():
                    return
                if not self._authorized():
                    self._send(401, b'{"error":"token required"}')
                elif path == "/api/state":
                    self._send(200, json.dumps(engine.snapshot).encode())
                elif path == "/api/market":
                    self._json(200, market.snapshot() if market else
                               empty_snapshot("Market watch is turned off on the server."))
                elif ledger is None:
                    self._error(404, "not found")
                else:
                    self._json(200, ledger.snapshot())
            else:
                self._static("index.html" if path == "/" else path.rsplit("/", 1)[-1])

        def _static(self, name):
            target = STATIC / name
            # Only plain file names: on Windows a backslash would walk out of the static folder.
            if name.startswith(".") or "\\" in name or ":" in name or not target.is_file():
                self._send(404, b'{"error":"not found"}')
                return
            content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
            self._send(200, target.read_bytes(), content_type)

        def do_POST(self):
            if self._path == "/api/g2g/webhook":
                self._g2g_webhook()
                return
            if not self._may_change():
                return
            path = self._path
            ack = re.fullmatch(r"/api/ack/([\w-]+)", path)
            done = re.fullmatch(r"/api/handover/([\w-]+)/done", path)
            if ack:
                engine.acknowledge(ack.group(1))
            elif done:
                if not engine.handover_done(done.group(1)):
                    self._error(404, "that order isn't waiting to be handed over")
                    return
                self._json(200, engine.handover_view())
                return
            elif path == "/api/online":
                engine.go_online()
            elif path == "/api/ledger/people":
                self._ledger(lambda body: ledger.add_person(body.get("name"), body.get("note")))
                return
            elif path == "/api/ledger/payments":
                self._ledger(lambda body: ledger.add_payment(body))
                return
            elif path == "/api/rivals/sellers":
                self._rivals(lambda body: rivals.add(str(body.get("name") or ""), body.get("starred") is not False))
                return
            elif path == "/api/requests/try":
                self._desk(lambda body: desk.trial(body.get("settings") or {}, body.get("sample")))
                return
            elif re.fullmatch(r"/api/requests/[\w-]+/offer", path):
                request_id = path.split("/")[3]
                self._desk(lambda body: desk.send(request_id, body.get("price"), body.get("delivery") or None,
                                                  body.get("message"), by="you"))
                return
            else:
                self._send(404, b'{"error":"not found"}')
                return
            self._send(202, b'{"ok":true}')

        def do_PUT(self):
            if not self._may_change():
                return
            person = re.fullmatch(r"/api/ledger/people/([\w-]+)", self._path)
            order = re.fullmatch(r"/api/ledger/orders/([\w-]+)", self._path)
            cost = re.fullmatch(r"/api/ledger/costs/([\w-]+)", self._path)
            buyer = re.fullmatch(r"/api/ledger/buyers/([^/]+)", self._path)
            each = re.fullmatch(r"/api/ledger/each/([\w-]+)", self._path)
            skip = re.fullmatch(r"/api/ledger/skip/([\w-]+)", self._path)
            offer_each = re.fullmatch(r"/api/ledger/offer-each/([\w-]+)", self._path)
            hidden = re.fullmatch(r"/api/requests/([\w-]+)/hidden", self._path)
            skipped = re.fullmatch(r"/api/requests/([\w-]+)/skipped", self._path)
            starred = re.fullmatch(r"/api/rivals/sellers/([^/]+)/starred", self._path)
            auto = re.fullmatch(r"/api/autoprice/([\w-]+)", self._path)
            link = re.fullmatch(r"/api/stock/links/([\w-]+)", self._path)
            ring = re.fullmatch(r"/api/team/offers/([\w-]+)", self._path)
            member = re.fullmatch(r"/api/team/members/([\w-]+)", self._path)
            items = re.fullmatch(r"/api/team/members/([\w-]+)/items", self._path)
            if ring:
                self._team(lambda: team.set_offer(ring.group(1), self._body()))
            elif member:
                self._team(lambda: team.set_person(member.group(1), self._body()))
            elif items:
                self._team(lambda: team.set_items(items.group(1), self._body()))
            elif link:
                if not self._shared():
                    return
                if stock is None:
                    self._error(404, "stock is turned off on the server; see docs/stock.md")
                    return
                try:
                    self._json(200, stock.links(link.group(1), (self._body() or {}).get("items")))
                except ValueError as error:
                    self._error(400, str(error))
                except BadRequest as error:
                    self._error(error.status, str(error))
            elif auto:
                if not self._shared():
                    return
                if autoprice is None:
                    self._error(404, "auto price is turned off on the server")
                    return
                try:
                    self._json(200, autoprice.set_rule(auto.group(1), self._body()))
                except ValueError as error:
                    self._error(400, str(error))
                except BadRequest as error:
                    self._error(error.status, str(error))
            elif starred:
                self._rivals(lambda body: rivals.star(unquote(starred.group(1)), body.get("starred") is not False))
            elif self._path == "/api/requests/settings":
                self._desk(lambda body: desk.set_settings(body))
            elif hidden:
                self._desk(lambda body: (desk.hide(hidden.group(1), body.get("hidden") is not False), {"ok": True})[1])
            elif skipped:
                self._desk(lambda body: (desk.skip(skipped.group(1), body.get("skipped") is not False), {"ok": True})[1])
            elif self._path == "/api/thanks":
                if not self._shared():
                    return
                if thanks is None:
                    self._error(404, "chat messages need the talk helper; see docs/configuration.md")
                    return
                try:
                    self._json(200, thanks.save_settings(self._body()))
                except ValueError as error:
                    self._error(400, str(error))
                except BadRequest as error:
                    self._error(error.status, str(error))
            elif self._path == "/api/alerts":
                try:
                    self._json(200, engine.set_alert_prefs(self._body()))
                except ValueError as error:
                    self._error(400, str(error))
                except BadRequest as error:
                    self._error(error.status, str(error))
            elif person:
                self._ledger(lambda body: ledger.update_person(person.group(1), body, self._expect()))
            elif order:
                self._ledger(lambda body: ledger.put_order(order.group(1), body, self._expect()))
            elif cost:
                self._ledger(lambda body: ledger.set_cost(cost.group(1), body))
            elif buyer:
                self._ledger(lambda body: ledger.set_buyer_note(unquote(buyer.group(1)), body))
            elif self._path == "/api/ledger/fees":
                self._ledger(lambda body: ledger.set_fees(body))
            elif each:
                self._ledger(lambda body: ledger.set_order_each(each.group(1), body))
            elif skip:
                self._ledger(lambda body: ledger.set_order_skip(skip.group(1), body))
            elif offer_each:
                self._ledger(lambda body: ledger.set_offer_each(offer_each.group(1), body))
            else:
                self._send(404, b'{"error":"not found"}')

        def do_DELETE(self):
            if not self._may_change():
                return
            payment = re.fullmatch(r"/api/ledger/payments/([\w-]+)", self._path)
            withdraw = re.fullmatch(r"/api/requests/([\w-]+)/offer", self._path)
            rival = re.fullmatch(r"/api/rivals/sellers/([^/]+)", self._path)
            if rival:
                self._rivals(lambda body: rivals.remove(unquote(rival.group(1))), body=False)
            elif withdraw:
                self._desk(lambda body: desk.withdraw(withdraw.group(1)), body=False)
            elif payment:
                self._ledger(lambda body: (None, ledger.delete_payment(payment.group(1))), body=False)
            else:
                self._send(404, b'{"error":"not found"}')

        def _g2g_webhook(self):
            """G2G signs with its own secret, so this route skips the dashboard token."""
            if g2g is None:
                self._error(404, "not found")
                return
            try:
                raw = self._raw()
            except BadRequest as error:
                self._error(error.status, str(error))
                return
            status = g2g.receive(self.headers.get("g2g-signature", ""), self.headers.get("g2g-timestamp", ""), raw)
            self._send(status, b'{"ok":true}' if status == 200 else b'{"error":"refused"}')

        def _team(self, answer):
            if not self._shared():
                return
            view = None
            try:
                view = answer() if team else None
            except ValueError as error:
                self._error(400, str(error))
                return
            except BadRequest as error:
                self._error(error.status, str(error))
                return
            except Exception as error:
                log.exception("team action failed: %s", error)
                self._error(500, "the team settings could not be saved")
                return
            if view is None:
                self._error(404, "your alert server has no teams; see docs/channels.md")
            else:
                self._json(200, view)

        def _desk(self, change, body=True):
            """One request desk action; Eldorado's own refusal goes back to the app word for word."""
            if not self._shared():
                return
            if desk is None:
                self._error(404, "the request desk is turned off on the server")
                return
            try:
                result = change(self._body() if body else {})
            except BadRequest as error:
                self._error(error.status, str(error))
            except KeyError:
                self._error(404, "that request isn't on the server; it may have closed")
            except ValueError as error:
                self._error(400, str(error))
            except MarketError as error:
                self._error(502, str(error))
            except Exception as error:
                log.exception("request desk action failed: %s", error)
                self._error(500, "the request desk could not do that")
            else:
                self._json(200, result)

        def _rivals(self, change, body=True):
            if not self._shared():
                return
            if rivals is None:
                self._error(404, "the rival watch is turned off on the server")
                return
            try:
                result = change(self._body() if body else {})
            except BadRequest as error:
                self._error(error.status, str(error))
            except KeyError:
                self._error(404, "that shop isn't on the list")
            except ValueError as error:
                self._error(400, str(error))
            except MarketError as error:
                self._error(502, str(error))
            except Exception as error:
                log.exception("rival watch action failed: %s", error)
                self._error(500, "the rival watch could not do that")
            else:
                self._json(200, result)

        def _ledger(self, change, body=True):
            """Run one ledger change and answer with the stored object plus the new revision."""
            if not self._shared():
                return
            if ledger is None:
                self._error(404, "not found")
                return
            try:
                result, revision = change(self._body() if body else {})
            except BadRequest as error:
                self._error(error.status, str(error))
            except NotFound as error:
                self._error(404, str(error))
            except Conflict as error:
                self._error(409, str(error))
            except ValueError as error:
                self._error(400, str(error))
            except Exception as error:
                log.exception("ledger change failed: %s", error)
                self._error(500, "the ledger could not be saved")
            else:
                reply = dict(result) if result is not None else {"ok": True}
                reply["revision"] = revision
                self._json(200, reply)

    return Handler


def start(engine, host: str, port: int, token: str, market=None, ledger=None, g2g=None,
          desk=None, rivals=None, thanks=None, autoprice=None, stock=None, team=None) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((host, port), make_handler(engine, token, market, ledger, g2g, desk, rivals, thanks,
                                                            autoprice, stock, team))
    threading.Thread(target=server.serve_forever, daemon=True, name="dashboard").start()
    if not token:
        log.warning("DASHBOARD_TOKEN is empty: keep port %s bound to localhost; the market and finance API "
                    "stay off until a token is set", port)
    log.info("dashboard on http://%s:%s", host, port)
    return server
