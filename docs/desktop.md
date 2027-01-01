# Windows app

One installer gives you two things:

- **The alarm.** A red window opens above your game and an alarm sound loops until you answer. It listens to your [SellerDesk server](getting-started.md) through ntfy.
- **The dashboard.** Your whole shop in one window: offers, rank against other sellers, orders, sales and insights. It talks to Eldorado with your own Seller API key.

Use both, or either one alone. The dashboard needs no server.

| You want | You need |
|---|---|
| Dashboard only | This app and an Eldorado Seller API key |
| PC alarm | This app, plus a running SellerDesk server with ntfy as a channel |
| Both | All of the above |

The alarm won't hear Telegram, Discord or Pushover alerts. It listens to ntfy only.

## Install

You need Windows 10 or 11. You don't need admin rights or Python.

1. Download `SellerDeskSetup.exe` from the [latest release](https://github.com/229amini/sellerdesk/releases/latest).
2. Double-click it.
3. Windows may warn that it doesn't recognize the app, because the installer has no paid code-signing certificate. Click **More info**, then **Run anyway**. The source is in [`desktop/SellerDesk`](../desktop/SellerDesk), and you can [build it yourself](#build-it-yourself).
4. Fill in Settings. It opens by itself the first time.

From 1.6.3 on, SellerDesk updates itself. A few seconds after the dashboard opens, and every hour after that, it asks GitHub for a newer release. When there is one, a line at the top says so, with **What's new** and **Update now**. Update now downloads the new version, checks it against the SHA-256 checksum GitHub keeps for the release file, installs it and opens the dashboard again. Your settings and data stay. The **×** hides the line until SellerDesk starts again. You can still update by hand: run the new `SellerDeskSetup.exe` over the old one. Version 1.2.0 and older installed under an older name; the new installer moves your settings and data over and removes the old app.

## First-time settings

Open **Connections**, fill in the sections you need, then click **Save and start**. SellerDesk tests each connection before it saves.

**Alarm server**, for the PC alarm. Enter the same ntfy address, topic and token as your server's `.env`. For the dashboard alone, leave the topic empty.

**Eldorado key**, for the dashboard:

1. Open [Dashboard > Seller API](https://www.eldorado.gg/dashboard/seller-api) on Eldorado.
2. Name the credential and pick an expiry. The longest option is 365 days.
3. Click **Generate credentials**, then copy the Client ID and Client secret into SellerDesk.

Eldorado shows the secret once. SellerDesk encrypts it with your Windows account, so another user or a copied config file can't read it. This key can change your prices, so treat it like a password.

After that, the alarm starts each time you sign in. Open the dashboard from the Start menu: **SellerDesk**. Repeat these steps on each PC you use.

**Shared server**, under **Connections**. If you run the SellerDesk server, enter its API address and its `DASHBOARD_TOKEN`. Your server then reads the market once for all your PCs, and the **Finance** tab keeps one ledger they all share. Leave it empty and each PC reads the market itself, which can run into Eldorado's rate limit once two or three PCs are open. [Deployment](deployment.md#share-the-api-with-the-windows-app) shows how to publish the API.

The dashboard opens with what it showed last time. A line at the top says how old that is, like "As of 16:38". SellerDesk reads fresh numbers in the background, and until a section has them you can't send changes from it.

**Password**, at the end of **Connections**. SellerDesk seals the Eldorado secret, the server token and its copy of your last view with it. Each time the app starts, the dashboard opens empty and reads nothing until you click **Settings** in it and type the password. It locks again after 30 minutes without a click or key in the dashboard. A **Settings** window opened from the tray or the Start menu can change settings, but only the dashboard's own **Settings** unlocks the dashboard. If you forget the password, delete `config.json` in `%LOCALAPPDATA%\SellerDesk` and enter your keys again.

On a PC only you use, you can turn the password off: create an empty file named `no-password` in `%LOCALAPPDATA%\SellerDesk`. The keys are then protected by your Windows account alone, Settings stops asking for a password, and the dashboard opens filled in and never locks. If a password was already set, type it once more and SellerDesk drops it. Delete the file to require a password again.

**Alerts**, once the shared server is set. Turn all SellerDesk alerts off, or pick the kinds that reach you: new order, deadline, dispute, boosting, Eldorado news, connection and other events. Your server keeps the choice for your phone, chat apps and every PC. [Configuration](configuration.md#alert-switches) lists what each kind covers.

## Answer an alarm

Click **Got it**, or close the window. Both tell every device you saw it. Tapping **Got it** on your phone closes the window on your PC.

## Silence the alarm

If another app already rings for your orders, click **Alarm on** at the bottom of the sidebar. It turns to **Alarm off** and new orders stop ringing on this PC. Click it again to bring the sound back. You can set the same thing under **Settings > Sound**. The market estimate keeps running either way.

## The dashboard

The sidebar has five groups: **Today**, **Orders** (with Requests), **Offers** (with Ideas), **Money** (Sales and Finance) and **Insights** (Your shop and Customers). The pages of a group are tabs at the top. A new order prints as a ticket on the sidebar with its time left, or along the bottom of a narrow window.

The bell at the top right lists what needs you: orders to deliver, disputes, offers that slipped, offers out of stock. When nothing does, it says **All clear**.

### Today

- **Do now**: open orders, refused edits, offers out of stock or about to run out
- **Your shelf**: each live offer at its real place on the site, and what moved since the last check
- Sold today, offers on page 1 and what you owe in Finance
- **Price checks**: offers priced below or above the range this week's sales happened in, with a one-click price
- **Last 14 days** of sales, and items other sellers sell that your shop doesn't have

### Offers

![The Offers tab: a list of offers with place, price rank and stock, and a side panel comparing one offer with the top sellers](assets/app-offers.png)

Each offer takes one row:

- **Place** is where buyers find the offer in the site's default order. The arrow shows how far it moved since you opened the dashboard.
- **Sold 30 d** counts units and comes from your order list, with the number of orders under it.

The row of buttons above the list picks which offers you see: **Live**, **Running low**, **Not listed**, **Paused** or **Closed**. With Stock turned on, **You hold** shows what your game accounts have for each offer. Point at the number, or open the offer, to see it account by account.

**Columns** adds **Price rank**, **Lowest**, **Others sold at** and **You sold at**. The same four numbers are always in the offer's panel. Price rank counts sellers by price alone, and often disagrees with Place: Eldorado doesn't rank by price.

Type a new price or stock on the row. SellerDesk sends it 6 seconds after your last change, or right away when you press Enter. A price change over 50% asks you to confirm.

If Eldorado refuses an edit, the row turns red and keeps the value you typed. A line under it says what buyers still see and gives Eldorado's reason, with **Send again** and **Discard**. Changes go out one at a time, a couple of seconds apart, so a burst of edits doesn't trip Eldorado's rate limit. Each waiting row says where it is in line. If Eldorado still asks for fewer requests, nothing turns red: the whole line waits, a minute at first and longer if it happens again, and a note at the top says when it sends again. Esc on a row drops its change from the line. Once the line is empty, the app reads your offers again and checks each new price is there. If Eldorado still shows the old one, the row turns red too.

**Others sold at** shows the typical price other sellers sold the same item for this week, with the number of sales under it. Green means your price sits inside the range most of those sales happened in. Amber means you're below or above all of it. The panel's **Sales** tab draws that range on a line, with the cheapest listing, the usual range, the typical sale and your price marked and named under it. It offers **Set to** the typical price when there are enough sales to go on.

**You sold at** shows your own last sale of the offer in the last 30 days, and the highest price that still sold ("up to 0.45"). It turns amber when your price is above every price you've sold at. Under a price above that line the row says **Above your 0.45**, and so does the panel when you drag your mark past it or when **Set to** would go past it. The side panel lists **Your sales by price**: each price the offer sold at or sat at, how many sales it got, and how many days it was listed there. A raise that sold nothing shows up as a price with days and no sales. Days are counted only while SellerDesk is open.

Drag your mark along that line, or focus it and use the left and right arrow keys, to try a new price. The panel shows where it would place you among the listings and how far it is from the typical sale. The mark sticks to the typical sale, the cheapest listing and the ends of the usual range when you pass close to them. Nothing reaches Eldorado until you press **Save price**. **Cancel** or Escape drops it.

Sellers sell the same item in different bundle sizes: one offer is "100x Seeds", the next "1000 Seeds", another a single seed. Eldorado gives only the price of one unit, so SellerDesk reads the count from each offer's title (`100x`, `x500`, `1000 ...`, `... X200`). A title with no count is one item. Every price is worked out per item, then shown for as many items as one unit of your offer holds, so all of them compare with your price. The count it read for your offer sits above the line. If it's wrong, type the right one there. Insights' market list names the size its prices are for when it isn't one.

Click a row to open the side panel. It lists the other sellers the way a buyer sees them on the item's page: switch between **Recommended** and **Cheapest**, and press **Show 10 more** to go further down. Your own line is highlighted. With Auto price on, the seller it follows is marked, and a stock number turns grey when it's under your **Real stock from**. SellerDesk reads the list when you open the offer or switch the order.

Under the list, the panel compares your price, delivery time and ratings with the top 5 recommended sellers and names your biggest gap.

Under **Cost and auto**, type what one unit of the offer costs you and press Enter. The panel then shows what you keep from a sale after Eldorado's fee, in red if you sell at a loss. While you drag your price mark it shows what you'd keep at the new price. Price checks on Today and **Set to** stop suggesting a price below your cost. Costs live in the ledger on your shared server, so every PC sees them. Clear the box to remove one.

**Auto price** keeps the offer one cent under the cheapest seller with real stock, at the prices Eldorado shows under "Cheapest first". Turn it on in the side panel and your server checks on its own timer, raising or lowering the price. Against a seller at $0.01 or less it goes under by a fraction of a cent, because Eldorado takes up to 5 decimals there. An offer that comes back after selling out is checked within a few minutes. **Real stock from** decides which sellers count: anyone with less is ignored, since small stocks sell out fast. Blank means 100. Raise it for items that sell in bulk, lower it for ones nobody holds many of. **Lowest price** is a floor; the price also never goes under your cost or Eldorado's smallest order ($0.05 for the minimum quantity). With no seller above the bar, the price stays. The panel shows the seller it follows and the last move.

**Who delivers it** lists your team. Click the members who hand this item over: its orders ring their phones and yours, and nobody else's. It shows up once your alert server has a team (see [Channels](channels.md#team-orders)). Members see the offer's title and the quantity.

**Bulk edit** changes one game's prices by a percentage, or its delivery time. You review the list before it sends.

Eldorado closes an offer when its stock runs out. Under **Closed**, type a price and a stock above 0 on the row, then click **Reopen offer** in the side panel. The app sends the stock first, because Eldorado refuses a price on an offer with none, then the price. Some offers need a minimum stock to meet Eldorado's minimum order value; the red line names it.

### Stock

Stock is part of Offers once your server has it turned on (see [Stock](stock.md)). **Running low** and **Not listed** sit next to **Live**; the **Inventory** menu holds the other three lists. **Everything you hold** lists what your game accounts hold, biggest pile first, with who has it and how many you list. Click an item to see its offers. **Not listed** shows items with no offer on sale: click **Add offer** and SellerDesk fills in a new one with your stock and a price from the market. **Needs fixing** collects offers that list more than you hold and offers SellerDesk couldn't tie to an inventory item by name: pick the item once from the list. **Gained and lost** shows what each account gained and lost over a range you pick, with the game value of each change.

### Orders

Open orders and the last 30 days, with each item's picture, buyer, quantity, price per unit (**Each**), total, deadline, review and dispute. Type in **Find an item** (or press Ctrl+F) to show only the orders for one item. **Mark delivered** and **Extend** act on a real order, so both ask a second time.

Write a note on a buyer in the order's side panel, like "big orders" or "slow to reply". You'll see it under their name in Orders and Customers, and on the alarm when they order again. Notes need your shared server and every PC shares them.

### Requests

Buyers post boosting and custom requests that every seller of the game can answer. Your shared server reads them every 10 seconds, prices each one from your rules and lists it here. The tab needs the shared server.

Each row shows what the buyer asked for and your price. Click **Send** to answer at that price, or click the row to read the request and type your own price and delivery time in the panel. Once your offer is out you can change it, or withdraw it from the **...** menu. **Prices and rules** sets your price per level range, per million coins, or from your item offers for custom requests.

Start in **Simulate**: your server prices every new request and sends nothing, and **Sent** shows what it would have sent. **Go Live** sends real offers by itself, only for the kinds of request you turned Auto on for.

**Skip** moves a request you don't want out of **To answer** into **Skipped**, and Live leaves it alone. **Undo skip** brings it back. **Hide as spam**, in the panel's **...** menu, does the same for spam. When a buyer buys a request from you or someone else, your server closes it and it drops out of To answer. **Block** in the same menu stops anything going to that buyer by itself.

**Stats** counts what came in, what went out and what sold, for today, 7 days and 90 days. **Why am I losing?** lists the requests a buyer gave to another seller, with the winning offer next to yours, and says how much more expensive you usually were.

In **Prices and rules**, a level kind can open a **Full table** with a price and delivery time for each exact request. **Ask the AI** copies your prices for any AI chat and reads its answer back; you see every change before it is used. Step 3 takes up to five message versions that take turns, or no message at all.

### Sales

![The Sales tab: totals, a daily chart, best sellers and items worth bringing back](assets/app-sales.png)

Pick 7, 30 or 90 days:

- **Sold** counts orders by the day the buyer paid.
- **Net income cleared** is money Eldorado has settled. Orders take about 5 days to clear, so the card also shows what's still on its way.
- **Best sellers** ranks your items and shows each one's state today. **Profit** takes Eldorado's fee and your cost off what they sold for. It stays blank until you give the offer a cost.
- **Worth bringing back** lists items that sold in the last 90 days but are gone, paused or nearly out.

### Customers

From your own orders of the last 90 days:

- **Top cards**: how many buyers you had, how many came back and what share of your sales they brought, the average order, and the usual gap before a buyer orders again.
- **When orders come in**: a grid of weekday by hour in your local time. Darker cells had more orders.
- **Best buyers** ranks buyers by what they spent, with how often they buy and what.
- **Worth watching** lists buyers with disputes, bad reviews or more than one cancel. A cancel for your late delivery doesn't count against the buyer.
- **Bought together** pairs items the same buyers bought.

### Finance

Finance needs the shared server. It records whose stock each sale was, so you can settle with the people you sell for.

1. Click **Add person** and give each person a name.
2. Under **To assign**, pick an order and click a person on the left, or press the number beside their name. Tick several orders to give them together. Each row also suggests the three likeliest people for the item, and **More** opens a list of everyone. **Undo** (or Ctrl+Z) takes it back. The up and down arrows move between orders, and Space ticks one. To split an order, click **Split**: each person gets a **−** and **+**, **All**, **Rest** (the units nobody has yet) and **Half**. Click **Save**, which stays at the bottom of the panel.
3. **Per person** shows one person's orders in a table; pick the person on the left. Type in **Find an item** (Ctrl+F) to keep only the orders of that item. The totals above the table count what you found, while **Settle by dates** and the exports still cover all their orders. Click an order to fix who it belongs to.

The list on the left shows what you owe in total and to each person, biggest debt first. Click a person to see all of their orders in the main part of the page, with the date, units and their share of the money. Click an order there and the split opens right under it, so units given to the wrong person can be moved with **All**, **Rest**, **Half** or **−** and **+**, then **Save**. Payments and the Excel export stay in the panel on the right.
4. Click a person to see what they earned, what you paid, and what you still owe. Under **Settle by dates**, pick the days: the panel shows their orders and share for those days, and **Settle** records that amount as a payment. The next range starts the day after their last settlement, and the panel warns you when the days you pick were already settled. **Other payment** is for anything else, like an advance.
5. **Export to Excel** writes their work list for the same days: each order with their units and share, then their payments and balance. **Export**, above the list of people, writes one sheet per person and a summary. **Copy as image** makes a picture of the same orders, with what they earned and what's theirs after fees, copies it so you can paste it into a chat, and saves it in Downloads.

Until you set up fees, a share counts the money after Eldorado's fee. Eldorado's order API carries no fee, so your server reads it from Eldorado's sales export once an order clears, about 5 days after the sale. Until then it estimates the fee from your recent sales and marks the amount **est**.

#### Fees

Open **Fees** next to **Per person** to list the fees you take before you share an order: Eldorado's own cut, your withdrawal cost, your management share, or any other. Each fee has one rate for items and custom requests, and one for currency. Click **Start using fees** once to switch the ledger over. From then on every order pays every fee; set a fee to 0 to stop it.

To count an offer's orders at another price, open the offer on Offers and type the price under **Price per unit for the fees**. Ten guns sold at $1.20 and set to $1.10 pay their fees on $11 and share the rest. The price counts for orders placed from the moment you save it. Earlier orders keep the price the offer had when they were placed, so changing or clearing it never moves them.

To count one order at its own price, type it in the **Each** column under **To assign** and press Enter. In a narrow window, or for an order you already gave, open the order and use the same box there. An order's own price comes before its offer's.

You can leave a person out of these prices. Open the order's split and turn on **Buyer's price** beside their name: their units count at what the buyer paid, the fees come off that, and nobody else's share changes. To do it for every order from now on, click the person and turn on **Always the buyer's price**. A single order can still go the other way in its split.

All fees come off the same starting amount: on $100 with 15%, 2% and 5%, the people share $78. The order lists show each order's own amount, or the price you set for it, with no fees taken. The fees come off in the person's balance, where **Earned after fees** and **You owe** count them. **Settle by dates** and the Excel export show the sales, each fee and the share. **What the fees took** adds up each fee over the last 90 days, so you can see your management share.

Changing fees later changes only orders you haven't settled. A settled order keeps what you paid for it, and removing that settlement lets it follow the fees again.

#### Team

With a team on your alert server, **Team** next to **Fees** has a column for each member with the items they deliver. **Pick items** opens your offers with a box to tick for each, so you can give someone many at once. The x takes one off. An item can have several members; the first to take an order gets it. **Nobody yet** holds the offers whose orders ring only you, with **Give to** on each.

Under a member's name, pick the person they stand for in Finance. When a member takes an order, that person gets all its units, as long as you haven't given any of them to someone. Orders taken by a member with no person stay under **To assign**.

If the member gives the order back, SellerDesk removes those shares. It keeps them if you changed them by hand or already settled the order.

You still get the **Hand over** reminder for an order a member took. It names the member, and so does the **Hand over** list. The order takes nothing from your own stock.

### Insights

![The Insights tab: suggestions, a chart of sales by hour, and a table of what sells on the market](assets/app-insights.png)

- **Top cards** show money lost to late delivery, your real delivery time against your promise, repeat buyers and reviews.
- **Worth doing** suggests moves, such as a price with room to rise or stock about to run out. SellerDesk changes nothing by itself.
- **When buyers buy** charts sales and late cancellations by hour, in your local time.
- **Selling on the market** estimates demand. See the next section.
- **Did your price changes help?** takes each price change and counts the offer's orders in the days before it and the same number of days after, up to a week, with the site place before and now. **Helped** means more orders after, **Fewer orders** means fewer, and **Too soon** means fewer than three days have passed. Other things move sales too, so read it as a hint. It needs a few days of data.

### Ideas

Your server reads a list of shops every hour and estimates what each one sold from its stock falls. **Ideas** compares those sales with what you hold and list. It needs a shared server.

**Sell now** lists items your game accounts hold, other shops sell and buyers can't get from you, best earner first. It needs [inventories](stock.md). **Goes for** is a little under what the item sold at, and never above the cheapest shop you watch. The weekly amount counts what you hold or what others sell in a week, whichever is smaller, before Eldorado's fee.

**Worth farming** lists what sells well and none of your accounts hold. Without inventories you see one list: what the shops sell and you don't.

**Add to list** saves an item for later. It is on **Sell now** and in the new-offer form of an item you hold. From the form, a title, description, price or stock you changed is saved too, and `review.json` carries it as `wanted`. **To list** shows what you saved. From there you can open the form, reopen a closed offer or remove the item. The list is kept on this PC, in `drafts.json` beside the settings.

A script or an assistant can work through the list with two commands. They use the key saved in Settings and need your shared server, and they refuse to run while a password locks the app.

- `SellerDesk.exe --drafts review FOLDER` reads today's sellers, what you hold and the pictures, and writes `review.json` into the folder with a price, a title and any problems for each item. It sends nothing.
- `SellerDesk.exe --drafts publish FILE` lists the entries in a JSON file: `[{"key": "ducttape", "price": 0.02, "quantity": 50, "title": "...", "description": "..."}]`. Use `{"key": "ducttape", "skip": "why"}` to leave one on the list with a note. It checks your stock and your live offers again first, never sends an offer twice, and writes what happened to `FILE.result.json`.

**Fill in**, or **Add offer** on the other lists, opens a form under the item, filled in from one of your own offers of the same kind, with the item's name swapped into the title and description. Check the price and stock, change anything you like, and click **Create offer on Eldorado**. Eldorado won't list an offer without a picture, so the form fetches the item's icon from the ARC Raiders wiki, puts it on a dark square and uploads it with the offer. An item whose offer is closed says **Reopen** and takes you to that offer.

Price ideas are on **Offers**, under the price box. **Raise to** and **Lower to** come from this week's sales, or from the shops you watch when there are too few sales. A click types the price into the box, and Esc cancels it. You see none on offers with Auto price on, below your cost, past your highest sale, or when the price would halve or double yours.

**Whole market** opens the public market list, which needs no server.

**Shops you watch** lists the shops. Add one by username or profile link. The server also adds the top 20 shops of each item type every 6 hours, and keeps them while they are offline. A shop you remove stays out.

Sales show after the server has read a shop twice, so give a new list a day or two. Offers that claim more than 5,000 in stock are left out of the estimate, because that stock is fake.

Click the star next to a shop to follow it closely. A starred shop is read every 10 minutes (`RIVALS_STAR_MINUTES`), its fake-stock offers count when they fall by 200 or less between two reads, and a click on its row lists what it sold in the last 7 days, bundles included. Shops you add by name start starred.

### How the market estimate works

Eldorado publishes no sales numbers per item. So every 30 minutes SellerDesk reads the first 1,500 public offers of each listing you sell in, and counts each time another seller's stock falls.

Each row shows the cheapest price listed right now, and two numbers from the falls themselves:

- **Typical sale** is the middle price of the sales it saw, one vote per sale. Price near this number when you list the item. The cheapest offer often sits there with no buyers.
- **Most sales** names the offer that sold most and its price. Click it to open that offer on Eldorado and compare its delivery time and ratings with yours.

Both start empty and fill in after the second check.

Read it as a hint. Stock also falls when a seller edits it by hand, and SellerDesk sees only the top of a large listing. The list labels itself **Early** until it has a few days of data. Without a shared server it keeps collecting while the alarm runs on this PC, even with the dashboard closed. With one, the server collects for all your PCs around the clock.

## Change settings

Click **Settings** in the dashboard, or open **SellerDesk settings** from the Start menu. **Colours** there has five dark looks (Charcoal, Midnight, Plum, Graphite and Petrol) and Light. The moon and sun button switches between Light and the dark look you had.

The dashboard picks its size from your screen, larger on a 1440p or 4K monitor. Press Ctrl and + or - to change it, and Ctrl and 0 to go back. Each PC keeps its own size.

**Buyer messages** holds the thank-you texts your server writes in the order chat, and their on/off switch. Like **Alerts**, it needs the shared server address and token under **Connections**.

To use your own alarm sound, add a path to a `.wav` file as `"sound"` in `%LOCALAPPDATA%\SellerDesk\config.json`, then restart the app.

## Known limits

- Rank, lowest price and **Match** work for offers priced in USD. Public listings show USD only, so the other offers show **USD only** in those columns.
- Sales totals add up every order as USD.
- Eldorado has no call for all your currency offers, so the dashboard asks per game your item offers are in. A seller with currency offers only won't see them yet.
- Eldorado's API has no balance or offer photo calls, so the app doesn't either. Chat messages go from your server through TalkJS; see [Configuration](configuration.md#chat-messages).
- The maintainer has tested price edits, stock edits, pause, resume and **Reopen offer** on a live account. Deliver, extend and **Bulk edit** follow Eldorado's API reference but haven't run on a live account yet. Try them on a cheap offer first.

## Uninstall

Open **Settings > Apps > Installed apps**, find **SellerDesk**, and click **Uninstall**. That removes the app, its settings and its log.

## Troubleshooting

SellerDesk writes a log to `%LOCALAPPDATA%\SellerDesk\sellerdesk.log`.

| What you see | What to do |
|---|---|
| No `connected` line in the log | Your ntfy address or token is wrong |
| `connected`, but no alarm | The app's topic differs from `NTFY_TOPIC` on your server |
| Dashboard says it needs WebView2 | Install the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Windows 11 has it already |
| `401` from Eldorado | The key has a typo or has expired. Generate a new one and enter it under **Settings > Connections** |
| `429` from Eldorado | You've hit Eldorado's rate limit. SellerDesk slows down, so wait a few minutes |
| A price is refused | Eldorado takes 2 decimals, or up to 5 below 0.01 |
| The taskbar shows an old icon after an update | Sign out of Windows and back in |

## Build it yourself

You need the [.NET SDK](https://dotnet.microsoft.com/download) and the .NET Framework 4.8 Developer Pack.

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

The result is `desktop\dist\SellerDeskSetup.exe`. On a tagged release, GitHub Actions runs this same script and attaches the exe.
