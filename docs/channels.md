# Channels

SellerDesk sends to each channel you configure in `.env`. You can run several at once.

| Channel | Cost | Repeats alarms | Got it button |
|---|---|---|---|
| ntfy | Free | Yes | Yes |
| Telegram | Free | Yes | Yes |
| Pushover | One-time fee | Yes | No |
| Discord | Free | No, first alert and stage changes only | No |

A channel without a button still stops ringing when you answer on another channel or on the dashboard, or when you deliver the order.

## ntfy

ntfy gives you the loudest phone alert, and the Windows alarm depends on it.

```sh
NTFY_URL=https://ntfy.sh
NTFY_TOPIC=a-long-random-name
NTFY_TOKEN=            # only for a server with login
```

SellerDesk also uses two more topics: `<NTFY_TOPIC>-ack` for answers, and `<NTFY_TOPIC>-handover` for the hand-over list the Windows app shows in its corner widget. If your server has access control, grant the token read and write on all three. A wildcard such as `eldorado*` covers them. Don't subscribe your phone to the hand-over topic: it carries data for the app, not alerts.

If your phone reaches ntfy at a different address than SellerDesk does, set `NTFY_PUBLIC_URL` to the address the phone uses.

## Telegram

1. Message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token.
2. Send any message to your new bot.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `chat.id`.

```sh
TELEGRAM_BOT_TOKEN=123456:abc
TELEGRAM_CHAT_ID=987654
```

SellerDesk accepts button taps from that chat alone.

## Discord

In your server: **Server Settings > Integrations > Webhooks > New Webhook**. Copy the URL.

```sh
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

Top-level alerts mention `@here`. SellerDesk skips repeats on Discord so your channel stays readable.

## Pushover

Create an application at [pushover.net](https://pushover.net/apps/build). Your user key is on the Pushover home page.

```sh
PUSHOVER_APP_TOKEN=...
PUSHOVER_USER_KEY=...
```

## Webhook

Send alerts to your own alert server as JSON. SellerDesk posts when an order opens, when it reaches its last minutes and when it closes. Your server handles any repeats.

```sh
WEBHOOK_URL=https://alerts.example.com/events
WEBHOOK_TOKEN=...
```

An order alert looks like this. `key` is the order id, and `ring` is `true` when an order you already heard about needs you again:

```json
{"title": "New order", "body": "Coins, 6.30 USD", "link": "https://www.eldorado.gg/order/...", "key": "...",
 "deadline": 1793976194.0, "window": 1200, "level": 5, "style": "call", "ring": false}
```

When the order closes, SellerDesk posts `{"key": "...", "resolved": true}`. When you answer the alarm somewhere else (Got it on Windows, ntfy or Telegram), it posts `{"key": "...", "answered": true}`, so your server can stop ringing.

Answers can also flow the other way. If your server answers `GET <WEBHOOK_URL>/answers?since=<unix seconds>` with `{"answers": [{"key": "...", "at": 1793976194.0}]}`, SellerDesk reads it on every poll and treats each key as Got it. A 404 there switches the check off until the next restart.

### Team orders

Your alert server can ring other people for the orders you choose, and tell SellerDesk who took each one. Three additions make that work, all with the same token:

- `GET <WEBHOOK_URL>/team` answers `{"members": [{"id": 1, "name": "You", "owner": true}, {"id": 7, "name": "Sam"}]}`. Keep each `id` stable; names can change. `owner` marks your own row, which gets no items to deliver. On a 404 the app hides everything about teams. An optional `phone` holds the last digits of a member's number, shown beside their name in **Members**.
- `PUT <WEBHOOK_URL>/team` with `{"names": {"7": "Sam"}}` is optional. It tells your server what you call each member in Finance, so its own notices can use that name. On a 404, 405 or 501 SellerDesk doesn't ask again until it restarts.
- When you give an offer to members, each alert for its orders carries `"team": {"item": "1M Coins", "quantity": 3, "members": ["7"]}`. Ring only the `members` listed, whose ids come as text. Without `members` the order is for the whole team. Show members the item and the quantity. `title`, `body` and `link` are for you: they hold the price, the buyer's name and the order page.
- The `/answers` reply gains `"claims": [{"key": "<order id>", "member": {"id": 7, "name": "Sam"}, "at": 1793976194.0}]`, with each order's latest claim after `since`. Send `"member": null` when someone gives the order back.

SellerDesk treats a claim as Got it and gives the order to the member's person in Finance. It keeps `since` on disk, so it also reads the claims made while it was off. Request orders never carry `team`, because their title holds the buyer's own words.

## Write your own channel

Add a class to `sellerdesk/channels.py`, then register it in `build_channels()`. This one posts to Slack:

```python
class Slack(Channel):
    name = "slack"
    wants_repeats = False

    def __init__(self, webhook_url, transport=request):
        self.webhook_url = webhook_url
        self.transport = transport

    def send(self, alert):
        self.transport("POST", self.webhook_url, json_body={"text": f"*{alert.title}*\n{alert.body}"})
```

Each `Alert` carries:

| Field | Meaning |
|---|---|
| `kind` | `order`, `dispute`, `notice` or `system` |
| `level` | 1 to 5. Orders use 5 |
| `title`, `body` | Text ready to show |
| `url` | Link to the order, or `None` |
| `ack_id` | Order id if this alert can take an answer |
| `repeat` | `True` when this repeats an earlier alert |

If your channel can take answers, add `poll_acks()` and return the order ids people acknowledged. SellerDesk calls it on each check. See `Telegram` for a working example.

Pass `transport` as an argument, as the example does, so your tests can run without a network. `tests/test_client.py` shows how.
