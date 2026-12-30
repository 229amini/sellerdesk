"""The shared HTTP helper asks for compressed replies and unpacks them."""

import gzip
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

from sellerdesk.net import HttpError, request


class Server(BaseHTTPRequestHandler):
    def do_GET(self):
        packed = self.path != "/plain" and "gzip" in self.headers.get("Accept-Encoding", "")
        body = gzip.compress("سلام".encode()) if packed else "سلام".encode()
        if self.path == "/cut":
            body = body[:-6]
        self.send_response(404 if self.path == "/missing" else 200)
        if packed:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class CompressionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Server)
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_packed_and_plain_replies(self):
        self.assertEqual(request("GET", self.base + "/"), "سلام")
        self.assertEqual(request("GET", self.base + "/plain"), "سلام")

    def test_packed_error_body(self):
        with self.assertRaises(HttpError) as caught:
            request("GET", self.base + "/missing")
        self.assertEqual((caught.exception.status, caught.exception.body), (404, "سلام"))

    def test_cut_short_reply_is_a_network_error(self):
        with self.assertRaises(OSError):
            request("GET", self.base + "/cut")


if __name__ == "__main__":
    unittest.main()
