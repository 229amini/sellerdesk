using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;

namespace SellerDesk
{
    /// <summary>
    /// Changes not on Eldorado yet, kept on this PC, so closing, updating or a crash doesn't lose what you typed. After
    /// the next start they wait like a change made offline (see SendParked), which sends them only while the offer is
    /// still as it was when you made them. A refused one comes back red, and an edit on a closed offer comes back as
    /// typed. Encrypted like the last view, because a price you plan is nobody else's business.
    /// </summary>
    public partial class DashboardWindow
    {
        private const string UnsentFile = "unsent.dat";
        private bool unsentRead;        // the file was put back on the rows; before that an empty list must not replace it
        private string unsentSaved;     // what the file holds, so the same list isn't written again

        /// <summary>Called after every change on the page, and before the window goes away.</summary>
        private void KeepUnsent()
        {
            if (!unsentRead || locked) return;
            var list = rows.Where(r => r.PendingPrice != null || r.PendingQuantity != null).OrderBy(r => r.Offer.Id, StringComparer.Ordinal).Select(Unsent).ToList();
            var text = json.Serialize(list);
            if (text == unsentSaved) return;
            unsentSaved = text;
            var file = new PageCache();
            if (list.Count > 0) file.Parts["unsent"] = new PageCache.Part { At = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Value = list };
            file.Save(config, UnsentFile);
        }

        private Dictionary<string, object> Unsent(OfferRow row)
        {
            var running = outbox.Any(job => job.Row == row && job.Running);
            var going = outbox.Any(job => job.Row == row) || waiting.Keys.Any(key => key.StartsWith(row.Offer.Id, StringComparison.Ordinal));
            string ask = null;
            if (running) ask = "SellerDesk stopped while this was going out, so it may be on Eldorado already. Check it, then send it again or discard.";
            else if (row.NeedsConfirm) ask = "You had not said yes to this price. Check it, then send it.";
            else if (row.ParkedAt == null && !going) ask = row.Unsaved ?? "";   // "" is an edit held on a closed offer
            var parked = row.ParkedAt != null;
            return new Dictionary<string, object>
            {
                ["offer"] = row.Offer.Id,
                ["price"] = row.PendingPrice,
                ["stock"] = row.PendingQuantity,
                ["ask"] = ask,
                ["lowest"] = parked ? row.ParkedLowest : row.LowestValue,
                ["fromPrice"] = parked ? row.ParkedPrice : row.LivePrice,
                ["fromStock"] = parked ? row.ParkedStock : row.Offer.Quantity,
            };
        }

        /// <summary>Called once, when the first read of your offers is on the rows.</summary>
        private void RestoreUnsent()
        {
            if (unsentRead) return;
            unsentRead = true;
            var file = PageCache.Load(config, UnsentFile);
            if (file == null || !file.Parts.TryGetValue("unsent", out var part) || !(part.Value is IEnumerable list)) return;
            var count = 0;
            foreach (var entry in list.OfType<Dictionary<string, object>>())
            {
                try
                {
                    var row = rows.FirstOrDefault(r => r.Offer.Id == entry["offer"] as string);
                    // An offer that is gone, or one you already typed in since the start, keeps what it has.
                    if (row == null || row.PendingPrice != null || row.PendingQuantity != null) continue;
                    var price = Number(entry["price"]);
                    var stock = Number(entry["stock"]);
                    if (price != null && Math.Abs(price.Value - row.LivePrice) < 0.00001) price = null;   // it got there after all
                    if (stock != null && (int)stock.Value == row.Offer.Quantity && row.State != "Closed") stock = null;
                    if (price == null && stock == null) continue;
                    if (price != null)
                    {
                        row.PendingPrice = price;
                        row.PriceDraft = OfferRow.FormatPrice(price.Value);
                    }
                    if (stock != null)
                    {
                        row.PendingQuantity = (int)stock.Value;
                        row.QuantityDraft = row.PendingQuantity.Value.ToString(System.Globalization.CultureInfo.InvariantCulture);
                    }
                    var ask = entry["ask"] as string;
                    if (ask == null) row.Unpack(part.At, Number(entry["lowest"]), Number(entry["fromPrice"]), (int?)Number(entry["fromStock"]));
                    else if (ask.Length > 0) row.Unsaved = ask;
                    count++;
                }
                catch (Exception error)   // one odd entry must not cost the others
                {
                    Config.Log("unsent: " + error.Message);
                }
            }
            if (count > 0) Config.Log($"unsent: {count} from before the restart back on the rows");
            Later();
        }

        private static double? Number(object value) =>
            value == null ? (double?)null : Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture);
    }
}
