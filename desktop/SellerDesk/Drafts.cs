using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>
    /// Items picked on Ideas to list later, kept in drafts.json beside the settings. Two commands work on the same
    /// file, for a script or an assistant that checks the list before it goes up:
    ///   SellerDesk.exe --drafts review FOLDER     reads today's sellers, stock and pictures into FOLDER\review.json; sends nothing
    ///   SellerDesk.exe --drafts publish FILE      lists the entries of FILE and writes FILE.result.json
    /// </summary>
    internal static class Drafts
    {
        private const int RealStock = 100;           // BAR in sellerdesk/autoprice.py
        public const double SmallestOrder = 0.05;    // Eldorado refuses an offer whose price x minimum quantity is under this
        private const int FullText = 60;             // a shorter description is only the item's name
        private const int MostAtOnce = 40, GapMs = 1500;

        private static string FilePath => Path.Combine(Config.Home, "drafts.json");
        private static JavaScriptSerializer Json => new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        public static DateTime ChangedAt => File.GetLastWriteTimeUtc(FilePath);

        public static List<Dictionary<string, object>> Read()
        {
            if (!File.Exists(FilePath)) return new List<Dictionary<string, object>>();
            var raw = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(FilePath));
            return Rows(raw != null && raw.TryGetValue("items", out var items) ? items : null);
        }

        /// <summary>The window and a command can both write, so every change reads the file again under one lock.</summary>
        public static void Change(Action<List<Dictionary<string, object>>> change)
        {
            using (var turn = new Mutex(false, @"Local\SellerDesk.Drafts"))
            {
                try
                {
                    if (!turn.WaitOne(TimeSpan.FromSeconds(5))) throw new IOException("The list is in use. Try again.");
                }
                catch (AbandonedMutexException)   // the last writer died holding it, which hands it over
                {
                }
                try
                {
                    var rows = Read();
                    change(rows);
                    Config.WriteWhole(FilePath, Json.Serialize(new Dictionary<string, object> { ["items"] = rows }));
                }
                finally
                {
                    turn.ReleaseMutex();
                }
            }
        }

        public static void Add(string key, string name, string offer) => Change(rows =>
        {
            if (rows.Any(r => Text(r, "key") == key)) return;
            rows.Add(new Dictionary<string, object>
            {
                ["key"] = key, ["name"] = name, ["offer"] = offer, ["note"] = "",
                ["added"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
            });
        });

        /// <summary>From the filled-in form: what you changed there goes along, so a review sees what you want.</summary>
        public static void Save(string key, string name, Dictionary<string, object> wanted) => Change(rows =>
        {
            var row = rows.FirstOrDefault(r => Text(r, "key") == key);
            if (row == null)
            {
                rows.Add(row = new Dictionary<string, object>
                {
                    ["key"] = key, ["name"] = name, ["offer"] = "", ["added"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                });
            }
            row["note"] = "";
            row["wanted"] = wanted;
        });

        public static void Remove(string key) => Change(rows => rows.RemoveAll(r => Text(r, "key") == key));

        private static void Note(string key, string note) => Change(rows =>
        {
            foreach (var row in rows.Where(r => Text(r, "key") == key)) row["note"] = note;
        });

        // ---------- shared with the new-offer form ----------

        /// <summary>
        /// Your own offer a new one is copied from. A single-item offer first: copied from "x30", the new title and text
        /// would promise 30. Then one with a real description, then the same kind, then the plainest title, since an extra part such as "Full Durability"
        /// belongs to that one item.
        /// </summary>
        public static Offer Template(IEnumerable<Offer> offers, string kind, string game) =>
            offers.Where(o => IsItem(o) && o.EnvironmentValues.Length > 1 && o.Title.Contains(o.EnvironmentValues.Last()) && (game == null || o.GameId == game))
                .OrderBy(o => Bundle.Size(o.Title, o.EnvironmentValues.Last()) > 1 ? 1 : 0)
                .ThenBy(o => (o.Description ?? "").Length >= FullText && o.Description.Contains(o.EnvironmentValues.Last()) ? 0 : 1)
                .ThenBy(o => o.EnvironmentValues[0] == kind ? 0 : 1)
                .ThenBy(o => o.Title.Count(c => c == '|'))
                .FirstOrDefault();

        private static bool IsItem(Offer o) => !o.IsCurrency && o.Category == "CustomItem" && o.EnvironmentValues != null;

        /// <summary>The games you list items in, the busiest first: inventories don't name theirs.</summary>
        public static List<string> Games(IEnumerable<Offer> offers) => offers.Where(o => !o.IsCurrency && o.Category == "CustomItem")
            .GroupBy(o => o.GameId).OrderByDescending(g => g.Count()).Select(g => g.Key).ToList();

        /// <summary>Your offer for this item that is not closed, or null.</summary>
        public static Offer Listed(IEnumerable<Offer> offers, CatalogItem item) =>
            offers.FirstOrDefault(o => o.GameId == item.GameId && o.State != "Closed" && o.EnvironmentValues != null
                && o.EnvironmentValues.Length > 1 && o.EnvironmentValues[0] == item.Kind && o.EnvironmentValues.Last() == item.Name);

        /// <summary>One cent under the cheapest seller with real stock, by Auto price's own bar; the same price for cheap items.</summary>
        public static double? Price(SellerPage list, out string note)
        {
            var others = list.Rows.Where(r => !r.IsYou).ToList();
            var rival = others.FirstOrDefault(r => r.Stock >= RealStock);
            var lead = rival ?? others.FirstOrDefault();
            if (lead == null)
            {
                note = "Nobody else lists it right now, so the price is up to you.";
                return null;
            }
            note = (rival == null ? "Cheapest seller, with little stock" : "Cheapest seller with real stock") +
                   $": {lead.Seller} at ${OfferRow.FormatPrice(lead.Price)}, {lead.Stock:N0} in stock. " +
                   (list.Total == 1 ? "1 offer in all." : $"{list.Total:N0} offers in all.");
            // Under three cents a whole cent off is half the price or more, so match the seller there.
            return OfferRow.Fit(lead.Price < 0.03 ? lead.Price : lead.Price - 0.01);
        }

        public static int Least(double price) => Math.Max(1, (int)Math.Ceiling(SmallestOrder / price - 1e-9));

        // ---------- the commands ----------

        /// <summary>0 when the command ran; what happened to each item is in the file it wrote.</summary>
        public static int Command(string what, string path)
        {
            var into = what == "review" ? Path.Combine(path, "review.json") : path + ".result.json";
            try
            {
                var config = Config.Load();
                if (config == null || !config.IsSetUp || config.IsLocked) throw new MarketError("SellerDesk isn't set up here, or a password locks it.");
                var market = new Market(config.SellerId, config.SellerSecret);
                var hub = config.HasHub ? new Hub(config.HubUrl, config.HubToken) : null;
                object reply;
                if (what == "review")
                {
                    Directory.CreateDirectory(path);
                    reply = Review(market, hub, path);
                }
                else if (what == "publish") reply = Publish(market, hub, Rows(Json.DeserializeObject(File.ReadAllText(path))));
                else return 2;
                File.WriteAllText(into, Json.Serialize(reply), new UTF8Encoding(false));
                return 0;
            }
            catch (Exception error)
            {
                Config.Log($"drafts {what}: {error}");
                File.WriteAllText(into, Json.Serialize(new Dictionary<string, object> { ["error"] = error.Message }), new UTF8Encoding(false));
                return 1;
            }
        }

        private static List<Dictionary<string, object>> Review(Market market, Hub hub, string folder)
        {
            var offers = market.Offers();
            var held = Held(hub);
            var found = new List<Dictionary<string, object>>();
            foreach (var draft in Read())
            {
                var key = Text(draft, "key");
                var row = new Dictionary<string, object> { ["key"] = key, ["name"] = Text(draft, "name"), ["note"] = Text(draft, "note") };
                if (draft.TryGetValue("wanted", out var wanted)) row["wanted"] = wanted;   // typed on the form, before today's prices
                var problems = new List<string>();
                row["problems"] = problems;
                found.Add(row);
                try
                {
                    held.TryGetValue(key, out var units);
                    row["held"] = units;
                    if (units <= 0) problems.Add("None of your accounts hold it now.");
                    var closed = offers.FirstOrDefault(o => o.Id == Text(draft, "offer"));
                    SellerPage list;
                    if (closed != null)
                    {
                        row["action"] = "reopen";
                        row["offer"] = closed.Id;
                        row["title"] = closed.Title;
                        row["description"] = closed.Description;
                        row["oldPrice"] = closed.Price;
                        row["pack"] = Bundle.Size(closed.Title, closed.EnvironmentValues == null ? "" : closed.EnvironmentValues.LastOrDefault() ?? "");
                        if (closed.State != "Closed") problems.Add("This offer isn't closed any more: " + closed.State + ".");
                        list = market.Sellers(closed, true, 1);
                    }
                    else
                    {
                        row["action"] = "create";
                        var item = Games(offers).Select(g => market.FindItem(g, Text(draft, "name"))).FirstOrDefault(i => i != null);
                        if (item == null)
                        {
                            problems.Add("Eldorado's catalog has no item with this name.");
                            continue;
                        }
                        row["kind"] = item.Kind;
                        var mine = Listed(offers, item);
                        if (mine != null) problems.Add($"You already list it: {mine.Title}.");
                        var from = Template(offers, item.Kind, item.GameId);
                        row["title"] = from == null ? $"{item.Name} x1" : DashboardWindow.Swap(from.Title, from, item.Name, item.Kind);
                        row["description"] = from == null ? "" : DashboardWindow.Swap(from.Description, from, item.Name, item.Kind);
                        row["copiedFrom"] = from?.Title ?? "";
                        try
                        {
                            var picture = Path.Combine(folder, key + ".png");
                            File.WriteAllBytes(picture, OfferArt.Make(market, item.GameId, item.Id, item.Name));
                            row["picture"] = picture;
                        }
                        catch (Exception error) when (error is MarketError || error is IOException || error is InvalidOperationException || error is ArgumentException)
                        {
                            problems.Add("No picture: " + error.Message);
                        }
                        list = market.Cheapest(item);
                    }
                    var price = Price(list, out var said);
                    row["market"] = said;
                    row["price"] = price;
                    if (price > 0)
                    {
                        row["least"] = Least(price.Value);
                        if (units > 0 && units < Least(price.Value)) problems.Add($"At this price the smallest order takes {Least(price.Value)}, and you hold {units}.");
                    }
                    row["sellers"] = list.Rows.Take(10).Select(r => new Dictionary<string, object>
                    {
                        ["seller"] = r.Seller, ["price"] = r.Price, ["stock"] = r.Stock, ["you"] = r.IsYou, ["ratings"] = r.Ratings,
                    }).ToList();
                }
                catch (MarketError error)
                {
                    problems.Add("Can't read it now: " + error.Message);
                }
            }
            return found;
        }

        /// <summary>
        /// Each entry: {key, price, quantity, title?, description?} to list it, or {key, skip: "why"} to leave it on the
        /// list with a reason. Every entry is checked again against what is live and what you hold right now.
        /// </summary>
        private static List<Dictionary<string, object>> Publish(Market market, Hub hub, List<Dictionary<string, object>> asked)
        {
            if (asked.Count > MostAtOnce) throw new MarketError($"At most {MostAtOnce} at once.");
            var offers = market.Offers();
            var held = Held(hub);
            var results = new List<Dictionary<string, object>>();
            var done = new HashSet<string>();
            foreach (var entry in asked)
            {
                var key = Text(entry, "key");
                var result = new Dictionary<string, object> { ["key"] = key, ["ok"] = false };
                results.Add(result);
                var sent = false;
                try
                {
                    var draft = Read().FirstOrDefault(d => Text(d, "key") == key);
                    if (draft == null || !done.Add(key)) throw new MarketError("It isn't on the list any more.");
                    if (Text(entry, "skip").Length > 0) throw new MarketError(Text(entry, "skip"));
                    held.TryGetValue(key, out var units);
                    if (!double.TryParse(Text(entry, "price"), NumberStyles.Float, CultureInfo.InvariantCulture, out var price) || price <= 0) throw new MarketError("It has no price.");
                    if (!int.TryParse(Text(entry, "quantity"), NumberStyles.None, CultureInfo.InvariantCulture, out var quantity) || quantity <= 0) throw new MarketError("It has no stock.");
                    price = OfferRow.Fit(price);
                    var closed = offers.FirstOrDefault(o => o.Id == Text(draft, "offer"));
                    var pack = closed == null ? 1 : Math.Max(1, Bundle.Size(closed.Title, closed.EnvironmentValues == null ? "" : closed.EnvironmentValues.LastOrDefault() ?? ""));
                    if ((long)quantity * pack > units) throw new MarketError($"You hold {units}, less than the {(long)quantity * pack} it would list.");
                    if (closed != null)
                    {
                        if (closed.State != "Closed") throw new MarketError("This offer isn't closed any more.");
                        sent = true;
                        market.SetQuantity(closed, quantity);   // stock first: Eldorado refuses a price on an offer with 0 in stock
                        if (Math.Abs(price - closed.Price) >= 0.00001) market.SetPrice(closed, price);
                        try
                        {
                            market.Resume(closed);
                        }
                        catch (MarketError error) when (error.Message.IndexOf("currently Active", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                        }
                        result["offer"] = closed.Id;
                    }
                    else
                    {
                        var item = Games(offers).Select(g => market.FindItem(g, Text(draft, "name"))).FirstOrDefault(i => i != null);
                        if (item == null) throw new MarketError("Eldorado's catalog has no item with this name.");
                        if (Listed(offers, item) != null) throw new MarketError("You already list it.");
                        if (quantity < Least(price)) throw new MarketError($"The smallest order takes {Least(price)} at this price.");
                        var from = Template(offers, item.Kind, item.GameId);
                        var title = Text(entry, "title").Trim();
                        if (title.Length == 0) throw new MarketError("It has no title.");
                        var made = new NewOffer
                        {
                            GameId = item.GameId, EnvironmentId = item.Id, Title = title, Description = Text(entry, "description"),
                            Delivery = from != null && from.Delivery.Length > 0 ? from.Delivery : "Minute20",
                            Price = price, Quantity = quantity, MinQuantity = Least(price),
                        };
                        var art = OfferArt.Make(market, item.GameId, item.Id, item.Name);
                        Market.OneTry(() =>
                        {
                            made.Picture = market.UploadOfferPicture(art);
                            sent = true;
                            result["offer"] = market.CreateItemOffer(made);
                        });
                    }
                    Remove(key);
                    result["ok"] = true;
                    Config.Log($"drafts: listed {key} at {price} x{quantity}, offer {result["offer"]}");
                }
                catch (Exception error)
                {
                    // After the send a lost reply may still mean it went up, so nothing here tries twice.
                    var why = sent ? "Check Offers before you try again: it may have gone up. " + error.Message : error.Message;
                    Config.Log($"drafts: {key} not listed: {(error is MarketError ? why : error.ToString())}");
                    result["why"] = why;
                    Note(key, why);
                }
                if (sent) Thread.Sleep(GapMs);
            }
            return results;
        }

        /// <summary>What your accounts hold by item key, less what open orders already take.</summary>
        private static Dictionary<string, long> Held(Hub hub)
        {
            if (hub == null) throw new MarketError("Your shared server isn't set up, so what you hold can't be checked.");
            var held = new Dictionary<string, long>();
            var stock = hub.Stock();
            foreach (var item in Rows(stock.TryGetValue("items", out var items) ? items : null))
                held[Text(item, "key")] = Convert.ToInt64(item.TryGetValue("free", out var free) && free != null ? free : item["total"], CultureInfo.InvariantCulture);
            if (held.Count == 0) throw new MarketError("Your server sent no inventories, so what you hold can't be checked.");
            return held;
        }

        private static List<Dictionary<string, object>> Rows(object list) => list is IEnumerable rows && !(list is string)
            ? rows.OfType<Dictionary<string, object>>().ToList() : new List<Dictionary<string, object>>();

        private static string Text(Dictionary<string, object> row, string key) =>
            row.TryGetValue(key, out var value) && value != null ? Convert.ToString(value, CultureInfo.InvariantCulture) : "";
    }
}
