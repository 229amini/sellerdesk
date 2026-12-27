using System;
using System.Collections.Generic;
using System.Globalization;
using System.Threading.Tasks;
using System.Windows.Threading;

namespace SellerDesk
{
    /// <summary>
    /// Stock, Running low: raising the stock of a closed offer there puts it back on sale. With Auto price on, your
    /// server works out today's price first and both go out together, so the offer never comes back at the price it
    /// sold out at. Without it, or when no price can be worked out, nothing is sent until you press Open.
    /// </summary>
    public partial class DashboardWindow
    {
        private readonly Dictionary<string, int> openTurn = new Dictionary<string, int>();   // the newest price lookup per offer

        private bool AutoPriced(string offer) =>
            autoData != null && autoData.TryGetValue("rules", out var all) && all is Dictionary<string, object> rules
            && rules.TryGetValue(offer, out var one) && one is Dictionary<string, object> rule
            && rule.TryGetValue("on", out var on) && on is bool yes && yes;

        /// <summary>Called after a stock edit on Running low. Live and paused offers go the usual way.</summary>
        private void OpenSoon(OfferRow row, bool now)
        {
            StopWaiting(row, "reopen");
            row.AskOpen = false;
            if (row.State != "Closed") return;
            if (!(row.PendingQuantity > 0))
            {
                row.Note = "";
                return;
            }
            if (hub == null || !AutoPriced(row.Offer.Id))
            {
                row.AskOpen = true;
                row.Note = "Auto price is off here. Check the price, then open it.";
                return;
            }
            if (now)
            {
                OpenAtMarket(row);
                return;
            }
            row.Note = "Opens at today's price in a few seconds. Set 0 to stop.";
            Wait(row, "reopen", () => OpenAtMarket(row));
        }

        private async void OpenAtMarket(OfferRow row)
        {
            var id = row.Offer.Id;
            var asked = row.PendingQuantity;
            openTurn.TryGetValue(id, out var turn);
            openTurn[id] = ++turn;
            row.Note = "Looking up today's price";
            Later();
            double? price = null;
            var why = "";
            try
            {
                var quote = await Task.Run(() => hub.AutoPriceQuote(id));
                if (quote.TryGetValue("target", out var target) && target != null) price = Convert.ToDouble(target, CultureInfo.InvariantCulture);
                else why = quote.TryGetValue("note", out var note) ? note as string ?? "" : "";
            }
            catch (MarketError error)
            {
                Config.Log("running low: " + error.Message);
                why = error.Message;
            }
            catch (Exception error)   // an odd reply must not take the window down
            {
                Config.Log("running low: " + error);
                why = "Today's price couldn't be read.";
            }
            // You changed or took back the number while the price was on its way: that edit decides.
            if (row.State != "Closed" || row.PendingQuantity != asked || waiting.ContainsKey(id + "reopen") || openTurn[id] != turn) return;
            if (price == null || price <= 0)
            {
                row.AskOpen = true;
                row.Note = (why + " Check the price, then open it.").Trim();
                Later();
                return;
            }
            row.PriceDraft = OfferRow.FormatPrice(price.Value);
            row.PendingPrice = price;
            Reopen(row);
            Later();
        }
    }
}
