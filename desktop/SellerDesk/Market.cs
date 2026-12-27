using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    public sealed class MarketError : Exception
    {
        public MarketError(string message, int status = 0) : base(message) => Status = status;
        public int Status { get; }
    }

    /// <summary>One of your item or currency offers, and the filter that finds its rivals.</summary>
    public sealed class Offer
    {
        public string Id;
        public string Title;
        public string Kind;
        public string GameId;
        public string Category;
        public string EnvironmentId;
        public string[] EnvironmentValues;
        public double Price;
        public string Currency;
        public int Quantity;
        public string State;
        public string Picture = "";        // full address of the small offer image, empty when there is none
        public string LargePicture = "";   // the same image for a poster, where the small one blurs
        public string Unit = "";           // what one price buys on a currency offer, such as 1M
        public string Game = "";           // the game's name, for choosing what a bulk change covers
        public string Delivery = "";       // the promise on the offer, such as Minute20
        public string Description = "";

        public bool IsListed => State == "Active";
        public bool IsCurrency => Category == "Currency";

        /// <summary>One item with its own page on the site, unlike currency or a kind that holds many items.</summary>
        public bool HasItem => !IsCurrency && EnvironmentValues.Length > 1;

        /// <summary>How many sellers the site shows on one page.</summary>
        public int SitePage => HasItem ? 10 : 24;
    }

    /// <summary>An item offer to list: one item per unit, sold one or more at a time.</summary>
    public sealed class NewOffer
    {
        public string GameId;
        public string EnvironmentId;   // the item's own id in the game's catalog, such as 20-25
        public string Title;
        public string Description;
        public string Delivery;
        public double Price;
        public int Quantity;
        public int MinQuantity = 1;    // the fewest a buyer can take at once
        public OfferPicture Picture;   // Eldorado refuses a new offer without one (seen 2026-12-01)
    }

    /// <summary>An item in a game's catalog on Eldorado.</summary>
    public sealed class CatalogItem
    {
        public string GameId, Id, Name;
        public string KindId, Kind;    // the item type it sits under, such as Materials
    }

    /// <summary>An uploaded picture: the three file names Eldorado made from it.</summary>
    public sealed class OfferPicture
    {
        public string Small, Large, Original;
    }

    /// <summary>Where an offer stands against the other sellers of the same item.</summary>
    public sealed class Standing
    {
        public int Total;
        public double? Lowest;
        public int Cheaper;
        public int Tied;            // other sellers at exactly your price
        public double? Next;        // the lowest price above yours
        public int? PricePlace;
        public int? SitePlace;      // null when this pass did not walk the site order
        public List<Rival> Rivals;  // the top of the site order, null when this pass did not walk it
        public Rival You;           // your own line in the listing, once a walk reaches it
    }

    /// <summary>One seller in the public listing, with what a buyer sees next to the price.</summary>
    public sealed class Rival
    {
        public int Place;
        public string Seller = "";
        public double Price;
        public double? Minutes;     // median delivery time, when Eldorado has one
        public double? Score;       // positive feedback, 0 to 100
        public long Ratings;
        public long Stock;
        public bool IsYou;
    }

    /// <summary>Part of the seller list a buyer sees for one item, in one of the site's two orders.</summary>
    public sealed class SellerPage
    {
        public List<Rival> Rows = new List<Rival>();
        public int Total;
        public bool More;
    }

    /// <summary>An order someone placed with you.</summary>
    public sealed class SoldOrder
    {
        public string Id;
        public string OfferId;
        public string Title;
        public string Kind;
        public string Buyer;
        public int Quantity;
        public double Total;
        public string Currency;
        public string State;
        public DateTime Placed;
        public DateTime? Started;
        public int? WindowSeconds;
        public double? TookMinutes;
        public string Review = "";
        public string Dispute = "";
        public string Cancelled = "";   // Eldorado's reason, when the order was cancelled
        public string Category = "";    // Currency or an item category, which sets Eldorado's fee
        public string RequestId = "";   // boosting and custom requests: the buyer's request behind the order
        public string Request = "";     // what the buyer wrote, e.g. "100 herbals | PC"
        public List<string[]> Asked = new List<string[]>();   // the same, field by field: ["Desired level", "75"]

        /// <summary>A request order shows what the buyer asked for: "Custom Request | 100 herbals | PC".</summary>
        public SoldOrder Retitle()
        {
            if (RequestId.Length == 0) return this;
            var asked = Requests.Find(RequestId);
            if (asked.Length > 0 && asked != Request)
            {
                Request = asked;
                Title = (Kind.Length > 0 && Kind != "Other" ? Kind : "Custom Request") + " | " + asked;
            }
            Asked = Requests.Details(RequestId);
            return this;
        }

        public bool IsOpen => State == "Paid" || State == "Disputed";
        public bool IsSale => State != "Canceled";
        public bool IsLate => Cancelled == "Not_Delivered_Within_Guaranteed_Delivery_Time";
    }

    /// <summary>One line of Eldorado's sales export, which only names the kind of goods.</summary>
    public sealed class Sale
    {
        public DateTime When;
        public string Kind;
        public double Amount;
        public double Fees;
        public double Net;
    }

    /// <summary>An unread Eldorado notification worth showing beside your offers.</summary>
    public sealed class Notice
    {
        public string Id;
        public string Title;
        public string Text;
        public string Link;
    }

    /// <summary>
    /// The Eldorado item and currency APIs. Your own offers need the seller token. The public listings
    /// do not, and their default order is the one buyers see on the site. For currency that is by price.
    /// </summary>
    public sealed class Market
    {
        private const string Base = "https://www.eldorado.gg";
        private const string Pictures = "https://assetsdelivery.eldorado.gg/v7/_offers-v2_/";   // the API only gives file names
        private const int PageSize = 50;   // the API rejects 100
        private const string Listing = "/api/v1/item-management/offers";
        private const string Mine = "/api/v1/item-management/me/offers";
        private const string CurrencyListing = "/api/v1/currency-management/offers";
        private const string MyCurrency = "/api/v1/currency-management/me/offers";
        private const string Sold = "/api/v1/orders/me";
        private const string OrderPage = "/dashboard/orders/sold";
        private const int TopRivals = 5, MaxOrderPages = 8;

        // Orders are the alarm's job, so only what the alarm doesn't cover is listed here.
        private static readonly Dictionary<string, string> Worth = new Dictionary<string, string>
        {
            ["BuyerContactedSeller"] = "A buyer messaged you",
            ["ConversationCreated"] = "New conversation",
            ["ConversationCreatedByAdmin"] = "Eldorado opened a conversation",
            ["OrderDisputed"] = "Order disputed",
            ["ReviewCompleted"] = "New review",
            ["WarrantyClaimIssued"] = "Warranty claim",
            ["ItemAutoDeliveryCancelled"] = "Auto delivery cancelled",
            ["InactivityFeePreDeduction"] = "Inactivity fee coming",
            ["UserSuspended"] = "Your account was suspended",
        };
        private const int CallGapMs = 1500, DefaultHoldSeconds = 60, WriteAttempts = 5;

        private readonly string clientId;
        private readonly string clientSecret;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private readonly object gate = new object();
        private string token;
        private DateTime tokenExpires;
        private DateTime nextCall, holdUntil;
        private readonly object holdLock = new object();   // holdUntil alone, so reading it never waits behind a sleeping call

        public Market(string clientId, string clientSecret)
        {
            this.clientId = clientId;
            this.clientSecret = clientSecret;
        }

        public List<Offer> Offers()
        {
            var offers = new List<Offer>();
            for (var page = 1; ; page++)
            {
                // Eldorado dropped "/me/offers/me/search" (404) on 2026-12-01; "/me/offers" pages the same way.
                var reply = Read(Mine, new Dictionary<string, string>
                {
                    ["pageIndex"] = page.ToString(),
                    ["pageSize"] = PageSize.ToString(),
                }, true);
                offers.AddRange(Rows(reply).Select(ToOffer));
                if (page >= Whole(reply, "totalPages")) break;
            }
            // Eldorado has no "all my currency offers" call, so this asks per game the seller already trades in.
            foreach (var game in offers.Select(o => o.GameId).Distinct().ToList()) offers.AddRange(CurrencyOffers(game));
            return offers;
        }

        private List<Offer> CurrencyOffers(string game)
        {
            var offers = new List<Offer>();
            var filter = json.Serialize(new Dictionary<string, object>
            {
                ["augmentedGameFilter"] = new Dictionary<string, string> { ["gameId"] = game, ["category"] = "Currency" },
            });
            for (var page = 1; ; page++)
            {
                var text = Call("GET", $"{MyCurrency}?pageIndex={page}&pageSize={PageSize}", filter, true);
                var reply = Parse(text);
                offers.AddRange(Rows(reply).Select(ToOffer));
                if (page >= Whole(reply, "totalPages")) return offers;
            }
        }

        /// <summary>Walks the price order up to your price, then the site order if asked.</summary>
        public Standing Look(Offer offer, bool walkSite)
        {
            var standing = new Standing();
            // Listings carry USD prices only, so an offer priced in another currency has nothing to compare with.
            if (offer.Currency != "USD")
            {
                standing.Total = Whole(Read(ListingOf(offer), Filter(offer, 1), false), "recordCount");
                if (walkSite && offer.IsListed) WalkSite(offer, standing);
                return standing;
            }
            var seen = 0;
            for (var page = 1; ; page++)
            {
                var query = Filter(offer, page);
                query["offerSortingCriterion"] = "Price";
                query["isAscending"] = "true";
                var reply = Read(ListingOf(offer), query, false);
                standing.Total = Whole(reply, "recordCount");
                var rows = Results(reply).ToList();
                var passed = false;
                foreach (var raw in rows)
                {
                    var row = Inner(raw);
                    seen++;
                    if (offer.IsCurrency && UnitName(Text(row, "unitSystem")) != offer.Unit) continue;   // prices per 1K and per 1M don't compare
                    var price = Money(row, "pricePerUnitInUSD");
                    if (standing.Lowest == null || price < standing.Lowest) standing.Lowest = price;
                    if (price < offer.Price) standing.Cheaper++;
                    if (Text(row, "id") == offer.Id)
                    {
                        standing.PricePlace = seen;
                        standing.You = ToRival(raw, seen, true);
                    }
                    else if (price == offer.Price)
                    {
                        standing.Tied++;
                    }
                    if (price > offer.Price)
                    {
                        passed = true;
                        if (standing.Next == null || price < standing.Next) standing.Next = price;
                    }
                }
                // The currency listing ignores the price sort, so only a full walk finds its lowest price.
                if (!offer.IsCurrency && passed) break;
                if (rows.Count == 0 || page >= Whole(reply, "totalPages")) break;
            }
            if (offer.IsCurrency && standing.PricePlace != null) standing.PricePlace = standing.Cheaper + 1;
            if (walkSite && offer.IsListed) WalkSite(offer, standing);
            return standing;
        }

        /// <summary>One page of a game's public listing in the order buyers see it, for the market watch.</summary>
        public List<Listed> Sweep(string gameId, string category, int page, out int pages, out long records)
        {
            var reply = Read(Listing, new Dictionary<string, string>
            {
                ["gameId"] = gameId,
                ["category"] = category,
                ["pageIndex"] = page.ToString(),
                ["pageSize"] = PageSize.ToString(),
            }, false);
            pages = Whole(reply, "totalPages");
            records = Whole(reply, "recordCount");
            return Results(reply).Select(ToListed).ToList();
        }

        private static Listed ToListed(Dictionary<string, object> row)
        {
            var raw = Inner(row);
            var user = Part(row, "user");
            var alias = Text(raw, "gameSeoAlias");
            var art = Part(raw, "mainOfferImage");
            var file = art == null ? "" : Text(art, "smallImage");
            var values = List(raw, "tradeEnvironmentValues").ToList();
            var name = values.Count > 0 ? Text(values[values.Count - 1], "value") : Text(raw, "offerTitle");
            return new Listed
            {
                Id = Text(raw, "id"),
                Product = Text(raw, "standardizedProductKey"),
                Name = name,
                Size = Bundle.Size(Text(raw, "offerTitle"), values.Count > 0 ? name : ""),   // without values the name is the title
                Kind = values.Count > 1 ? Text(values[0], "value") : "",
                Picture = file.Length == 0 ? "" : Pictures + Uri.EscapeDataString(file),
                Seller = user == null ? "" : Text(user, "username"),
                Link = alias.Length == 0 ? "" : $"/{alias}/oi/{Text(raw, "id")}",   // the sweep reads item listings only, and items live under /oi/
                Quantity = Whole(raw, "quantity"),
                Price = Money(raw, "pricePerUnitInUSD"),
            };
        }

        public void SetPrice(Offer offer, double amount) =>
            Send("PUT", offer.IsCurrency ? $"{MyCurrency}/{offer.Id}/change-price" : $"{Mine}/{offer.Id}/price",
                json.Serialize(new Dictionary<string, object> { ["amount"] = amount, ["currency"] = offer.Currency }));

        public void SetQuantity(Offer offer, int quantity) =>
            Send("PUT", offer.IsCurrency ? $"{MyCurrency}/{offer.Id}/change-quantity" : $"{Mine}/{offer.Id}/quantity",
                quantity.ToString(CultureInfo.InvariantCulture));

        /// <summary>
        /// Uploads one PNG as an offer picture. The seller swagger doesn't list this address, but it is the one
        /// the site uses and it takes the seller key: multipart field "image", reply {"localPaths": [...]}.
        /// </summary>
        public OfferPicture UploadOfferPicture(byte[] png)
        {
            var boundary = "SellerDesk" + Guid.NewGuid().ToString("N");
            byte[] body;
            using (var stream = new MemoryStream())
            {
                void Put(string text)
                {
                    var bytes = Encoding.UTF8.GetBytes(text);
                    stream.Write(bytes, 0, bytes.Length);
                }
                Put($"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"offer.png\"\r\nContent-Type: image/png\r\n\r\n");
                stream.Write(png, 0, png.Length);
                Put($"\r\n--{boundary}--\r\n");
                body = stream.ToArray();
            }
            var reply = Parse(
                Call("POST", "/api/files/me/Offer", body, "multipart/form-data; boundary=" + boundary, true));
            var names = (reply != null && reply.TryGetValue("localPaths", out var raw) && raw is IEnumerable list && !(raw is string)
                    ? list.OfType<string>() : Enumerable.Empty<string>())
                .Select(p => p.Substring(p.LastIndexOf('/') + 1)).ToList();
            string Named(string size) => names.FirstOrDefault(n => n.Contains(size + "."));
            var picture = new OfferPicture { Small = Named("Small"), Large = Named("Large"), Original = Named("Original") };
            if (picture.Small == null || picture.Large == null || picture.Original == null)
                throw new MarketError("Eldorado took the picture but didn't say where it put it.");
            return picture;
        }

        private readonly Dictionary<string, Dictionary<string, object>> libraries = new Dictionary<string, Dictionary<string, object>>();

        /// <summary>The catalog's picture file name for an item (such as Rubber_Duck.png), or "" when it has none.</summary>
        public string ItemImageName(string gameId, string itemId)
        {
            var library = Library(gameId);
            // Item types hold their items in childTradeEnvironments, any depth.
            IEnumerable<Dictionary<string, object>> All(IEnumerable<Dictionary<string, object>> level) =>
                level.SelectMany(e => new[] { e }.Concat(All(List(e, "childTradeEnvironments"))));
            var item = All(List(library, "tradeEnvironments")).FirstOrDefault(e => Text(e, "id") == itemId);
            return item == null ? "" : Text(item, "imageLocation");
        }

        private Dictionary<string, object> Library(string gameId)
        {
            Dictionary<string, object> library;
            lock (libraries) libraries.TryGetValue(gameId, out library);
            if (library != null) return library;
            library = Read($"/api/library/{Uri.EscapeDataString(gameId)}/CustomItem", new Dictionary<string, string>(), false);
            lock (libraries) libraries[gameId] = library;
            return library;
        }

        /// <summary>Lower case letters and digits, with the spellings that differ between sites made the same.
        /// Mirrors name_key in sellerdesk/stock.py.</summary>
        public static string NameKey(string name) =>
            Regex.Replace((name ?? "").ToLowerInvariant().Replace("magazine", "mag").Replace("blueprint", "recipe"), "[^a-z0-9]", "");

        /// <summary>The game's catalog entry with this name, or null.</summary>
        public CatalogItem FindItem(string gameId, string name)
        {
            var key = NameKey(name);
            if (key.Length == 0) return null;
            foreach (var kind in List(Library(gameId), "tradeEnvironments"))
            {
                var left = new Stack<Dictionary<string, object>>(List(kind, "childTradeEnvironments"));
                while (left.Count > 0)
                {
                    var entry = left.Pop();
                    var inside = List(entry, "childTradeEnvironments").ToList();
                    foreach (var child in inside) left.Push(child);
                    if (inside.Count == 0 && NameKey(Text(entry, "value")) == key)
                        return new CatalogItem { GameId = gameId, Id = Text(entry, "id"), Name = Text(entry, "value"), KindId = Text(kind, "id"), Kind = Text(kind, "value") };
                }
            }
            return null;
        }

        /// <summary>The cheapest sellers of a catalog item, lowest price first: one page of the public listing.</summary>
        public SellerPage Cheapest(CatalogItem item)
        {
            var query = Filter(new Offer { GameId = item.GameId, Category = "CustomItem", EnvironmentId = item.KindId, EnvironmentValues = new[] { item.Kind, item.Name } }, 1);
            query["offerSortingCriterion"] = "Price";
            query["isAscending"] = "true";
            var reply = Read(Listing, query, false);
            return new SellerPage { Total = Whole(reply, "recordCount"), Rows = Results(reply).Select((raw, i) => ToRival(raw, i + 1, false)).ToList() };
        }

        /// <summary>
        /// Lists a new item offer and returns its id. Never repeated by the caller: it may have landed.
        /// </summary>
        public string CreateItemOffer(NewOffer offer)
        {
            var body = json.Serialize(new Dictionary<string, object>
            {
                ["augmentedGame"] = new Dictionary<string, object>
                {
                    ["gameId"] = offer.GameId,
                    ["category"] = "CustomItem",
                    ["tradeEnvironmentId"] = offer.EnvironmentId,
                    ["offerAttributes"] = new object[0],
                },
                ["details"] = new Dictionary<string, object>
                {
                    ["offerTitle"] = offer.Title,
                    ["mainOfferImage"] = offer.Picture == null ? null : new Dictionary<string, object>
                    {
                        ["smallImage"] = offer.Picture.Small,
                        ["largeImage"] = offer.Picture.Large,
                        ["originalSizeImage"] = offer.Picture.Original,
                    },
                    ["description"] = offer.Description,
                    ["guaranteedDeliveryTime"] = offer.Delivery,
                    ["pricing"] = new Dictionary<string, object>
                    {
                        ["quantity"] = offer.Quantity,
                        ["minQuantity"] = Math.Max(1, offer.MinQuantity),
                        ["pricePerUnit"] = new Dictionary<string, object> { ["amount"] = offer.Price, ["currency"] = "USD" },
                    },
                },
            });
            var reply = Call("POST", Mine, body, true);
            try
            {
                var made = Parse(reply);
                return made == null ? "" : Text(made, "id");
            }
            catch (ArgumentException)
            {
                return "";
            }
        }

        public void Pause(Offer offer) => Switch(offer, "pause");

        public void Resume(Offer offer) => Switch(offer, "resume");

        private void Switch(Offer offer, string action)
        {
            if (offer.IsCurrency) Send("PUT", $"{MyCurrency}/{offer.Id}/{action}", null);
            else Send("POST", $"{Mine}/{offer.Id}/{action}", null);
        }

        private static string ListingOf(Offer offer) => offer.IsCurrency ? CurrencyListing : Listing;

        // Offers Eldorado gives no product page, so their list is the filtered listing.
        private readonly ConcurrentDictionary<string, bool> noProduct = new ConcurrentDictionary<string, bool>();

        /// <summary>
        /// One page of the sellers as the item's own page on the site lists them: "Recommended", or "Cheapest first".
        /// The filtered listing's own order isn't the one buyers see, so it only stands in where there is no such page.
        /// </summary>
        private Dictionary<string, object> SitePage(Offer offer, int page, bool cheapest)
        {
            void Order(Dictionary<string, string> query)
            {
                if (!cheapest) return;
                query["offerSortingCriterion"] = "Price";
                query["isAscending"] = "true";
            }
            if (offer.HasItem && !noProduct.ContainsKey(offer.Id))
            {
                var own = new Dictionary<string, string> { ["pageIndex"] = page.ToString(), ["pageSize"] = PageSize.ToString() };
                Order(own);
                try
                {
                    return Read($"{Listing}/{offer.Id}/product", own, false);
                }
                catch (MarketError error) when (error.Status == 400 || error.Status == 404)
                {
                    noProduct[offer.Id] = true;
                }
            }
            var filter = Filter(offer, page);
            // A kind like "Other" holds many items, so the item's name narrows it.
            if (!offer.IsCurrency && !offer.HasItem) filter["searchQuery"] = ItemName(offer.Title);
            Order(filter);
            return Read(ListingOf(offer), filter, false);
        }

        /// <summary>"Snowball x1 | ARC Raiders | Fast Delivery" is a Snowball. Mirrors item_name in sellerdesk/autoprice.py.</summary>
        private static string ItemName(string title)
        {
            var name = (title ?? "").Split('|')[0];
            name = Regex.Replace(name, @"^\s*(?:x\s*\d+|\d+\s*[x×*])\s*", "", RegexOptions.IgnoreCase);
            return Regex.Replace(name, @"\s*(?:x\s*\d+|\d+\s*[x×*]|[x×]\s*\d+)\s*$", "", RegexOptions.IgnoreCase).Trim();
        }

        /// <summary>The seller list for the offer panel. Page 1 is the top of the list; places count on from there.</summary>
        public SellerPage Sellers(Offer offer, bool cheapest, int page)
        {
            var reply = SitePage(offer, page, cheapest);
            var place = (page - 1) * PageSize;
            var list = new SellerPage { Total = Whole(reply, "recordCount"), More = page < Whole(reply, "totalPages") };
            foreach (var raw in Results(reply))
            {
                place++;
                var row = Inner(raw);
                if (offer.IsCurrency && UnitName(Text(row, "unitSystem")) != offer.Unit) continue;   // prices per 1K and per 1M don't compare
                list.Rows.Add(ToRival(raw, place, Text(row, "id") == offer.Id));
            }
            return list;
        }

        private void WalkSite(Offer offer, Standing standing)
        {
            var top = new List<Rival>();
            standing.Rivals = top;
            var seen = 0;
            for (var page = 1; ; page++)
            {
                var reply = SitePage(offer, page, false);
                var rows = Results(reply).ToList();
                foreach (var raw in rows)
                {
                    seen++;
                    var mine = Text(Inner(raw), "id") == offer.Id;
                    if (seen <= TopRivals) top.Add(ToRival(raw, seen, mine));
                    if (!mine) continue;
                    standing.SitePlace = seen;
                    standing.You = ToRival(raw, seen, true);
                    return;
                }
                if (rows.Count == 0 || page >= Whole(reply, "totalPages")) return;
            }
        }

        private static Rival ToRival(Dictionary<string, object> raw, int place, bool mine)
        {
            var user = Part(raw, "user");
            var info = Part(raw, "userOrderInfo");
            var delivery = Part(raw, "deliveryTime");
            var median = delivery == null ? "" : Text(delivery, "deliveryTimeMedian");
            return new Rival
            {
                Place = place,
                Seller = user == null ? "" : Text(user, "username"),
                Price = Money(Inner(raw), "pricePerUnitInUSD"),
                Minutes = TimeSpan.TryParse(median, CultureInfo.InvariantCulture, out var span) ? span.TotalMinutes : (double?)null,
                Score = info != null && (info.TryGetValue("feedbackScore", out var score) || info.TryGetValue("reviewScore", out score)) && score != null
                    ? Convert.ToDouble(score, CultureInfo.InvariantCulture) : (double?)null,
                Ratings = info != null && info.TryGetValue("ratingCount", out var count) && count != null
                    ? Convert.ToInt64(count, CultureInfo.InvariantCulture) : 0,
                Stock = Inner(raw).TryGetValue("quantity", out var stock) && stock != null ? Convert.ToInt64(stock, CultureInfo.InvariantCulture) : 0,
                IsYou = mine,
            };
        }

        // ---------- orders, sales and notices ----------

        /// <summary>Orders that still need you, which a walk of recent orders may have passed.</summary>
        public List<SoldOrder> OpenOrders() => OrdersIn("Paid").Concat(OrdersIn("Disputed")).ToList();

        /// <summary>Every order in this state, page after page: past one page, the rest would never show.</summary>
        private List<SoldOrder> OrdersIn(string state)
        {
            var orders = new List<SoldOrder>();
            var cursor = "";
            for (var page = 0; page < 6; page++)
            {
                var query = new Dictionary<string, string>
                {
                    ["displayFilter"] = "DisplaySellingOrders",
                    ["orderState"] = state,
                    ["pageSize"] = PageSize.ToString(),
                };
                if (cursor.Length > 0)
                {
                    query["pageDirection"] = "Next";
                    query["cursorValue"] = cursor;
                }
                var reply = Read(Sold + "/seller/orders", query, true);
                var rows = List(reply, "results").Select(ToOrder).ToList();
                orders.AddRange(rows);
                cursor = Text(reply, "nextPageCursor");
                if (rows.Count == 0 || cursor.Length == 0) break;
            }
            return orders;
        }

        /// <summary>Newest first, back to the given day. The sales export can't tell offers apart, so this can.</summary>
        public List<SoldOrder> RecentOrders(DateTime since)
        {
            var orders = new List<SoldOrder>();
            var cursor = "";
            for (var page = 0; page < MaxOrderPages; page++)
            {
                var query = new Dictionary<string, string>
                {
                    ["displayFilter"] = "DisplaySellingOrders",
                    ["pageSize"] = PageSize.ToString(),
                };
                if (cursor.Length > 0)
                {
                    query["pageDirection"] = "Next";
                    query["cursorValue"] = cursor;
                }
                var reply = Read(Sold + "/seller/orders", query, true);
                var rows = List(reply, "results").Select(ToOrder).ToList();
                orders.AddRange(rows);
                cursor = Text(reply, "nextPageCursor");
                if (rows.Count == 0 || cursor.Length == 0 || rows[rows.Count - 1].Placed < since) break;
            }
            return orders;
        }

        private static SoldOrder ToOrder(Dictionary<string, object> raw)
        {
            var offer = Part(raw, "orderOfferDetails") ?? new Dictionary<string, object>();
            var money = Part(raw, "totalPrice") ?? new Dictionary<string, object>();
            var state = Part(raw, "state");
            var review = Part(raw, "review");
            var dispute = Part(raw, "latestDispute");
            var cancelled = Part(raw, "cancelation");
            var title = Text(offer, "offerTitle");
            if (title.Length == 0) title = Text(offer, "gameCategoryTitle");
            var placed = Moment(Text(raw, "createdDate")) ?? DateTime.UtcNow;
            return new SoldOrder
            {
                Id = Text(raw, "id"),
                OfferId = Text(raw, "offerId"),
                Title = title.Length > 0 ? title : "Order",
                Kind = Text(offer, "gameCategoryTitle").Length > 0 ? Text(offer, "gameCategoryTitle") : "Other",
                Buyer = Text(raw, "buyerUsername"),
                Quantity = Whole(raw, "purchaseQuantity"),
                Total = money.TryGetValue("amount", out var amount) ? Convert.ToDouble(amount, CultureInfo.InvariantCulture) : 0,
                Currency = Text(money, "currency"),
                State = state == null ? "" : Text(state, "state"),
                Placed = placed,
                Started = Moment(Text(raw, "deliveryStartedDate")) ?? placed,
                WindowSeconds = WindowOf(Text(offer, "guaranteedDeliveryTime")),
                TookMinutes = TimeSpan.TryParse(Text(raw, "deliveryTime"), CultureInfo.InvariantCulture, out var took) ? took.TotalMinutes : (double?)null,
                Review = review == null ? "" : Text(review, "reviewRating"),
                Dispute = dispute == null ? "" : Text(dispute, "reason").Replace('_', ' '),
                Cancelled = cancelled == null ? "" : Text(cancelled, "reason"),
                Category = Text(offer, "category"),
                RequestId = Text(offer, "boostingRequestId"),
            }.Retitle();
        }

        private static DateTime? Moment(string text) =>
            DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var when)
                ? when : (DateTime?)null;

        private static int? WindowOf(string promise)
        {
            var match = Regex.Match(promise, @"^(Minute|Hour|Day)(\d+)$");
            if (!match.Success) return null;
            var size = match.Groups[1].Value == "Minute" ? 60 : match.Groups[1].Value == "Hour" ? 3600 : 86400;
            return size * int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
        }

        public void Deliver(string orderId) => Send("PUT", $"{Sold}/{orderId}/deliver", null);

        public void ExtendDelivery(string orderId, string time, string reason) =>
            Send("POST", $"{Sold}/{orderId}/extend-delivery-time", json.Serialize(new Dictionary<string, object>
            {
                ["time"] = time,
                ["reason"] = reason,
            }));

        /// <summary>
        /// Eldorado answers this one with CSV, opened by a byte order mark. It lists completed orders only, and
        /// "Order Date" is the day the money cleared, so this says what was paid out, not what was sold.
        /// </summary>
        public List<Sale> Sales(DateTime from, DateTime until)
        {
            // Eldorado refuses a 90-day range ("invalid values: FromDate, UntilDate", seen 2026-12-05) while 30
            // days work, so a long range is read in 30-day pieces that don't overlap.
            var all = new List<Sale>();
            for (var start = from; start < until; start = start.AddDays(30).AddSeconds(1))
            {
                var end = start.AddDays(30) < until ? start.AddDays(30) : until;
                all.AddRange(SalesPiece(start, end));
            }
            return all;
        }

        private List<Sale> SalesPiece(DateTime from, DateTime until)
        {
            string Stamp(DateTime moment) => Uri.EscapeDataString(moment.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture));
            var text = Call("GET", $"{Sold}/sold-order-data?fromDate={Stamp(from)}&untilDate={Stamp(until)}", null, true);
            var lines = text.TrimStart('\uFEFF').Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);
            var sales = new List<Sale>();
            if (lines.Length == 0) return sales;
            var names = Fields(lines[0]);
            foreach (var line in lines.Skip(1))
            {
                var values = Fields(line);
                string Value(string name)
                {
                    var at = names.IndexOf(name);
                    return at >= 0 && at < values.Count ? values[at] : "";
                }
                double Amount(string name) => double.TryParse(Value(name), NumberStyles.Float | NumberStyles.AllowThousands, CultureInfo.InvariantCulture, out var number) ? number : 0;
                if (!DateTime.TryParse(Value("Order Date"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var when)) continue;
                sales.Add(new Sale { When = when, Kind = Value("Description"), Amount = Amount("Amount $"), Fees = Amount("Seller Fees $"), Net = Amount("Net Income $") });
            }
            return sales;
        }

        private static List<string> Fields(string line)
        {
            var fields = new List<string>();
            var field = new StringBuilder();
            var quoted = false;
            for (var i = 0; i < line.Length; i++)
            {
                var c = line[i];
                if (c == '"' && quoted && i + 1 < line.Length && line[i + 1] == '"')
                {
                    field.Append('"');
                    i++;
                }
                else if (c == '"')
                {
                    quoted = !quoted;
                }
                else if (c == ',' && !quoted)
                {
                    fields.Add(field.ToString());
                    field.Clear();
                }
                else
                {
                    field.Append(c);
                }
            }
            fields.Add(field.ToString());
            return fields;
        }

        public List<Notice> Notices()
        {
            var reply = Read("/api/notifications/me", new Dictionary<string, string>
            {
                ["notificationReadStatuses"] = "IsUnread",
                ["pageSize"] = "30",
            }, true);
            var results = List(reply, "results").ToList();
            Requests.Harvest(results);
            return results.Select(ToNotice).Where(n => n != null).ToList();
        }

        /// <summary>
        /// Reads read and unread notifications for buyer requests the unread poll missed. The request comes a
        /// few minutes before its order and Eldorado sends ~200 requests a day, so this pages back only until
        /// it passes the oldest order still missing one; a request not found by then is not looked for again.
        /// </summary>
        public void BackfillRequests(IEnumerable<SoldOrder> orders, int maxPages = 4)
        {
            var list = orders.ToList();
            ReadRequestDetails(list, maxPages >= 20 ? 40 : 8);
            var waiting = list.Where(o => o.RequestId.Length > 0 && !Requests.Has(o.RequestId) && Requests.Find(o.RequestId).Length == 0)
                .GroupBy(o => o.RequestId).Select(g => g.First()).ToList();
            if (waiting.Count == 0)
            {
                foreach (var order in list) order.Retitle();
                return;
            }
            var missing = waiting.Select(o => o.RequestId).ToList();
            var target = waiting.Min(o => o.Placed).AddHours(-2);
            var reached = new List<DateTime>();
            // The filter takes one status per call (a comma list answers only the first).
            foreach (var status in new[] { "IsUnread", "IsRead" })
            {
                var cursor = "";
                var oldest = DateTime.MaxValue;
                for (var page = 0; page < maxPages && missing.Count > 0; page++)
                {
                    var query = new Dictionary<string, string>
                    {
                        ["notificationReadStatuses"] = status,
                        ["pageSize"] = "50",
                    };
                    if (cursor.Length > 0)
                    {
                        query["pageDirection"] = "Next";
                        query["cursorValue"] = cursor;
                    }
                    var reply = Read("/api/notifications/me", query, true);
                    var results = List(reply, "results").ToList();
                    Requests.Harvest(results);
                    missing.RemoveAll(Requests.Has);
                    foreach (var row in results)
                    {
                        var when = Moment(Text(Part(row, "notification") ?? Part(row, "customNotification") ?? row, "notificationDate"));
                        if (when.HasValue && when.Value < oldest) oldest = when.Value;
                    }
                    cursor = Text(reply, "nextPageCursor");
                    if (results.Count == 0 || cursor.Length == 0)
                    {
                        oldest = DateTime.MinValue;   // this status has nothing older
                        break;
                    }
                    if (oldest < target) break;
                }
                reached.Add(oldest);
            }
            // Both lists read back past an order's time: its request is gone, so stop asking for it. A deep
            // search that ran out of pages gives up on the rest too: new notifications only push them further.
            if (maxPages >= 20) Requests.GiveUp(missing);
            else if (reached.Count == 2)
            {
                var covered = reached.Max();
                Requests.GiveUp(waiting.Where(o => missing.Contains(o.RequestId) && o.Placed.AddHours(-2) > covered)
                    .Select(o => o.RequestId));
            }
            foreach (var order in list) order.Retitle();
        }

        /// <summary>
        /// Reads each request order's full request (GET /api/boostingOffers/boostingRequests/{id}/details,
        /// the call the site's order page makes): every field with its label, including the ones the
        /// notification leaves out. Newest orders first, at most `limit` calls a pass; each is read once.
        /// </summary>
        private void ReadRequestDetails(List<SoldOrder> orders, int limit)
        {
            var waiting = orders.Where(o => o.RequestId.Length > 0 && !Requests.HasDetails(o.RequestId))
                .OrderByDescending(o => o.Placed).Select(o => o.RequestId).Distinct().Take(limit).ToList();
            foreach (var id in waiting)
            {
                try
                {
                    var reply = Read($"/api/boostingOffers/boostingRequests/{Uri.EscapeDataString(id)}/details", new Dictionary<string, string>(), true);
                    Requests.Learn(id, List(reply, "descriptionValues")
                        .Select(v => new[] { Text(v, "label"), Text(v, "value") }).ToList());
                }
                catch (MarketError error) when (error.Status == 404)
                {
                    Requests.Learn(id, null);
                }
                catch (MarketError error)
                {
                    Config.Log("request details: " + error.Message);
                    return;   // a rate limit or a dropped line: try the rest on the next pass
                }
            }
        }

        private static Notice ToNotice(Dictionary<string, object> raw)
        {
            var custom = Part(raw, "customNotification");
            if (custom != null)
                return new Notice { Id = Text(custom, "id"), Title = Text(custom, "subject"), Text = Text(custom, "text"), Link = Text(custom, "redirectUrl") };
            var plain = Part(raw, "notification");
            if (plain == null || !Worth.TryGetValue(Text(plain, "event"), out var title)) return null;
            var details = Part(plain, "details") ?? new Dictionary<string, object>();
            var bits = new[] { Text(details, "title"), Text(details, "buyerUsername") }.Where(b => b.Length > 0);
            return new Notice { Id = Text(plain, "id"), Title = title, Text = string.Join(", ", bits), Link = OrderPage };
        }

        /// <summary>Eldorado's own bulk call, which reports how many offers it changed.</summary>
        public int SetDelivery(string gameId, string category, string promise)
        {
            var path = category == "Currency" ? $"{MyCurrency}/bulk/change-delivery-time" : $"{Mine}/delivery-time";
            var text = Call("POST", path, json.Serialize(new Dictionary<string, object>
            {
                ["deliveryTime"] = promise,
                ["offerState"] = "Active",
                ["augmentedGameFilter"] = new Dictionary<string, string> { ["gameId"] = gameId, ["category"] = category },
            }), true);
            return Whole(Parse(text), "bulkActionOffersCount");
        }

        private static Dictionary<string, string> Filter(Offer offer, int page)
        {
            var query = new Dictionary<string, string>
            {
                ["gameId"] = offer.GameId,
                ["category"] = offer.Category,
                ["pageIndex"] = page.ToString(),
                ["pageSize"] = PageSize.ToString(),
            };
            if (!offer.IsCurrency) query["includeDeliveryMedians"] = "true";
            if (offer.EnvironmentValues.Length == 0)
            {
                if (!offer.IsCurrency) query["searchQuery"] = offer.Title;   // a currency offer has no title of its own
                return query;
            }
            query["tradeEnvironmentId"] = offer.EnvironmentId;
            for (var i = 0; i < Math.Min(offer.EnvironmentValues.Length, 3); i++)
                query["tradeEnvironmentValue" + i] = offer.EnvironmentValues[i];
            return query;
        }

        private static Offer ToOffer(Dictionary<string, object> raw)
        {
            var values = List(raw, "tradeEnvironmentValues").ToList();
            var money = raw.TryGetValue("pricePerUnit", out var m) ? m as Dictionary<string, object> : null;
            var art = raw.TryGetValue("mainOfferImage", out var a) ? a as Dictionary<string, object> : null;
            string Picture(string size)
            {
                var file = art == null ? "" : Text(art, size);
                return file.Length == 0 ? "" : Pictures + Uri.EscapeDataString(file);
            }
            var title = Text(raw, "offerTitle");
            var alias = Text(raw, "gameSeoAlias").Replace('-', ' ');
            var category = Text(raw, "category");
            return new Offer
            {
                Id = Text(raw, "id"),
                Title = title.Length > 0 ? title : CultureInfo.InvariantCulture.TextInfo.ToTitleCase(alias),
                Kind = category == "Currency" ? "Currency" : string.Join(", ", values.Select(v => Text(v, "value"))),
                Unit = UnitName(Text(raw, "unitSystem")),
                GameId = Text(raw, "gameId"),
                Category = category,
                EnvironmentId = values.Count > 0 ? Text(values[0], "id") : "",
                EnvironmentValues = values.Select(v => Text(v, "value")).ToArray(),
                Price = money == null ? 0 : Convert.ToDouble(money["amount"], CultureInfo.InvariantCulture),
                Currency = money == null ? "USD" : Text(money, "currency"),
                Quantity = Whole(raw, "quantity"),
                State = Text(raw, "offerState"),
                Game = CultureInfo.InvariantCulture.TextInfo.ToTitleCase(Regex.Replace(alias, " (items|coins|gold|currency|accounts|top ups|gift cards|boosting)$", "")),
                Delivery = Text(raw, "guaranteedDeliveryTime"),
                Description = Text(raw, "description"),
                Picture = Picture("smallImage"),
                LargePicture = Picture("largeImage"),
            };
        }

        private static string UnitName(string system)
        {
            var size = Regex.Match(system, @"\d+$").Value;
            return size == "1000000" ? "1M" : size == "1000" ? "1K" : size == "1" ? "" : size;
        }

        // ---------- transport ----------

        private Dictionary<string, object> Read(string path, Dictionary<string, string> query, bool signed)
        {
            var pairs = query.Select(p => p.Key + "=" + Uri.EscapeDataString(p.Value));
            var text = Call("GET", path + "?" + string.Join("&", pairs), null, signed);
            return Parse(text);
        }

        private void Send(string method, string path, string body) => Call(method, path, body, true);

        // The dashboard's outbox waits out a rate limit itself and shows it on the rows, so its writes try once.
        [ThreadStatic] private static bool oneTry;

        public static void OneTry(Action call)
        {
            oneTry = true;
            try
            {
                call();
            }
            finally
            {
                oneTry = false;
            }
        }

        /// <summary>When Eldorado's last rate limit lifts, in UTC; in the past when none holds.</summary>
        public DateTime HeldUntil
        {
            get
            {
                DateTime own;
                lock (holdLock) own = holdUntil;
                var shared = SharedHold();
                return shared > own ? shared : own;
            }
        }

        private string Call(string method, string path, string body, bool signed) =>
            Call(method, path, body == null ? null : Encoding.UTF8.GetBytes(body), "application/json", signed);

        private string Call(string method, string path, byte[] body, string contentType, bool signed)
        {
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    return Once(method, path, body, contentType, signed);
                }
                catch (MarketError error) when (signed && error.Status == 401 && attempt == 1)
                {
                    token = null;   // revoked or expired early: retry once with a fresh token
                }
                catch (MarketError error) when (method != "GET" && error.Status == 429 && attempt < WriteAttempts && !oneTry)
                {
                    // Your change still matters after the limit lifts, and Pace waits that long.
                }
            }
        }

        /// <summary>Spaces every call out, and waits out a limit Eldorado has announced.</summary>
        private void Pace()
        {
            // Each call books its slot under the lock and sleeps outside it, so a long hold never freezes a
            // thread that only wants to read HeldUntil.
            TimeSpan wait;
            lock (gate)
            {
                var now = DateTime.UtcNow;
                DateTime held;
                lock (holdLock) held = holdUntil;
                var shared = SharedHold();
                if (shared > held) held = shared;
                var ready = nextCall > held ? nextCall : held;
                if (ready < now) ready = now;
                nextCall = ready.AddMilliseconds(CallGapMs);
                wait = ready - now;
            }
            if (wait > TimeSpan.Zero) Thread.Sleep(wait);
        }

        // The alarm process runs its own market watch, with its own Market. Eldorado limits by address, so a
        // hold one process is told about must hold the other too: it is left in a small file both read.
        private static string HoldPath => Path.Combine(Config.Home, "eldorado-hold.txt");

        private static DateTime SharedHold()
        {
            try
            {
                return File.Exists(HoldPath) && long.TryParse(File.ReadAllText(HoldPath), NumberStyles.Integer, CultureInfo.InvariantCulture, out var ticks)
                    ? new DateTime(ticks, DateTimeKind.Utc) : DateTime.MinValue;
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is ArgumentOutOfRangeException)
            {
                return DateTime.MinValue;
            }
        }

        private static void ShareHold(DateTime until)
        {
            try
            {
                if (until <= SharedHold()) return;
                Directory.CreateDirectory(Config.Home);
                File.WriteAllText(HoldPath, until.Ticks.ToString(CultureInfo.InvariantCulture));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
            }
        }

        /// <summary>Eldorado's reply as a dictionary; a reply that isn't the JSON object expected is a MarketError.</summary>
        private Dictionary<string, object> Parse(string text)
        {
            try
            {
                return json.Deserialize<Dictionary<string, object>>(text) ?? new Dictionary<string, object>();
            }
            catch (Exception error) when (error is ArgumentException || error is InvalidOperationException)
            {
                throw new MarketError("Eldorado's answer wasn't readable. Try again in a minute.");
            }
        }

        private string Once(string method, string path, string body, bool signed) =>
            Once(method, path, body == null ? null : Encoding.UTF8.GetBytes(body), "application/json", signed);

        private string Once(string method, string path, byte[] body, string contentType, bool signed)
        {
            var request = (HttpWebRequest)WebRequest.Create(Base + path);
            request.Method = method;
            request.Timeout = 30000;
            request.ReadWriteTimeout = 30000;   // the default is 5 minutes of a stalled reply
            request.UserAgent = "SellerDesk";
            request.Accept = "application/json";
            request.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            if (signed) request.Headers[HttpRequestHeader.Authorization] = "Bearer " + Token();
            Pace();
            var bytes = body ?? new byte[0];
            if (method != "GET" || body != null)
            {
                if (method == "GET") AllowBody(request);
                request.ContentType = contentType;
                request.ContentLength = bytes.Length;
            }
            try
            {
                if (bytes.Length > 0)
                    using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch (WebException error) when (error.Response is HttpWebResponse response)
            {
                var status = (int)response.StatusCode;
                if (status == 429)
                {
                    var seconds = int.TryParse(response.Headers["Retry-After"], out var told) ? told : DefaultHoldSeconds;
                    var until = DateTime.UtcNow.AddSeconds(seconds);
                    lock (holdLock) if (until > holdUntil) holdUntil = until;   // a shorter answer never cuts a longer hold
                    ShareHold(until);
                    Config.Log($"eldorado 429 on {method} {path}: holding {seconds} s");
                }
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    var reply = reader.ReadToEnd();
                    if (status == 400) Config.Log($"eldorado 400 on {method} {path}: {reply}");
                    throw new MarketError(Explain(status, reply), status);
                }
            }
            catch (WebException error)
            {
                throw new MarketError("Can't reach Eldorado. " + error.Message);
            }
            catch (IOException error)
            {
                throw new MarketError("Eldorado's answer broke off. " + error.Message);
            }
            catch (ObjectDisposedException error)   // the connection was closed under the read
            {
                throw new MarketError("Eldorado's answer broke off. " + error.Message);
            }
        }

        // Eldorado's currency search is a GET that takes its filter as a JSON body, which .NET Framework
        // refuses to send. Its verb table has a flag for that and no public way to change it.
        private static void AllowBody(HttpWebRequest request)
        {
            const BindingFlags hidden = BindingFlags.Instance | BindingFlags.NonPublic;
            var verb = typeof(HttpWebRequest).GetProperty("CurrentMethod", hidden).GetValue(request);
            verb.GetType().GetField("ContentBodyNotAllowed", hidden).SetValue(verb, false);
        }

        private string Token()
        {
            if (token != null && DateTime.UtcNow < tokenExpires) return token;
            var body = json.Serialize(new Dictionary<string, string> { ["clientId"] = clientId, ["clientSecret"] = clientSecret });
            var reply = Parse(
                Once("POST", "/api/authentication/seller/token", body, false));
            token = Text(reply, "accessToken");
            var life = reply.ContainsKey("expiresIn") ? Whole(reply, "expiresIn") : 900;
            tokenExpires = DateTime.UtcNow.AddSeconds(life - 60);
            return token;
        }

        private static string Explain(int status, string body)
        {
            if (status == 401 || status == 403) return "Eldorado refused the seller key. Check it in Settings.";
            if (status == 429) return "Eldorado asked for fewer requests. Wait a minute and try again.";
            // Eldorado's own errors look like {"code":400,"messages":["..."],"correlationId":"..."}.
            var said = Regex.Match(body, "\"(?:messages?|detail|title)\"\\s*:\\s*\\[?\\s*\"([^\"]+)\"");
            return said.Success
                ? "Eldorado said: " + said.Groups[1].Value
                : $"Eldorado couldn't do that (status {status}). Try again, or change it on the site.";
        }

        // ---------- reply parsing ----------

        private static IEnumerable<Dictionary<string, object>> Results(Dictionary<string, object> reply) => List(reply, "results");

        private static IEnumerable<Dictionary<string, object>> Rows(Dictionary<string, object> reply) => Results(reply).Select(Inner);

        private static Dictionary<string, object> Inner(Dictionary<string, object> row) => Part(row, "offer") ?? row;

        private static Dictionary<string, object> Part(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) ? value as Dictionary<string, object> : null;

        private static IEnumerable<Dictionary<string, object>> List(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) && value is IEnumerable list && !(value is string)
                ? list.OfType<Dictionary<string, object>>()
                : Enumerable.Empty<Dictionary<string, object>>();

        private static string Text(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) ? Convert.ToString(value, CultureInfo.InvariantCulture) ?? "" : "";

        private static int Whole(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) && value != null ? Convert.ToInt32(value, CultureInfo.InvariantCulture) : 0;

        private static double Money(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) && value is Dictionary<string, object> money
                ? Convert.ToDouble(money["amount"], CultureInfo.InvariantCulture)
                : 0;
    }
}
