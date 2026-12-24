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
            if (type != "stockLink") return false;
            var id = text("offer");
            var items = message.TryGetValue("items", out var raw) && raw is IEnumerable list && !(raw is string)
                ? list.Cast<object>().Select(x => Convert.ToString(x)?.Trim() ?? "").Where(x => x.Length > 0).Distinct().Take(20).ToList()
                : new List<string>();
            StockLink(id, items);
            return true;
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
            stockBusy = false;
            Later();
        }
    }
}
