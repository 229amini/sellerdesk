# Changelog

## 2.3.1

- **Finance > Copy as image** no longer freezes the window for a second, or fails to copy, when a dock or clipboard manager is running.

## 2.3.0

- **Auto price** follows sellers below one cent. It used to round every price to a whole cent, so items such as ammo went back up to $0.01 while others sold at $0.0011. Update the server.
- The new-offer form of an item you hold has **Add to list** next to **Create offer on Eldorado**. The item waits on **Ideas > To list** with anything you changed on the form.
- **Orders > Hand over** names the team member who took an order and no longer tells you which of your accounts to hand it over from. Such an order stops holding back your own stock. Update the server too.
- Right-click an order on the **Hand over** widget to open it on Eldorado or copy the buyer's game ID. The ID comes from the order form when it looks like an Embark ID (Name#1234), otherwise from what the buyer wrote in the order chat, and the copy choice is there only when one was found. When the buyer wrote a different ID in the chat, the menu has both. Update the server and the talk helper too.
- **Copy** for the AI price prompt no longer freezes the window for a second when a dock or clipboard manager is running.

## 2.2.0

- **Finance**: the price per unit of an order is back on its row under **To assign**, in the **Each** column. You can leave a person out of it: with **Buyer's price** on beside their name in the split, their units count at what the buyer paid and the fees come off that. Everyone else stays on your price. **Always the buyer's price** in a person's panel does it for every order placed from then on. Update the server and every PC, because an older app settles with the old numbers.
- The **Hand over** widget names the team member who took the order. It names your game account only when no member has the order. Update the server.
- **Team**: when the member who took an order says it was handed over, that counts as your Done and the reminder goes away. The alert server has to report it.
- **Finance**, To assign: pick an order and click a person on the left, or press the number beside their name. Each person keeps their number. Tick several orders to give them together, with one Undo. Rows are one line high, and the split panel opens only when you press **Split** and lists only the people on that order. Each row suggests the three likeliest people for the item, and **More** opens a list of everyone.
- **Team** is one table: a row per item, a column per member, a tick where they meet. Every offer is listed, paused and closed ones too, with closed ones at the end. Items nobody delivers come first. Click a member's name to see only their items, or tick several items to give them together. With a large team or a narrow window the item names stay readable and the members scroll sideways. Who each member is in Finance moved to **Members**, and the table shows them by that name instead of their phone number. So do the hand-over reminder, the **Hand over** widget and the notices of an alert server that takes names; update the server too. Every item a member has delivered is ticked for them on its own, ten minutes after the order went to them in Finance. Untick one and it stays off.
- **Per person** shows one person at a time in a table; pick them on the left. The columns side by side are gone. **Find an item** above the table (Ctrl+F) keeps only the orders of that item, and the order, unit and money totals follow it. **Settle**, **Copy as image** and **Excel** sit on one line. Opening an order there no longer squeezes the table in a narrow window.
- **Offers**: a change Eldorado refuses because you are offline waits and goes out by itself once you are back. If the lowest price moved in the meantime, it asks you first. Changes you made are kept on this PC, so closing or updating the app doesn't lose them. They go out after the next start, unless the offer or the market changed in between; then the app asks first.
- **Running low**: notes about a change no longer stretch the row. They stand under the item's name, with **Stop** or **Discard** beside them.
- **Requests**: the Off, Simulate and Live switch moves as soon as you click it and says when it waits on your server. It used to stay on the old mode until the whole list was read again, and an older read could flip it back.
- The app uses far less internet with a shared server. The server packs its answers and sends only what changed since the last read, where every read used to fetch everything again. Update the server too; an older server or app keeps working the old way.
- On a slow line, small reads no longer wait behind big ones until they time out.
- **Orders** says which game account to hand over from only while an order is open or waits on **Hand over**. Delivered and canceled orders no longer show it.

## 2.1.1

- The **Hand over** widget shows up right after an update or a restart. Its list could get stuck behind the open alarm connection, and an order already waiting then stayed out of sight for up to an hour.

## 2.1.0

- **Settings > Colours** has six looks: Charcoal (the new default), Midnight, Plum, Graphite, Petrol and Light. Petrol is the 2.0.0 look. The alarm, the island and Settings follow your pick.
- **Finance** puts what you owe at the top left, with **Add person** and **Export** under it and the people in one list below, biggest debt first. Orders get the rest of the page.
- Stock is part of **Offers**. Switch between **Live**, **Running low**, **Not listed**, **Paused** and **Closed** in one row; **Inventory** opens the full list, **Needs fixing** and **Gained and lost**.
- **Offers** shows what you hold next to what you list, and the panel splits it by game account with the age of each count.
- **Requests** is a table. Send at the suggested price from the row, or click the row to read the request and change the price.
- **Ideas** answers two questions. **Sell now** lists what your accounts hold, other shops sell and you don't list, with what a week of it could bring in. **Worth farming** lists what sells well and none of your accounts hold. **Fill in** opens the finished form right under the item.
- **Add to list** on **Sell now** saves an item for later. **To list** keeps them with a note on any that didn't go up. Two commands, `--drafts review` and `--drafts publish`, let a script or an assistant check the whole list against today's sellers and your stock, then list what passes. See [docs/desktop.md](docs/desktop.md).
- A new offer is copied from one of yours that has a full description. It used to pick the plainest title, which could be an offer with no text at all.
- A price idea sits under the price it is about, on **Offers**: click **Raise to** or **Lower to** and it is typed into the box, so Esc still cancels it. Offers with **Auto price** on get none, and neither does a price under your cost, a raise past your highest sale, or one that would halve or double yours.
- What an item goes for in **Ideas** is never above the cheapest shop you watch. One odd sale could put it at ten times that.
- **Customers** moved to **Insights**, and the market list is on **Ideas** under **Whole market**.
- Rows in **Offers** and **Running low** are all the same height, with boxes and numbers on one line. Boxes lost their outlines, and names keep their room in a narrow window or with all the columns on.
- **You hold** is one number. Point at it to see what each game account has and how old the count is.
- The list of sellers in an offer's panel is tighter, so more of them fit.
- **Change many** is now called **Bulk edit**.
- **Settings** has a side menu: **Colours**, **Sound**, **Alerts**, **Buyer messages** and **Connections**. Each colour shows a small picture, texts for first-time and returning buyers sit side by side, and every key and server address is under **Connections**.
- **Settings** no longer closes itself while it reads your alert switches from the server.
- **Team** on **Finance** gives each member their own items. An order rings you and the members who deliver that item, where it used to ring the whole team. **Pick items** gives someone many at once, and the offer's panel shows **Who delivers it**. Offers that rang the team before still ring everyone until you change them. Your alert server has to read the new `members` list; see [docs/channels.md](docs/channels.md#team-orders).
- **To assign** puts the member who delivers an item first.
- Text has the same smooth edges everywhere. Some of it had coloured fringes.
- **Check now** shows that it is reading, then says whether everything is up to date or why it couldn't check.
- Switching between **Sellers**, **Sales** and **Cost and auto** keeps your place in the panel.
- The panel on **Finance** closes with its x, Esc or a second click on the same order.
- The buttons under an offer fit on one row: **Set to**, **Match** and **Pause**.
- When you are offline on Eldorado, the shelf on **Today** says so. It used to say you had no live offers.

## 2.0.0

- The whole dashboard has a new look, in Dark and Light, and a sidebar with five groups: **Today**, **Orders**, **Offers**, **Money** and **Insights**. Every page is still there, as a tab at the top of its group.
- **Today** starts with what to do now, next to a shelf that shows each offer at its real place on the site and what moved.
- **Offers** shows five columns: offer, place, price, stock and units sold. **More columns** brings back price rank, Lowest, Others sold at and You sold at, and SellerDesk remembers your choice. The four numbers are always in the offer's panel.
- The highlighted price on an offer is the one this week's sales support. **Match lowest** shows the price it would set and warns you when that is below your cost.
- A change Eldorado refused now says what buyers still see.
- A new order prints as a ticket on the sidebar, with a small parcel that gets nervous as the deadline comes closer. It holds still if Windows is set to show less motion.
- **Requests** has one list of folders on the left, and Hide, Block and Withdraw moved into a **...** menu on each card.
- Alerts moved from the strip under the tabs into the bell at the top right. Long explanations wait behind a **?**.
- Rows in Orders, Sales, Finance and Insights open with Enter.
- Lists show an offer by its item name with the rest of the title on one quiet line, so rows stay short. The whole title is in the offer's panel.
- Finance shows everyone you share with at once. The list used to scroll inside a small box.
- Clearing a price or stock box and pausing no longer sends the last digit it held. Clearing 120 went through 12 and 1, and that 1 used to go out as your stock.
- A save made while your PC is offline says so. It used to stay on "Saving", and that part of the app ignored every click until you restarted it.
- An unexpected error while sending turns that row red and the next change goes out. A click made while another save runs waits its turn.
- If Windows ends the browser behind the window, the page opens again by itself and keeps your edits.

## 1.37.0

- **Stock** has a new list, **Running low**: offers that sell and last less than 5 days, either on Eldorado or in your game accounts. Best sellers come first, and you can sort by units sold, what you hold, what is listed or the price. Each game account has its own column with how old its inventory is.
- Change an offer's stock right there with the arrows or by typing. An offer you changed stays in the list until you leave it.
- Raising the stock of a closed offer there puts it back on sale. With Auto price on, your server works out today's price first and both go out together. With it off, you check the price and press **Open**.
- **Offers** sorts again when you pick an order. An edit kept on any row, like new stock on a closed offer, used to freeze the whole list without saying so.
- **Sold 30 d** on Offers counts units, the same as on Stock. Point at the number for the orders.

## 1.36.1

- The seller list shows on closed and paused offers too, so you can see the market before you reopen one. It used to vanish as soon as your last unit sold.
- **Auto price** checks an offer within a few minutes of it going live again instead of leaving it at its old price until the next pass, and tries once more a minute after a failed read.
- **Real stock from** is 100 when you leave it blank, however few you hold. With fewer than 10 of your own it used to be 10, so a seller with 26 units could pull your price down to your lowest.
- Auto price passes start on a fixed beat. The time a pass took used to push the next one back.
- The server log says why a price stayed where it was: the seller it follows, their price and their stock.

## 1.36.0

- Every item on the **Stock** tab has a picture now, listed or not. SellerDesk gets them once from the game's wiki and keeps them on your PC. A blueprint shows the item it makes on blue. ARC Raiders only for now; other games show the item's first letter.
- Each game account has its own column, so you can compare piles straight down and sort by one account. The account's name also says how old its inventory is, in red after 6 hours.
- **Add offer** moved into the **Listed** column and stays quiet until you point at the row. An arrow marks the items you can open to see their offers.

## 1.35.0

- **Stock** opens with one table of what you hold: biggest pile first, who has it, and how many you list. You can search it or narrow it to one account, and a click on an item shows its offers.
- **Add offer** on an item you hold fills in a new Eldorado offer with your stock, the item's picture and a price just under the cheapest seller with real stock. You check it and click **Create offer on Eldorado**.
- **Needs fixing** replaces Over and Not matched. It lists offers with more stock than you hold, materials that run short and offers with no item, and a click opens the offer.
- New offers set the fewest items a buyer can take, so items under $0.05 go up without a refusal from Eldorado.
- In Opportunities, the picture now shows in the **Add offer** form when it arrives late. A new offer copies from a single-item offer before a bundle.

## 1.34.1

- The server sends its calls to Eldorado through one line, one at a time. The market check, rival shops, auto price, requests and messages each had a line of their own before, and together they ran into Eldorado's rate limit. Your price changes and offers to buyers go first.
- A read refused by the rate limit goes again after the wait instead of ending the whole market check, so your places on the site stay fresh.

## 1.34.0

- The offer panel lists the other sellers the way the item's page on Eldorado does. Switch between **Recommended** and **Cheapest first**, and press **Show 10 more** to go further down. Each line has the price, stock, delivery time and rating. With Auto price on, the seller it follows is marked.
- Your place on the site now comes from that same page. It used to come from a listing in another order, so the place, the page number and the top 5 it compared you with weren't what buyers saw. Expect the numbers to jump once.
- **Auto price** compares you with the prices Eldorado itself shows under "Cheapest first". It used to work out a price per item from rival titles, and a title like "x150 ducks=1.05M" read as 150 lots dropped your price to your lowest price for no reason.
- Auto price reads the list only as far as the first seller with real stock, so it asks Eldorado for much less.

## 1.33.0

- **Ring the team** in an offer's side panel: orders for that offer also ring your team on your own alert server, if it has teams. You turn it on per offer, and both PCs share the choice. Members see the offer's title and the quantity; the price and the buyer's name stay with you.
- The first member to take an order gets it in Finance. Link each member to a person under **Finance > Team**. SellerDesk leaves shares you set by hand alone, and takes a member's shares back when they give the order back, unless you changed or settled them.
- The **Hand over** reminder and the list on your screen name the member who took the order.
- [Channels](docs/channels.md#team-orders) has the messages your alert server needs.

## 1.32.0

- The dashboard opens with what it showed last time instead of empty pages. A line at the top says how old it is ("As of 16:38"), and each section switches to fresh numbers as SellerDesk reads them.
- While a section still shows old numbers, you can't change prices or stock, deliver, settle or send offers from it. Those buttons come back with the fresh numbers.
- SellerDesk keeps that copy on your PC, encrypted with your Windows account. If you set a password, it seals the copy with it and shows nothing until you type it.
- A person's panel on Finance no longer scrolls sideways when a payment has a date range or a long note. The payment's date now sits under what it paid for.

## 1.31.0

- **Price per unit for the fees** on an offer now counts from the moment you save it. Orders placed earlier keep the price the offer had then, settled or not; before, a new price moved every order you hadn't settled. To change an earlier order, set its own price on Finance.

## 1.30.2

- Stock tab, clearer at a glance. Materials that several offers run short of together now count on the **Over** label ("Over 1 · 1 shared"), in the first tile and on the Stock tab count.
- Offers in such a group carry a "shares Copper Coil" tag in the item column; the material's own offer says "needed for crafts".
- **Shared materials** has a proper card header, a "short 24" tag per material, and folds long lists.
- **You hold** shows the craft and buy split underneath instead of only on hover. The account columns count packs, like **You hold**, so "+3" on a pack of 3 means 3 packs.
- Shop items with no daily limit carry a "shop" tag next to their listed stock, and large numbers get thousands separators.
- Number columns have fixed widths, so offer and item names keep their room on narrow windows.

## 1.30.1

- Stock: shop items with no daily limit are never flagged as over and stay out of **Shared materials**; you list them high on purpose and buy per order. The Stock tab marks them "shop".
- Coin orders planned before 1.30.0 no longer hold back wallet coins once `coinItems` is set, so those coins count for buying again.

## 1.30.0

- Stock counts items you make on demand. A `recipes.json` next to the inventory files lists what you craft and from which materials, what you buy in the game's shop and for how many coins (with its daily limit), and which item types you hand over for coin orders (see docs/stock.md).
- **You hold** is then held plus what each account can craft or buy; hover it for the split. The account columns show `+` what that account can make.
- Orders plan crafting and buying too, for example "From Main 3 (craft 2)", and set the materials or coins aside so the next order doesn't count them again.
- **Shared materials** on **Over**: offers that craft from the same material, or buy with the same coins, and can't all be filled at once.
- With `coinItems` set, coin offers count the game value of those items (trinkets, say) instead of the wallet, for games where coins can't be handed over.

## 1.29.1

- Windows: an empty `no-password` file in `%LOCALAPPDATA%\SellerDesk` turns the password off on that PC. The dashboard opens without it and never locks; the keys stay encrypted for your Windows user (see docs/desktop.md). Without the file nothing changes.

## 1.29.0

- **Gained and lost** on the **Stock** tab: pick today, yesterday, 7 days, 30 days or your own dates and see what each game account gained and lost, item by item, with coins and the game value of each change. **All** adds the accounts up, and items you moved between your own accounts cancel out (see docs/stock.md).
- Your server writes the history itself each time an inventory file changes, with or without a dashboard open. An inventory file older than the last one it read is skipped.

## 1.28.0

- Stock. Point your server at a folder of inventory files, one per game account, and SellerDesk puts what you really hold next to what your offers promise (see docs/stock.md). You keep the files up to date with your own tool; SellerDesk only reads them and changes nothing on Eldorado.
- Each new order says which account to hand it over from and how many, for example "From Alt 3", on the alert, in **Orders**, in the side panel and on the hand-over widget. One account gives the whole order when it can; otherwise the order splits. "Short" means your accounts hold too little.
- Units planned for an order stay set aside until that account's inventory is read again, so two orders never count the same items.
- New **Stock** tab: offers listing more than you hold, offers with no item tied to them (pick it once from the list), every offer with one column per account, and items you hold with no offer.
- Chat messages after a server outage: a thank-you or confirm that comes too late is dropped, not sent hours later, and the greeting goes only into an empty chat.
- Fixed: after a long outage the chat helper could stay stuck on a dead session until restarted.

## 1.27.0

- Auto price, in an offer's side panel on **Offers**. Turn it on and your server prices the offer one cent under the cheapest seller with real stock, every 30 minutes. It raises your price as well as lowering it, so an offer no longer sells out at a price far under the market.
- **Real stock from** sets which sellers count. Sellers with less stock are ignored, because they sell out fast and you would end up at the bottom of the list once they're gone. Leave it blank for 10 when you have fewer than 10, else 100. Very large stocks count like any other: if you sit above them, buyers never get to you.
- **Lowest price** is a floor the rule never goes under. It also never goes under your cost (if you set one) or Eldorado's smallest order of $0.05.
- When no seller has enough stock, the price stays where it is. The panel shows which seller the price follows, when it last checked and the last move.
- Bundles ("x30 ...") are compared per item. For a kind that holds many items, like Other, rival offers are matched by the item's name in their title; you can change the name in the panel.
- It needs the shared server. `AUTOPRICE_MINUTES` changes how often it runs, `AUTOPRICE_ENABLED=false` turns it off (see docs/configuration.md).

## 1.26.0

- Hand-over widget on Windows. When you mark an order Delivered on Eldorado, a small list opens in the bottom-right corner, on top of every window, even with the dashboard closed or locked. Each row shows the offer's picture, the item and how many. Tick the round box when you've given it in the game: the row goes away on every PC, like **Done** in **Orders**. When nothing is left, the list closes.
- Drag the list by its header to put it anywhere; it stays there after a restart. The arrow folds it to one line.
- After the hand-over minutes (10 by default) a row turns red and says overdue. The Windows reminder popup for hand-over is gone; your phone still gets it.
- Click an order's picture to open it on Eldorado.
- The list works with the alarm sound switched off too. It needs the shared server and an ntfy server. With access control, the token needs the new `<topic>-handover` topic (see docs/channels.md).
- Hand-over reminders on the phone are a plain popup every 10 minutes, no longer a ringing alarm.

## 1.25.2

- When you type the password in the dashboard's **Settings**, Settings closes by itself and the dashboard fills in where it is. The window no longer closes and opens again.

## 1.25.1

- Fixed: after you typed the password, the dashboard stayed blank. Close and open it again once after this update.

## 1.25.0

- Password lock. You choose a password under **Settings**, **Eldorado key**. SellerDesk seals your Eldorado secret and server token with it. When you open the app, the dashboard stays empty and reads nothing, not even the history saved on this PC, until you type the password in **Settings** from the dashboard. The app doesn't ask for it at start.
- The dashboard locks itself again after 30 minutes without a click or key in it, and each time you close the app.
- Alarms ring with the order's details while the app is locked. The buyer note on an alarm comes from the last time the unlocked dashboard read your server.
- After you update, the dashboard stays empty until you set a password in **Settings**, **Eldorado key**.

## 1.24.0

- Sort any table by clicking a column heading: numbers and dates go highest first, names A to Z. Click again to flip it, a third time to go back to the usual order. Each table keeps its order after a restart. On **Offers** the headings and **Order by** are the same setting, which now also covers Lowest, Others sold at and You sold at.
- Fixed: an unread Eldorado notification (for example "received by buyer after dispute") could alert again every 30 seconds until you read it on Eldorado. Pressing done didn't help, because each repeat was a new alert.
- **Hand over** in **Orders**: every order you mark Delivered waits there until you press **Done** (you gave it in the game). Ten minutes after Delivered without Done, it rings on your phone and PCs. Received from the buyer takes it off by itself. Needs the shared server.
- Chat messages read less like a bot. A buyer who places several orders within an hour gets one thank-you and one nudge, not one per order.
- Buyers who ordered from you before get their own greeting and texts ("Oh hi again!"): **Greeting (back)**, **Received (back)** and **Confirm (back)** in **Settings**, **Messages**. Leave one empty to send the usual text.

## 1.23.1

- **Copy as image** now opens the picture as soon as it's made, so you can check it before you send it. It's still copied to the clipboard and saved in Downloads.

## 1.23.0

- **Copy as image** on a person's Finance panel: a picture of their orders on the settle days (by default, everything since their last settlement), with what they earned and what's theirs after fees. It goes to the clipboard, ready to paste into a chat, and is saved in Downloads.

## 1.22.0

- Offers have a **Price per unit for the fees** box again. Set it once and every order of that offer, old and new, counts at that price. Orders you settled keep what you paid.
- An order's own price still comes first.
- A person's orders on Finance now show the price box too when you click an order, not only orders still to assign.

## 1.21.2

- Finance lists show each order's own amount again, or the price per unit you set for it. Fees no longer come off in the lists or the order panel.
- Fees show only where you settle: a person's **Earned after fees** and **You owe**, and **Settle by dates**, which lists the sales, each fee and what to pay.

## 1.21.1

- Fees now apply to every order on their own. Ticking fees per offer is gone, along with the price per unit on the offer; the Fees view keeps only the fee list and what the fees took.
- To count one order at another price, open it on Finance and use **Price per unit for the fees**.
- Orders you settled keep what you paid.

## 1.21.0

**Finance, Fees**
- A new **Fees** view lists the fees you take before you share an order, each with a rate for items and one for currency. It starts with Eldorado (15% items, 10% currency), Withdrawal and Management (5%).
- An order shares its full total unless its offer has fees ticked. Tick them in the offer's panel on **Offers**, under **Fees before sharing**. Custom requests have their own row on the Fees view.
- **Work fees out on** gives an offer a price per unit for the fees and the shares, such as $1.00 for an item that sold at $1.10. A single order can have its own price under **One unit counts as**.
- **Settle by dates** and the Excel export list the sales, each fee and the share. **What the fees took** totals each fee over 90 days.
- Settled orders keep what you paid when you change fees later. The ledger keeps its old rule, net after Eldorado's fee, until you click **Start using fees**. You can tick offer fees before that, so balances change once.
- Update the server and the app together: the app needs the server's new fee routes.

## 1.20.0

- Your server can now thank buyers in the order chat. Write two messages in **Settings**, **Messages**: a thank-you for when the buyer clicks Received, and a nudge for an order still waiting for Received an hour after you deliver. Each order gets each message once.
- Messages start off. When you switch them on, buyers of earlier orders get nothing.
- If you or the buyer wrote in that chat in the last 3 hours, the message drops the greeting. The nudge also waits until the chat has been quiet for 15 minutes.
- The server needs the new `talk` container, which sends through TalkJS, the chat service Eldorado uses. Run `docker compose up -d --build`. [Configuration](docs/configuration.md#chat-messages) has the details.

## 1.19.2

- More than 50 orders waiting at once now all show and all ring. The app and the server used to read only the first page of paid and disputed orders.
- When Eldorado asks for fewer requests, the alarm's market watch and the dashboard now both wait. Each used to keep its own wait, so one could keep calling while the other was held.
- After an update, the new alarm waits for the old one to close instead of quitting. Rarely, an update used to leave no alarm running until the next sign-in.
- Requests from a buyer you blocked show only under Blocked, never in To answer.
- Server: the list of item names behind Opportunities no longer grows forever when shops retype their bundle titles.

## 1.19.1

- Sales, 90 days works again. Eldorado now refuses a 90-day range for cleared money, so the app reads it in 30-day pieces. Before, the 90-day view showed an error.

## 1.19.0

**Finance, To assign**
- Each order row shows up to five people, and whoever usually gets that item comes first. The ranking comes from the item's last orders in the ledger, and the button is highlighted when one person got most of them. Everyone else is under the **+N** list next to the buttons.
- Keys on the picked order: **1** to **5** give it to that button's person, and the up and down arrows move between orders.
- A given order leaves the list at once and the panel moves to the next one, so you can go down the list without waiting for each save. If the save fails, the order comes back with the reason.
- **Undo** for ten seconds after each give or Save, also with Ctrl+Z. A refused save shows its reason in the same place.
- Clicks made while a save is running wait their turn. Before, they were dropped without a word.
- The split panel has one line per person, and the total and **Save** stay at the bottom of the panel however many people there are. **Save** stays off until you change something.
- People cards are smaller, so a dozen people fit without a scrollbar. Big unit counts are grouped (210,074.3).

**Fixes**
- Orders: a "Yes, mark delivered" confirm no longer carries over to the next order when the one you asked about closes.
- A buyer note, cost or bundle size being typed stays with its own buyer or offer when the panel moves to another one.
- Esc only drops an unsent price or stock change on the Offers tab. Esc in a Finance box once threw away a refused price change.
- Payment amounts, costs and Change many percentages take a comma as the decimal point (12,50).
- Disputed orders are marked in the Orders list.
- Add offer no longer sits on "Getting the item's picture" forever. Any failure now shows on the form, and while Eldorado is rate limiting, the picture comes from the item's name instead of waiting for the catalog.

**Steadier app**
- The alarm keeps running when Windows refuses a screenshot (locked PC, UAC prompt, minimised remote session), when the shared server answers with a web page, or when an ntfy link isn't an Eldorado page. The alarm's Open button now opens only Eldorado's pages, the same rule as the dashboard.
- An unexpected answer from Eldorado or the shared server is logged and shown instead of stopping the dashboard, Requests or Opportunities until a restart.
- Settings, history and the open order are written whole, so a power cut can't leave half a file (a half settings file used to lose the seller key).
- A long rate-limit wait no longer freezes the window, and a shorter Retry-After can't cut a longer hold short.
- Numbers read the same on every Windows language setting ("1.5 h", not "1/5 h").
- Excel exports show payment dates as typed, not shifted by your time zone.

**Server** (deploy it with this version)
- In Live mode, the auto sender answers only requests from the last 10 minutes. After a restart, older ones on page 1 wait for you instead of all getting an offer at once.
- A request that is gone (404) is no longer read again on every pass.
- A garbled reply while reading your offers no longer stops every pass.
- A level request with an absurd number ("1e400", a negative level) waits for you instead of stopping the request desk.
- A Telegram "Got it" tap is no longer lost when Telegram's reply fails.
- A damaged state file is set aside at startup instead of keeping the server from starting.
- A failed "Go online" now says so instead of failing silently.

## 1.18.2

- A phone that was offline no longer gets every missed repeat at once when it reconnects. ntfy now delivers a repeat only to phones online at that moment, while the first alert of each stage still waits for you.
- Each order keeps a single ntfy notification: a new alert for the same order replaces the old one, and the notification goes away when the order is delivered, cancelled or answered. This needs a recent ntfy server and app; older ones show separate notifications as before.
- Needs the updated server.

## 1.18.1

- The server starts again with a shop list saved by 1.17.0 or older. 1.18.0 stopped at startup on such a file.

## 1.18.0

- **Star a shop** on Opportunities, Shops. Your server reads a starred shop every 10 minutes instead of every hour, and a click on it lists what it sold in the last 7 days, best earner first. Each bundle gets its own row under its title.
- A starred shop's offers with placeholder stock (above 5,000) count too. Between two reads 10 minutes apart, a fall of up to 200 counts as sales; a bigger fall or a rise means the seller retyped the number. Unstarred shops still skip those offers.
- Shops you add by name start starred. `RIVALS_STAR_MINUTES` sets the starred read interval.
- Needs the updated server.

## 1.17.0

- **Settle by dates** in Finance. Pick the days and the person's panel shows their orders and share for those days; **Settle** records that amount as a payment, so you no longer type it. The next range starts the day after the last settlement, and days that were already settled get a warning. Needs the updated server to remember the days.
- Finance and the Excel export count days by your PC's calendar, so an order placed after midnight your time lands on the right day.
- The Excel total and the person's balance now round the same way, so settling everything leaves exactly zero.

## 1.16.0

- **Add offer** works again. Since December 1, 2026 Eldorado refuses a new offer without a picture, so the form now gets the item's icon from the ARC Raiders wiki, shows it to you, and uploads it with the offer.
- When Create can't go yet (no stock typed, no picture), the button says why instead of doing nothing.
- An order's alarm now closes on every screen once the order is delivered or cancelled. Before, the Windows countdown stayed up past the deadline until you clicked Got it.
- An answer on one device stops the alarm everywhere. Got it on Windows, ntfy or Telegram silences the others, and an alert server behind `WEBHOOK_URL` that offers `GET <url>/answers?since=` sends its answers back the same way.

## 1.15.2

- Your offers load again. On December 1, 2026 Eldorado removed the address SellerDesk used to list your offers, so every screen showed "Eldorado couldn't do that (status 404)". SellerDesk now uses the address that replaced it.

## 1.15.1

- Stats and Why am I losing? now start from the requests your server already kept, the last few days, instead of from zero. This happens once, the first time the server runs 1.15.

## 1.15.0

- **Why am I losing?** on the Requests tab. When a buyer picks another seller, Eldorado shows you the offer that won. Your server keeps it for 90 days and puts the winning price next to yours: your win rate, how much more expensive you usually are when you lose, the sellers who beat you most, and the last 100 lost requests.
- **Stats** counts requests seen, sent by itself, sent by you, skipped, failed, won and sold for today, 7 days and 90 days, with a table by kind of request.
- New filters, each with one line above the cards on what it holds: Needs a price, Won, Lost, Failed, Blocked, Spam and hidden.
- **Block buyer** on a card. Nothing goes to that buyer by itself. Unblock them in Edit prices and rules, step 4.
- Write up to five versions of the message. They take turns, so a buyer who asks again gets other words. Tokens: `{buyer}`, `{request}`, `{from}`, `{to}`, `{price}`, `{delivery}`, `{game}`. **Send the offer only, with no message** keeps your versions for later.
- **Full table** for level kinds: a price and delivery time for each exact request, like 1 to 75. Empty boxes follow your ranges.
- **Ask the AI** changes many prices at once. Click **Copy my prices**, paste them into any AI chat with what you want changed, and paste the answer back. You see every change before it fills in, and nothing is kept until you press Save.
- Add offer no longer leaves the old item kind in a new offer's title.
- The server needs 1.15.0 too. Desktop apps before 1.15 still read the first message version.

## 1.14.0

- New **Opportunities** tab (**Ideas** in a small window). Your server reads a list of shops every hour, estimates what each sold from its stock falls, and tells you which items to add and which prices to raise or lower.
- **Add offer** fills in a new offer from one of your own: same description and delivery time, with the new item's name, and a price a little under what it sold for. Type your stock and click **Create offer on Eldorado**. Eldorado's API takes no pictures, so add one on the site after.
- **Set $x** sends a suggested price in one click.
- **Shops** lists the shops you watch. Add one by username or profile link. The server adds the top 20 shops of each item type by itself and keeps them while they are offline. A shop you remove stays out.
- Offers that claim more than 5,000 in stock no longer count as sales.
- In a window narrower than 1500 px the tab bar drops the price status text and uses short tab names, so the last tab stays in sight.
- The server needs 1.14.0 too.

## 1.13.0

- **Rules** in Edit prices and rules, step 4. Skip a request when the buyer wrote a word you name, or none of the words you need; when the buyer is a verified seller; when their account is new, has few reviews or a low positive score; when they have disputed orders; when your price would be over your limit; or when the same buyer asks the same thing again within a day. Every rule starts off.
- A request your rules skip moves to **Skipped** with the reason on its card. Live leaves it alone, and you can still answer it by hand.
- **Try it before you save**, step 6, runs what is on the page over your last 60 requests and shows which would go out by themselves, which a rule skips and which wait for you, with the reason. You can also type a request in and see its price. Nothing is sent or saved.
- **How?** on a card shows how its price was worked out, one line per level range, item or coin amount, plus the delivery time.
- A **Server** card on the Requests tab shows how often the server reads requests, failed reads in the last hour, and how many seconds after a buyer posts a request it is seen and an offer goes out.
- The server asks Eldorado for compressed answers, so each read is about four times smaller.
- The server needs 1.13.0 too.

## 1.12.1

- The Requests tab now shows every open request from the past week. Before, it lost requests older than about a day, so after a while away you saw only the ones that came in since.
- The server reads the whole request list every 10 minutes and adds the open requests it missed, a few at a time. Live never sends an offer on these older ones by itself.
- The fix is on the server. The desktop app has no changes.

## 1.12.0

- New **Requests** tab. Your server reads the boosting and custom requests buyers post, prices each one from your rules, and lets you send, change or withdraw an offer from the card.
- **Simulate** prices every new request and sends nothing. **Live** sends offers by itself, only for the kinds of request you switched Auto on for. Both start off.
- **Edit prices and rules** walks you through your prices: a total per level range, a price per million coins, or your own item prices plus or minus 10% for custom requests. The delivery time can grow with the size of the job.
- **Skip** a request you don't want. It moves to the **Skipped** list and Live leaves it alone.
- A request a buyer already bought now closes and leaves To answer. Before, an older one stayed open and Eldorado refused your offer with "state: Bought".
- The server needs 1.12.0 too.

## 1.11.0

- Finance takes part of a unit. Split a one-unit custom order 70/30 between two people, or give someone 1.5 of a 3-unit order.
- The split panel has a **Units / %** switch. In % you type each person's share of the order; a one-unit order opens in %. Half now gives an exact half, so 1 unit splits as 0.5 and 0.5.
- Request orders show every field the buyer filled in, with its label, as Eldorado's order page shows it: level, platform, completion method and the buyer's extra note ("10 turbine"). You see them in the Orders side panel and next to the split. The note also joins the order's title and its alerts.
- The server needs 1.11.0 too, or it refuses a share with a decimal.

## 1.10.0

- Custom request and boosting orders now show what the buyer asked for, in their own words: "Custom Request | 100 herbals | PC" or "Power Leveling | 1 → 75 | PC". Eldorado only names the category on the order, so SellerDesk takes the text from the request the buyer sent before ordering.
- The text shows in Orders, the side panel and every alert (phone, chat apps, your own alert server). A long request is cut short in the list; the side panel shows all of it.
- On first start SellerDesk looks back through your notifications for older request orders. That takes about half a minute once.

## 1.9.0

- Settings has a new **Alerts** tab. Turn all SellerDesk alerts off, or pick the kinds you want: new order, deadline, dispute, boosting, Eldorado news, connection and other events.
- Boosting requests, Eldorado news, connection notes and other events start off. Turn them back on in the Alerts tab.
- The server keeps your choice, so your phone, chat apps and every PC follow it. The server needs 1.9.0 too.
- Your own alert server (`WEBHOOK_URL`) still gets every alert. Each message now names its kind in `category`.
- "SellerDesk took you offline" always reaches you.

## 1.8.1

- Errors now show in a row under the tabs instead of in the top bar. A long error no longer pushes Customers, Finance and Insights out of reach.
- The "changes are still on their way" note when you close the window clears itself once the changes reach Eldorado.
- Finance with many people: person cards sit in even rows and scroll after two rows. The total, Add person and Export everyone have their own column on the right.
- Finance, Per person: the empty side panel is gone until you pick an order, so the columns use the full width. Dates and buyer names stay on one line.

## 1.8.0

- Orders: a new **Each** column shows what the buyer paid for one unit, the total divided by the quantity. The side panel shows it too.
- Offers: a new **You sold at** column shows your own last sale of the offer in 30 days and the highest price that still sold. It turns red when your price is above all of your sales.
- The side panel lists **Your sales by price**: every price the offer sold at or sat at, with its sales and the days it was listed there. A raise that sold nothing is easy to spot.
- SellerDesk warns when a price goes above your highest sale: under the price on the row, while you drag your mark, on **Set price to** and in Home's Price checks. It only warns. It never blocks a save.
- To make room, the **Lowest** column hides below 1440 px wide. The side panel still names the lowest price.

## 1.7.1

- Orders: a **Find an item** box filters the list by item name. Ctrl+F jumps to it while Orders is open. To find older orders for an item, pick **Last 30 days** first.
- Orders shows each item's picture in its row and side panel, as Finance does.
- In a narrow window, Orders hides the Review column (the side panel still shows it) so the item name has room.

## 1.7.0

- Profit: give an offer your cost per unit in its side panel and SellerDesk shows what a sale leaves you after Eldorado's fee. Dragging your price shows it at the new price, Sales gets a **Profit** column, and Price checks no longer suggest a price below your cost.
- Buyer notes: write a note on a buyer in an order's side panel. It shows under their name in Orders and Customers, and on the alarm when they order again.
- Costs and notes live in the ledger on your shared server, so every PC sees the same ones. The server needs 1.7.0 too.
- Opening SellerDesk again while the dashboard is already running now also looks for a new version, when the last look was more than 10 minutes ago. Before, it only brought the window forward and the next look could be an hour away.

## 1.6.6

- Home: **Set** in Price checks asks once more before it sends. The first click shows **Send** and **Cancel**, so one stray click no longer reprices a live offer.
- Settings and the alarm screens now carry the SellerDesk logo and Figtree instead of the old wordmark. The volume slider has a round indigo handle, and the main button is indigo in Light too.
- The server page has the new look: the dark SellerDesk ground, the clock in the stage colour, the room turning red only when time is nearly up, and the logo as its icon. It also no longer shows **Got it** and **Open order** when no order is waiting.

## 1.6.5

- Settings: a new shared server address or token now restarts an open dashboard. Before, the dashboard kept the server it started with, so Finance said it had no server until the dashboard was closed and opened again.
- The dashboard looks for a new version every hour instead of every six.

## 1.6.4

- Offers: price and stock changes go out one at a time through a queue instead of all at once. A burst of edits no longer trips **Eldorado asked for fewer requests**. If Eldorado still asks, the queue waits and sends by itself, the rows say when, and nothing has to be sent again by hand. The offers refresh once after the queue empties instead of after every change.
- Finance: click a person to see all of their orders in the main part of the page. Click an order there to change whose units it is, right under its row.
- Insights: **What your price changes did** is now **Did your price changes help?**, with the orders before and after each change in one sentence and a result: Helped, No change, Fewer orders or Too soon.
- Server: a market read that fails to reach Eldorado (a DNS hiccup or a dropped connection) goes again after 5 and then 20 seconds. Before, one such page threw away the whole half-hourly sweep, and on a flaky link no sweep finished for hours.

## 1.6.3

- SellerDesk updates itself. When a newer version is out, a line at the top of the dashboard says so, with **What's new** and **Update now**. One click downloads it, checks it against GitHub's SHA-256 checksum, installs it and opens the dashboard again, with your settings and data kept. Versions before 1.6.3 have to install this one by hand.
- The release page now lists each version's changes from this file.

## 1.6.2

- Market prices now account for bundle sizes. Sellers list the same item as "100x", "500" or a single one, and Eldorado gives only the price of one unit, so a typical price used to mix bundles of every size. SellerDesk reads the count from each offer's title, works every price out per item and shows it for the size of your own offer. If it reads your offer wrong, type the right count in the side panel.
- Offers: drag your mark on the sales line in the side panel, or use the arrow keys, to try a price. It shows where you would place and how far you are from the typical sale, and sends nothing until you press **Save price**.
- Server: sales recorded before this version take the bundle size of their offer if it is still listed. The rest drop out of the numbers, which may show fewer sales for up to a week. Update the server before the desktop app; an older server sends no bundle sizes and the app then shows no sales.

## 1.6.1

- Finance: each order under **To assign** has a button per person that gives them every unit left and saves in one click. The split panel gives each person **All**, **Rest** and **Half** next to **−** and **+**.
- Finance: a **Per person** view shows one column per person with their orders, so a wrong assignment is easy to spot and fix with one click.
- Finance: order rows show the item's picture.
- Offers: price and stock boxes fit 5 digits. **Sold at** is now **Others sold at**, and the price line in the side panel names each of its marks.
- **Open offer** from Insights or Home now scrolls to the offer's row and selects it, even when a search was typed earlier.

## 1.6.0

- The app is now called **SellerDesk**. Installing 1.6.0 moves your settings, seller key, history and market data over from Eldorado Manager and removes the old app, so there is nothing to set up again.
- A new look: calmer greys, thin borders, a new font and a new logo, in both Dark and Light.
- Server: the Python package and the compose service are both called `sellerdesk` now. If you have your own `docker-compose.override.yml`, rename the service there too.

## 1.5.0

- Windows: a **Home** tab opens first, with today's sales, what needs you now, price checks and items worth adding
- Windows: an edit Eldorado refuses stays on its row in red with the value you typed, a reason, **Send again** and **Discard my change**. Before, the row went back to the old price and the error showed only in the side panel, so a sale could go through at a price you thought you'd changed. A rate-limit refusal goes again every 90 seconds, and the app reads your offers after each save to check the new price is there.
- Windows: **Reopen offer** sends the stock before the price. Eldorado refuses a price on an offer with no stock, and some offers need a minimum stock, which the red line now names.
- Windows: a **Sold at** column on the Offers tab, and a price range in the side panel built from the sales other sellers made this week, with **Set price to** the middle of them
- Windows: a **Customers** tab with repeat buyers, a weekday and hour grid, best buyers, buyers worth watching, and items bought together
- Windows: a **Finance** tab. Assign each sale's units to the people you sell for, record what you pay them, and export each person's work list to Excel. Shares count the money after Eldorado's fee.
- Windows: the dashboard sizes itself to your screen, and Ctrl with + or - changes it
- Server: a market hub reads the public listings once for every PC and serves them at `GET /api/market`. Point the Windows app at it under **Settings > Eldorado key > Shared server**, and your PCs stop sharing one rate limit.
- Server: a finance ledger at `/api/ledger`, with fees read from Eldorado's sales export once an order clears. New settings: `MARKET_ENABLED`, `MARKET_PASS_SECONDS`, `MARKET_SWEEP_MINUTES`, `MARKET_FILE`, `LEDGER_FILE`.
- Server: the market and finance API answer only when `DASHBOARD_TOKEN` is set. The local web page works without one, as before.
- Server: when two PCs edit the same order or person, the second save gets "Changed on another PC" and the app shows what the first one saved, so neither edit vanishes
- Server: a write without `Content-Length` gets 411 instead of reading as empty, and saving an order needs its `shares` list, so a lost request body can't remove an order
- Server: the ledger syncs each save to disk, keeps a damaged file aside instead of writing over it, and refuses amounts above 1,000,000,000 and duplicate names

## 1.4.0

The code follows the new name. If you run the server, update your commands:

- Python package `eldorado_manager`: `python -m eldorado_manager run`, `check` and `demo`
- Docker Compose service is now `manager`: `docker compose logs manager`. The state volume is now `manager-data`; copy `state.json` over from the old volume to keep acknowledged orders.
- ntfy actions send `X-Manager-*` headers. The Windows app still reads the old ones from older servers.
- The web dashboard asks for its token once more

## 1.3.0

The project is now called Eldorado Manager, and the Windows app follows: `EldoradoManagerSetup.exe` installs `EldoradoManager.exe` in `%LOCALAPPDATA%\EldoradoManager`. Run it over 1.2.0 and it carries your settings, history and market data across, then removes the old install.

- Windows: an **Alarm on / off** switch in the dashboard and in Settings. Turn it off when another app already rings for your orders. The market estimate keeps running.
- Windows: closed offers take a new price and stock on the row, and **Reopen offer** sends both to list the offer again
- Windows: the market table shows **Sold at**, the middle price of the sales it saw, and **Most sales**, the offer that sold most with a link to it. These replace **Typical**, the middle of listed prices, which a few overpriced offers could pull far above what buyers pay.
- Server: a webhook channel posts each alert as JSON to a URL you choose

Price edits, stock edits and **Reopen offer** have run on a live account. Pause, deliver, extend and bulk changes still haven't.

## 1.2.0

The Windows app is new. It replaces the Python alarm and adds a shop dashboard.

- Offers: place on the site, price rank, edits on the row, a comparison with the top 5 sellers, and bulk changes
- Orders: open orders and the last 30 days, with Mark delivered and Extend
- Sales: sold and cleared totals, best sellers, items worth bringing back
- Insights: late delivery losses, buying hours, suggestions, the effect of price changes, and a market demand estimate from public listings
- The dashboard works with no server: leave the alarm topic empty
- The alarm shows a countdown, a floating island and a full-screen stage
- Dark and Light themes
- ntfy: the order link moved from a tap to an **Open** button, so tapping an alert no longer opens a browser
- ntfy: alerts carry the deadline for the Windows countdown

Turn off **Keep alerting for highest priority** in ntfy on your phone. The server repeats alerts by itself, and ntfy's loop can't stop from a button.

Price edits have run on a live account. Stock, pause, deliver, extend and bulk changes follow Eldorado's API reference but haven't run on a live account yet.

## 1.0.1

- Link the container image to this repository so GitHub Packages accepts it

## 1.0.0

First public release.

- Alarms that follow each order's delivery deadline, with four stages and a repeat budget per stage
- ntfy, Telegram, Discord and Pushover channels
- Live dashboard with a fake-account demo mode
- Opt-in dead-man switch
- One-file Windows installer
- Hardened Docker setup
