using System;
using System.Collections.Generic;
using System.Globalization;
using System.Threading;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// Auto price, in the offer panel: your server keeps chosen offers one cent under the cheapest seller with
    /// real stock. The server does the work; this window reads its rules and results and sends your changes.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int AutoPriceSeconds = 60;

        private Dictionary<string, object> autoData;
        private string autoNote = "";
        private string autoNoteFor = "";
        private bool autoBusy;
        private bool autoStarted;
        private readonly AutoResetEvent autoWake = new AutoResetEvent(false);

        private Dictionary<string, object> AutoPriceToWeb() => new Dictionary<string, object>
        {
            ["ready"] = autoData != null,
            ["data"] = autoData,
            ["note"] = autoNote,
            ["noteFor"] = autoNoteFor,
            ["busy"] = autoBusy,
        };

        private void StartAutoPrice()
        {
            if (hub == null || autoStarted) return;
            autoStarted = true;
            Task.Run(() =>
            {
                while (!closing)
                {
                    try
                    {
                        var fresh = hub.AutoPrice();
                        Post(() =>
                        {
                            autoData = fresh;
                            Later();
                        });
                    }
                    catch (MarketError error)
                    {
                        Config.Log("autoprice: " + error.Message);
                    }
                    catch (Exception error)   // the loop must outlive a surprise
                    {
                        Config.Log("autoprice: " + error);
                    }
                    autoWake.WaitOne(TimeSpan.FromSeconds(AutoPriceSeconds));
                }
            });
        }

        private bool HandleAutoPrice(string type, Func<string, string> text)
        {
            if (type != "autoSet") return false;
            var id = text("offer");
            var change = new Dictionary<string, object> { ["title"] = text("title") };
            var field = text("field");
            var value = text("value").Trim().Replace(',', '.');
            string done;
            switch (field)
            {
                case "on":
                    change["on"] = value == "1";
                    done = value == "1" ? "Auto price is on. The first check runs within a minute." : "Auto price is off. The price stays where it is.";
                    break;
                case "floor":
                    if (value.Length > 0 && (!double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var floor) || floor <= 0))
                        return AutoTold(id, "The lowest price must be a number above 0.");
                    change["floor"] = value.Length == 0 ? null : value;
                    done = value.Length == 0 ? "Lowest price removed." : "Lowest price saved.";
                    break;
                case "big":
                    if (value.Length > 0 && (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var big) || big < 1))
                        return AutoTold(id, "Real stock must be a whole number, 1 or more.");
                    change["big"] = value.Length == 0 ? null : value;
                    done = value.Length == 0 ? "Real stock is back to the default." : "Real stock saved.";
                    break;
                case "name":
                    change["name"] = value;
                    done = "Item name saved.";
                    break;
                default:
                    return true;
            }
            AutoChange(id, change, done);
            return true;
        }

        private bool AutoTold(string id, string note)
        {
            autoNote = note;
            autoNoteFor = id;
            Later();
            return true;
        }

        private async void AutoChange(string id, Dictionary<string, object> change, string done)
        {
            if (hub == null)
            {
                AutoTold(id, "Auto price needs your shared server. Add it in Settings, Eldorado key.");
                return;
            }
            while (autoBusy) await Task.Delay(150);   // a click made while another save runs used to be dropped without a word
            autoBusy = true;
            AutoTold(id, "Saving");
            try
            {
                autoData = await Task.Run(() => hub.SetAutoPrice(id, change));
                autoNote = done;
            }
            catch (MarketError error)
            {
                Config.Log("autoprice: " + error.Message);
                autoNote = error.Message;
            }
            catch (Exception error)
            {
                autoNote = Odd("autoprice", error);
            }
            autoBusy = false;
            Later();
            if (change.ContainsKey("on")) ThreadPool.QueueUserWorkItem(_ => { Thread.Sleep(15000); autoWake.Set(); });
        }
    }
}
