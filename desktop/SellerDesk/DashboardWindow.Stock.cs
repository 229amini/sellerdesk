using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// Stock: your server reads the game-account inventory files and lays them next to your offers, and says which
    /// account gives each open order. This window reads that view and sends the links you make by hand.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int StockSeconds = 60;

        private Dictionary<string, object> stockData;
        private bool stockOff;           // the server has no inventory folder, or is older than this app
        private string stockNote = "";
        private string stockNoteFor = "";
        private bool stockBusy;
        private bool stockStarted;
        private Dictionary<string, object> stockReport;
        private string stockReportNote = "";
        private int stockReportAsk;      // only the newest report request lands
        private readonly HashSet<string> stockMade = new HashSet<string>();   // listed from here, until the server's view shows them
        private readonly ItemArt itemArt = new ItemArt();
        private bool itemArtBusy;
        private DateTime itemArtAfter;   // the wiki couldn't be reached: not before this
        private readonly AutoResetEvent stockWake = new AutoResetEvent(false);

        private Dictionary<string, object> StockToWeb() => new Dictionary<string, object>
        {
            ["ready"] = stockData != null,
            ["off"] = stockOff,
            ["data"] = stockData,
            ["note"] = stockNote,
            ["noteFor"] = stockNoteFor,
            ["busy"] = stockBusy,
            ["report"] = stockReport,
            ["reportNote"] = stockReportNote,
            ["made"] = stockMade.ToList(),
            ["pictures"] = itemArt.Known(),
        };

        private void StartStock()
        {
            if (hub == null || stockStarted) return;
            stockStarted = true;
            Task.Run(() =>
            {
                while (!closing)
                {
                    try
                    {
                        var fresh = hub.Stock();
                        Post(() =>
                        {
                            stockData = fresh;
                            stockOff = false;
                            ForgetMade(fresh);
                            FetchItemArt();
                            Later();
                        });
                    }
                    catch (MarketError error) when (error.Status == 404)
                    {
                        Post(() =>
                        {
                            stockData = null;
                            stockOff = true;
                            Later();
                        });
                    }
                    catch (MarketError error)
                    {
                        Config.Log("stock: " + error.Message);
                    }
                    catch (Exception error)   // the loop must outlive a surprise
                    {
                        Config.Log("stock: " + error);
                    }
                    stockWake.WaitOne(TimeSpan.FromSeconds(StockSeconds));
                }
            });
        }

        private bool HandleStock(string type, Func<string, string> text, Dictionary<string, object> message)
        {
            if (type == "stockRead")
            {
                stockWake.Set();
                return true;
            }
            if (type == "stockReport")
            {
                long.TryParse(text("from"), out var from);
                long.TryParse(text("to"), out var to);
                StockReport(from, to);
                return true;
            }
            if (type == "stockDraft")
            {
                int.TryParse(text("quantity"), out var held);
                StockDraft(text("name"), held);
                return true;
            }
            if (type == "stockSave")
            {
                StockSave(text);
                return true;
            }
            if (type == "stockCreate")
            {
                RivalCreate(text("key"), text("title"), text("description"), text("price"), text("quantity"), text("stamp"));
                return true;
            }
            if (type != "stockLink") return false;
            var id = text("offer");
            var items = message.TryGetValue("items", out var raw) && raw is IEnumerable list && !(raw is string)
                ? list.Cast<object>().Select(x => Convert.ToString(x)?.Trim() ?? "").Where(x => x.Length > 0).Distinct().Take(20).ToList()
                : new List<string>();
            StockLink(id, items);
            return true;
        }

        /// <summary>An offer listed from here is known to the server once its item has one.</summary>
        private void ForgetMade(Dictionary<string, object> fresh)
        {
            if (stockMade.Count == 0 || !(fresh.TryGetValue("items", out var raw) && raw is IEnumerable items)) return;
            foreach (var item in items.OfType<Dictionary<string, object>>())
                if (item.TryGetValue("offers", out var offers) && offers is IEnumerable list && list.Cast<object>().Any())
                    stockMade.Remove(Convert.ToString(item["key"]));
        }

        /// <summary>Pictures for the items on the Stock tab that have none yet, in the background.</summary>
        private async void FetchItemArt()
        {
            if (itemArtBusy || DateTime.UtcNow < itemArtAfter) return;
            // Inventories don't name their game: take the one you list most items in that has a picture source.
            var game = rows.Select(r => r.Offer).Where(o => !o.IsCurrency && ItemArt.Knows(o.GameId))
                .GroupBy(o => o.GameId).OrderByDescending(g => g.Count()).Select(g => g.Key).FirstOrDefault();
            var names = itemArt.Wanted(Titles(stockData, "items").Concat(Titles(stockReport != null && stockReport.TryGetValue("all", out var all) ? all as Dictionary<string, object> : null, "items")));
            if (game == null || names.Count == 0) return;
            itemArtBusy = true;
            try
            {
                await Task.Run(() => itemArt.Fetch(game, names, () => closing, () => Post(Later)));
            }
            catch (Exception error)   // pictures are a nicety: the table works without them
            {
                Config.Log("item pictures: " + error.Message);
                itemArtAfter = DateTime.UtcNow.AddMinutes(10);
            }
            itemArtBusy = false;
        }

        private static IEnumerable<string> Titles(Dictionary<string, object> from, string key) =>
            from != null && from.TryGetValue(key, out var raw) && raw is IEnumerable list
                ? list.OfType<Dictionary<string, object>>().Where(i => !(i.TryGetValue("coins", out var c) && c is bool coins && coins))
                    .Select(i => i.TryGetValue("title", out var title) ? Convert.ToString(title) : "")
                : Enumerable.Empty<string>();

        private bool stockFinding;

        /// <summary>
        /// Add offer on an item you hold: finds it in Eldorado's catalog, fills in the new-offer form with your stock,
        /// then reads the cheapest sellers for a price. Nothing goes up until Create.
        /// </summary>
        private async void StockDraft(string name, int held)
        {
            if (stockFinding || rivalsBusy || name.Length == 0) return;
            void Told(string note)
            {
                stockNote = note;
                stockNoteFor = "item:" + name;
                Later();
            }
            if (market == null)
            {
                Told("Add your Eldorado key in Settings first.");
                return;
            }
            // Inventories don't name their game, so the games you list items in are tried, the busiest first.
            var games = Drafts.Games(rows.Select(r => r.Offer));
            if (games.Count == 0)
            {
                Told("Add offer needs one item offer of yours to copy from. List one on Eldorado first.");
                return;
            }
            stockFinding = true;
            Told("Looking it up on Eldorado");
            try
            {
                var item = await Task.Run(() => games.Select(g => market.FindItem(g, name)).FirstOrDefault(i => i != null));
                if (item == null)
                {
                    Told("Eldorado's catalog has no item with this name. Add the offer on Eldorado, then match it here.");
                    return;
                }
                var mine = Drafts.Listed(rows.Select(r => r.Offer), item);
                if (mine != null)
                {
                    Told($"You already list it: {mine.Title}. It shows here after the server's next read.");
                    return;
                }
                Told("");
                RivalDraft(item.Id, item.Name, item.Kind, "", "stock", held, item.GameId);
                var draft = rivalsDraft;
                if (draft == null || (string)draft["key"] != item.Id) return;
                draft["heldKey"] = Market.NameKey(name);
                draft["held"] = name;   // the row it belongs to: the catalog can spell the name differently
                draft["market"] = "Reading the cheapest sellers";
                Later();
                StockPrice(draft, item);
            }
            catch (MarketError error)
            {
                Config.Log("stock draft: " + error.Message);
                Told("Can't look it up on Eldorado. " + error.Message);
            }
            catch (Exception error)   // an unreadable catalog must not take the window down
            {
                Config.Log("stock draft: " + error);
                Told("Can't look it up on Eldorado. " + error.Message);
            }
            finally
            {
                stockFinding = false;
            }
        }

        /// <summary>Add to list on the form: the item waits on To list with whatever you changed, and nothing goes to Eldorado.</summary>
        private void StockSave(Func<string, string> text)
        {
            var draft = rivalsDraft;
            if (rivalsBusy || draft == null || (string)draft["stamp"] != text("stamp") || !draft.ContainsKey("heldKey")) return;
            var wanted = new Dictionary<string, object>();
            foreach (var field in new[] { "title", "description", "price", "quantity" })
            {
                var typed = text(field).Replace("\r\n", "\n").Trim();
                if (typed.Length > 0 && typed != ((string)draft[field]).Replace("\r\n", "\n").Trim()) wanted[field] = typed;
            }
            var name = (string)draft["held"];
            var saved = false;
            DraftChanged(() =>
            {
                Drafts.Save((string)draft["heldKey"], name, wanted);
                saved = true;
            });
            if (!saved) return;   // the form stays open with the reason on it
            rivalsDraft = null;
            rivalsPicture = null;
            rivalsNote = "";
            stockNote = "Saved. It waits on Ideas, under To list.";
            stockNoteFor = "item:" + name;
            Later();
        }

        /// <summary>One cent under the cheapest seller with real stock, by Auto price's own bar; the same price for cheap items.</summary>
        private async void StockPrice(Dictionary<string, object> draft, CatalogItem item)
        {
            var note = "";
            var price = "";
            try
            {
                var list = await Task.Run(() => market.Cheapest(item));
                var fair = Drafts.Price(list, out note);
                if (fair != null) price = OfferRow.FormatPrice(fair.Value);
            }
            catch (Exception error)
            {
                Config.Log("stock price: " + error.Message);
                note = "Can't read the other sellers right now. Type a price yourself.";
            }
            if (!ReferenceEquals(rivalsDraft, draft)) return;   // the form moved on
            draft["price"] = price;
            draft["market"] = note;
            Later();
        }

        private async void StockReport(long from, long to)
        {
            if (hub == null) return;
            var ask = ++stockReportAsk;
            stockReport = null;
            stockReportNote = "";
            Later();
            try
            {
                var fresh = await Task.Run(() => hub.StockReport(from, to));
                if (ask != stockReportAsk) return;
                stockReport = fresh;
                FetchItemArt();
            }
            catch (MarketError error)
            {
                if (ask != stockReportAsk) return;
                Config.Log("stock report: " + error.Message);
                stockReportNote = error.Status == 404 ? "Your server is older than this app: update it to see reports." : error.Message;
            }
            Later();
        }

        private async void StockLink(string id, List<string> items)
        {
            if (hub == null || stockBusy) return;
            stockBusy = true;
            stockNote = "Saving";
            stockNoteFor = id;
            Later();
            try
            {
                await Task.Run(() => hub.SetStockLink(id, items));
                stockData = await Task.Run(() => hub.Stock());
                stockNote = items.Count == 0 ? "Back to matching by the item name." : "Saved. Orders for this offer now count these items.";
            }
            catch (MarketError error)
            {
                Config.Log("stock: " + error.Message);
                stockNote = error.Message;
            }
            catch (Exception error)
            {
                stockNote = Odd("stock", error);
            }
            stockBusy = false;
            Later();
        }
    }
}
