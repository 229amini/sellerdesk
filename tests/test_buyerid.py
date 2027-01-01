import unittest

from sellerdesk.buyerid import BuyerIds, from_chat, from_form
from tests.test_thanks import chat_token

ORDER = "/api/v1/orders/me/o1"


class FakeApi:
    def __init__(self, typed=None, game="319"):
        details = [{"type": "Password", "id": "d1"}, *([{"type": "EmbarkID", "id": "d2"}] if typed is not None else [])]
        self.replies = {ORDER: {"orderOfferDetails": {"gameId": game}, "talkJsConversationId": "c1",
                                "deliveryDetailsSubmission": {"details": details}},
                        ORDER + "/delivery-details/d2": {"value": typed},
                        "/api/v1/conversations/me/conversations/auth-token": {"token": chat_token(1e12)}}
        self.reads = []

    def signed_read(self, path, query=None):
        self.reads.append(path)
        return self.replies[path]


class Reading(unittest.TestCase):
    def test_the_form_counts_only_when_it_is_an_embark_id(self):
        for typed, found in (("Name_1#4821", "Name_1#4821"), (" Bob # 4821 ", "Bob#4821"), ("my id: Bob#4821", "Bob#4821"),
                             ("نام#4821", "نام#4821"), ("Bob", ""), ("Bob#48", ""), ("Bob#48213", ""), ("4821", ""), ("#4821", ""),
                             ("Username#1234", ""), (None, "")):
            self.assertEqual(from_form(typed), found, typed)

    def test_the_newest_id_in_the_chat_wins(self):
        self.assertEqual(from_chat(["thanks!", "sorry, it's (Bob_77#4821)", "old#1111"]), "Bob_77#4821")
        self.assertEqual(from_chat(["do you mean like Name#1234?", "order #1234"]), "")


class Looking(unittest.TestCase):
    def ids(self, api, messages=(), talk="http://talk"):
        self.now, self.messages, self.posts = 1000.0, list(messages), []

        def post(url, body):
            self.posts.append((url, body["conversationId"]))
            if isinstance(self.messages, Exception):
                raise self.messages
            return {"messages": self.messages}

        return BuyerIds(api, talk, lambda: self.now, post)

    def look(self, ids, seconds=0):
        self.now += seconds
        ids.of("o1")
        ids.run_pass()
        return ids.of("o1")

    def test_the_forms_id_and_a_later_correction_in_the_chat(self):
        api = FakeApi("Bob#4821")
        ids = self.ids(api)
        self.assertEqual(ids.of("o1"), ("", ""))        # the alarm loop never waits for it
        self.assertEqual(self.look(ids), ("Bob#4821", ""))
        self.messages = ["sorry, Bob#4812"]
        self.assertEqual(self.look(ids, 120), ("Bob#4821", "Bob#4812"))
        self.messages = RuntimeError("chat helper: 502")
        self.assertEqual(self.look(ids, 120), ("Bob#4821", "Bob#4812"))
        self.assertEqual([r for r in api.reads if "orders" in r], [ORDER, ORDER + "/delivery-details/d2"])   # once, no password

    def test_a_bad_or_missing_one_comes_from_the_chat(self):
        for typed in ("Bob", None):
            ids = self.ids(FakeApi(typed), ["Bob#4821"])
            self.assertEqual(self.look(ids), ("", "Bob#4821"))
            self.assertEqual(self.posts, [("http://talk/messages", "c1")])

    def test_the_chat_is_read_again_until_the_buyer_writes_it(self):
        ids = self.ids(FakeApi("Bob"))
        self.assertEqual(self.look(ids), ("", ""))
        self.look(ids, 30)
        self.assertEqual(len(self.posts), 1)    # not on every poll
        self.messages = RuntimeError("chat helper: 502")
        self.assertEqual(self.look(ids, 120), ("", ""))
        self.messages = ["Bob#4821"]
        self.assertEqual(self.look(ids, 120), ("", "Bob#4821"))

    def test_other_games_and_a_server_without_the_helper_read_no_chat(self):
        for ids in (self.ids(FakeApi(None, game="1"), ["Bob#4821"]), self.ids(FakeApi("Bob"), ["Bob#4821"], talk="")):
            self.assertEqual(self.look(ids), ("", ""))
            self.assertEqual(self.posts, [])

    def test_an_order_nobody_asks_about_is_forgotten(self):
        ids = self.ids(FakeApi("Bob"))
        self.look(ids)
        self.now += 601
        ids.run_pass()
        self.assertEqual(ids._orders, {})


if __name__ == "__main__":
    unittest.main()
