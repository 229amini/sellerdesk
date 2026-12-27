# Stock

Stock puts what your game accounts hold next to what your offers promise. Each new order then tells you which account to hand it over from and how many, for example "From Alt 3".

SellerDesk doesn't read your game accounts. You keep one inventory file per account up to date with whatever tool you use, and SellerDesk reads the folder. It never changes your offers on Eldorado.

## Turn it on

1. Pick a folder on the server for the inventory files.
2. Mount it into the SellerDesk container read-only, for example `/srv/inventory:/stock:ro` under `volumes:` in `docker-compose.yml`.
3. Set `STOCK_DIR=/stock` in `.env` and restart the container.

With `STOCK_DIR` empty, Stock stays off and Offers shows no inventory.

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
- `value` is optional. It fills the game value column under **Not listed**, and prices coin items (see below).
- `type` is optional. It matters only for `coinItems` in `recipes.json`.
- `wallet.coins` counts as an item called Coins, for coin offers like "100K Coins".

SellerDesk picks up a changed file by itself, no restart needed. JSON files without an `items` object are skipped, so other files can live there.

## Items you make on demand

Some offers list what you could make, not what you hold: items you craft when an order comes in, or buy from an in-game shop with the account's coins. Put a `recipes.json` in the same folder and SellerDesk counts those too:

```json
{
  "craft": {
    "Yank Grenade": { "makes": 1, "needs": { "Rope": 5, "Explosive Compound": 10 } }
  },
  "buy": {
    "Shield Recharger": { "coins": 1560 },
    "Medium Shield": { "coins": 6000, "perDay": 3 }
  },
  "coinItems": ["Trinket"]
}
```

- `craft`: what one craft takes and how many it makes. An account can make as many as its scarcest material allows.
- `buy`: the shop price in coins, and the shop's daily limit if it has one. An account can buy as many as its coins pay for. An item with no daily limit is never flagged as over, since you can list it high and buy per order; SellerDesk tags its listed stock "shop".
- `coinItems`: item types or item names whose game value you hand over for coin orders, for games where coins can't be given to another player. Coin offers then count the value of those items, not the wallet, and the wallet goes to buying.

Each account crafts and buys from its own materials and coins. An item shows the extra under **You hold** ("+ 13 to craft"). Open the item and **You can fill** adds both up for each offer, with the split underneath ("items: 2 held + 13 to craft"). The account columns show free packs, then `+` the packs that account can make.

When an order needs more than the accounts hold, the plan says so, for example "From Main 3 (craft 2)", and the materials or coins it takes are set aside like held units.

Offers that craft from the same material, or buy with the same coins, are each counted as if they had the material to themselves. When all of them together need more than you hold, **Shared materials** under **Needs fixing** lists the material, how short you are and which offers use it. Those offers also carry a "shares Copper Coil" tag in the item column (the material's own offer says "needed for crafts"), and the counts on **Inventory** and **Needs fixing** include them.

Item types come from the `type` of each row in your inventory files; when your tool doesn't write a useful type, list the item names instead. Crafting counts one step: materials you'd have to craft first count only when you already hold them.

## Matching offers to items

An offer matches an item by name. Case, spaces and punctuation don't count, and "Magazine" matches "Mag". A bundle offer ("x30 Shield Recharger") counts 30 items per unit sold.

Offers that don't match show under **Inventory > Needs fixing**, at the bottom. Pick the item once from the list and SellerDesk keeps the link. To undo it, open the item under **Inventory > Everything you hold** and click **Unlink**: the offer goes back to matching by name.

## Which account an order comes from

When an order arrives, SellerDesk plans it like this:

- If one account holds enough, the whole order comes from the account that holds the most.
- If no single account holds enough, the order is split, starting with the account that holds the most.
- If all accounts together hold too little, the alert says "Short" and how many are missing.

The plan shows on the alert, in **Orders**, in the order's side panel and on the hand-over widget.

Units planned for an order stay set aside from that account until its inventory file is newer than the hand-over. Two orders never point at the same items while the file still shows them.

## Stock on the Offers page

- **Everything you hold** (in the **Inventory** menu): what you hold, biggest pile first, with who has it and how many you list. Type a name to find an item, or pick one account to see only its items in its own order. Click an item to see its offers.
- **Running low**: offers with 2 or more orders in 30 days whose stock on Eldorado, or whose items in your accounts, last less than 5 days at that pace. See below.
- **Not listed**: items you hold with no offer on sale, with what the game pays for them.
- **Needs fixing**: offers listing more than you hold, shared materials that run short, and offers with no item tied to them.
- **Gained and lost**: what each account gained and lost over a range (today, yesterday, 7 or 30 days, or dates you pick), item by item, with coins and the game value of each change.

Under each account's name you see how old its inventory is. It turns red after 6 hours. Click the name to sort by that account.

Item pictures come from the game's wiki (ARC Raiders only for now). The desktop app asks for each item once, by name, and keeps the pictures on your PC.

## Refill what sells

**Running low** starts with your best seller. Each row shows the units sold in 30 days, what you hold in all and on each account, what is listed and the price, and says which pile is short. Click a heading to sort by it.

Change the number under **Listed** with the arrows or by typing. It goes to Eldorado 6 seconds after your last change; Enter sends it now and Esc cancels.

A closed offer goes back on sale when you raise its stock here:

- With **Auto price** on, your server works out today's price by that offer's own rule and sends it with the stock. If no price can be worked out, nothing is sent and you get the **Open** button.
- With Auto price off, check the price in the row and press **Open**.

## List an item you hold

Click **Add offer** next to an item. A form opens under it with your free stock filled in, the item's picture, and a title and description copied from one of your own single-item offers with the item's name swapped in. SellerDesk also reads the sellers of that item and suggests one cent under the cheapest one with real stock, or the same price when that is under $0.03. Real stock means 100 or more.

Change what you like and click **Create offer on Eldorado**. SellerDesk sends nothing before that click. Eldorado's smallest order is $0.05, so for a cheap item the form says how many a buyer takes at least.

If you have a closed offer for the item, the button says **Reopen** and takes you to that offer.

The form needs at least one item offer of yours to copy from, and it gets pictures for ARC Raiders only.

## Gained and lost

Each time an account's inventory file gets a newer `updatedAt`, SellerDesk writes down what changed since the last one in `stock-history.jsonl`, next to `STOCK_FILE`. The report adds those changes up for the range you pick, so you can see what a farming session brought in or what a sale took out.

- Values come from `value` in your inventory files, so they're game values, not dollars. Coins count at face value.
- **All** adds your accounts together. Items you move from one account to another cancel out there.
- A file with an older `updatedAt` than the last one SellerDesk saw is skipped, so a stale copy put back can't show up as a gain.
- History starts the first time your server reads the folder with this version. Changes before that don't count.

The tab needs the shared server, like **Hand over**.
