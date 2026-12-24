# Stock

Stock puts what your game accounts hold next to what your offers promise. Each new order then tells you which account to hand it over from and how many, for example "From Alt 3".

SellerDesk doesn't read your game accounts. You keep one inventory file per account up to date with whatever tool you use, and SellerDesk reads the folder. It never changes your offers on Eldorado.

## Turn it on

1. Pick a folder on the server for the inventory files.
2. Mount it into the SellerDesk container read-only, for example `/srv/inventory:/stock:ro` under `volumes:` in `docker-compose.yml`.
3. Set `STOCK_DIR=/stock` in `.env` and restart the container.

With `STOCK_DIR` empty, Stock stays off and the **Stock** tab doesn't show.

## The inventory file

One JSON file per account, named `<account>.json` or `<account>/latest.json`:

```json
{
  "label": "Alt",
  "updatedAt": "2026-12-24T08:00:00Z",
  "wallet": { "coins": 12000 },
  "items": {
    "any-id-1": { "title": "Shield Recharger", "total": 7, "value": 520 },
    "any-id-2": { "title": "Anvil IV", "total": 3, "value": 9000 }
  }
}
```

- `label` is the short name you see on orders. Leave it out and the file name is used.
- `updatedAt` (or `fetchedAt`) says when you read the inventory from the game, as an ISO time or Unix seconds. Write the time of the read, not the time you saved the file.
- `items` keys can be anything. Rows with the same `title` add up.
- `value` is optional. It only sorts the list of items you hold with no offer.
- `wallet.coins` counts as an item called Coins, for coin offers like "100K Coins".

SellerDesk picks up a changed file by itself, no restart needed. JSON files without an `items` object are skipped, so other files can live there.

## Matching offers to items

An offer matches an item by name. Case, spaces and punctuation don't count, and "Magazine" matches "Mag". A bundle offer ("x30 Shield Recharger") counts 30 items per unit sold.

Offers that don't match show under **Not matched** on the **Stock** tab. Pick the item once from the list and SellerDesk keeps the link. **Unlink** goes back to matching by name.

## Which account an order comes from

When an order arrives, SellerDesk plans it like this:

- If one account holds enough, the whole order comes from the account that holds the most.
- If no single account holds enough, the order is split, starting with the account that holds the most.
- If all accounts together hold too little, the alert says "Short" and how many are missing.

The plan shows on the alert, in **Orders**, in the order's side panel and on the hand-over widget.

Units planned for an order stay set aside from that account until its inventory file is newer than the hand-over. Two orders never point at the same items while the file still shows them.

## The Stock tab

- **Over**: offers listing more stock than your accounts hold. Lower the stock on Eldorado or move items.
- **Not matched**: offers with no item tied to them.
- **All offers**: every offer with its listed stock, the real total and one column per account.
- **Held, not listed**: items you hold with no offer, most valuable first.

The tab needs the shared server, like **Hand over**.
