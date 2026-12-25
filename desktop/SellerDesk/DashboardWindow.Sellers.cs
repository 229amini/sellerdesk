using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// The seller list in the offer panel: the same sellers, prices and two orders a buyer sees on the item's page.
    /// Read when you open an offer or switch the order, never on a timer.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int SellersFreshSeconds = 60, SellersKept = 40;

        private sealed class SellerList
        {
            public List<Rival> Rows = new List<Rival>();
            public int Total, Page;
            public bool More, Busy;
            public string Note = "";
            public double Price;          // your price when it was read: a new one moves your place
            public DateTime At, Asked;
        }

        private readonly Dictionary<string, SellerList> sellerLists = new Dictionary<string, SellerList>();
        private string sellersOffer = "";

        private Dictionary<string, object> SellersToWeb()
        {
            var lists = new Dictionary<string, object>();
            foreach (var order in new[] { "site", "price" })
            {
                if (!sellerLists.TryGetValue(sellersOffer + "|" + order, out var list)) continue;
                lists[order] = new Dictionary<string, object>
                {
                    ["rows"] = list.Rows.Select(r => new Dictionary<string, object>
                    {
                        ["place"] = r.Place,
                        ["seller"] = r.Seller,
                        ["price"] = r.Price,
                        ["stock"] = r.Stock,
                        ["delivers"] = r.Minutes == null ? "" : OfferRow.Span(r.Minutes.Value),
                        ["score"] = r.Score == null ? "" : r.Score.Value.ToString("0.#", System.Globalization.CultureInfo.InvariantCulture) + "%",
                        ["ratings"] = r.Ratings,
                        ["you"] = r.IsYou,
                    }).ToList(),
                    ["total"] = list.Total,
                    ["more"] = list.More,
                    ["busy"] = list.Busy,
                    ["note"] = list.Note,
                    ["at"] = list.Page == 0 ? 0 : ToStamp(list.At),
                };
            }
            return new Dictionary<string, object> { ["offer"] = sellersOffer, ["lists"] = lists };
        }

        private static double ToStamp(DateTime utc) => (utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        private bool HandleSellers(string type, Func<string, string> text)
        {
            if (type != "sellers") return false;
            var row = rows.FirstOrDefault(r => r.Offer.Id == text("offer"));
            if (row == null) return true;
            sellersOffer = row.Offer.Id;
            ReadSellers(row.Offer, text("order") == "price", text("more") == "1");
            Later();
            return true;
        }

        private async void ReadSellers(Offer offer, bool cheapest, bool more)
        {
            var key = offer.Id + "|" + (cheapest ? "price" : "site");
            if (!sellerLists.TryGetValue(key, out var list)) sellerLists[key] = list = new SellerList();
            list.Asked = DateTime.UtcNow;
            var fresh = list.Page > 0 && list.Price == offer.Price && DateTime.UtcNow - list.At < TimeSpan.FromSeconds(SellersFreshSeconds);
            if (list.Busy || more && !list.More || !more && fresh) return;
            foreach (var old in sellerLists.Where(l => !l.Value.Busy).OrderByDescending(l => l.Value.Asked).Skip(SellersKept).Select(l => l.Key).ToList())
                sellerLists.Remove(old);
            var reader = market;
            if (reader.HeldUntil > DateTime.UtcNow)
            {
                list.Note = "Eldorado asked for fewer requests. Open this offer again in a minute.";
                return;
            }
            var page = more ? list.Page + 1 : 1;
            list.Busy = true;
            list.Note = "";
            try
            {
                var read = await Task.Run(() => reader.Sellers(offer, cheapest, page));
                // A seller who moved between two pages would show twice.
                list.Rows = page == 1 ? read.Rows : list.Rows.Concat(read.Rows.Where(r => !list.Rows.Any(o => o.Place == r.Place))).ToList();
                list.Total = read.Total;
                list.More = read.More;
                list.Page = page;
                list.Price = offer.Price;
                list.At = DateTime.UtcNow;
            }
            catch (MarketError error)
            {
                Config.Log("sellers: " + error.Message);
                list.Note = error.Message;
            }
            catch (Exception error)   // an odd reply must not take the window down
            {
                Config.Log("sellers: " + error);
                list.Note = "The seller list couldn't be read. Try again in a minute.";
            }
            list.Busy = false;
            Later();
        }
    }
}
