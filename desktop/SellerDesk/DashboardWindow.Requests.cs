using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// The Requests tab: the boosting and custom requests buyers send, as your server reads and prices them.
    /// The server sends offers (by itself when you switch that on), so this window only shows and asks.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int RequestsOpenSeconds = 5;     // while the tab is on screen
        private const int RequestsAwaySeconds = 30;    // otherwise, for the tab's count

        private Dictionary<string, object> requestsData;
        private string requestsNote = "";
        private bool requestsBusy;
        private volatile bool requestsShown;
        private readonly AutoResetEvent requestsWake = new AutoResetEvent(false);
        private bool requestsStarted;
        private int requestsWrites;       // moves when a change starts and when it ends: a read that saw it move is out of date
        private string requestsMode;      // the auto offers mode clicked and not yet confirmed by the server
        private bool requestsModeSaving;

        private Dictionary<string, object> requestsTrial;
        private string requestsTrialNote = "";
        private bool requestsTrying;

        private Dictionary<string, object> RequestsToWeb() => new Dictionary<string, object>
        {
            ["ready"] = requestsData != null,
            ["note"] = requestsNote,
            ["busy"] = requestsBusy,
            ["modeWant"] = requestsMode,
            ["data"] = requestsData,
            ["trial"] = requestsTrial,
            ["trialNote"] = requestsTrialNote,
            ["trying"] = requestsTrying,
        };

        /// <summary>Try: the server judges recent requests with the settings on screen. Nothing is saved or sent.</summary>
        private async void RequestTry(Dictionary<string, object> settings, Dictionary<string, object> sample)
        {
            if (hub == null || requestsTrying) return;
            requestsTrying = true;
            requestsTrialNote = "";
            Later();
            try
            {
                requestsTrial = await Task.Run(() => hub.TryRequests(settings, sample));
            }
            catch (MarketError error)
            {
                requestsTrialNote = error.Message;
            }
            requestsTrying = false;
            Later();
        }

        /// <summary>Its own loop: requests go stale in minutes, far sooner than the market pass comes round.</summary>
        private void StartRequests()
        {
            if (hub == null || requestsStarted) return;
            requestsStarted = true;
            Task.Run(() =>
            {
                while (!closing)
                {
                    try
                    {
                        var writes = Volatile.Read(ref requestsWrites);
                        var fresh = hub.Requests();
                        Post(() =>
                        {
                            // Read before a change landed: showing it would flip the page back to the old settings.
                            if (requestsData != null && writes != requestsWrites) return;
                            requestsData = fresh;
                            if (!requestsBusy && requestsNote.StartsWith("Can't", StringComparison.Ordinal)) requestsNote = "";
                            Later();
                        });
                    }
                    catch (MarketError error)
                    {
                        Post(() =>
                        {
                            if (!requestsBusy) requestsNote = error.Message;
                            Later();
                        });
                    }
                    catch (Exception error)   // the loop must outlive a surprise, or the tab freezes until restart
                    {
                        Config.Log("requests: " + error);
                    }
                    requestsWake.WaitOne(TimeSpan.FromSeconds(requestsShown ? RequestsOpenSeconds : RequestsAwaySeconds));
                }
            });
        }

        private bool HandleRequests(string type, Func<string, string> text, Dictionary<string, object> message)
        {
            switch (type)
            {
                case "tab":
                    requestsShown = text("value") == "requests";
                    if (requestsShown) requestsWake.Set();
                    return false;   // the page keeps its own tab; this only sets the pace
                case "reqSettings":
                    var settings = message.TryGetValue("settings", out var raw) ? raw as Dictionary<string, object> : null;
                    if (settings == null) return true;
                    if (settings.Count == 1 && settings.TryGetValue("mode", out var mode) && mode is string wanted)
                    {
                        RequestMode(wanted);
                        return true;
                    }
                    RequestChange(() => hub.SaveRequestSettings(settings), Said(settings));
                    return true;
                case "reqTry":
                    var trySettings = message.TryGetValue("settings", out var rawTry) ? rawTry as Dictionary<string, object> : null;
                    var sample = message.TryGetValue("sample", out var rawSample) ? rawSample as Dictionary<string, object> : null;
                    RequestTry(trySettings, sample);
                    return true;
                case "reqCopy":
                    // "Change many prices with AI": your prices and the AI's instructions, for pasting into a chat.
                    try
                    {
                        System.Windows.Clipboard.SetText(text("text"));
                        requestsNote = "Copied. Paste it into the AI chat.";
                    }
                    catch (System.Runtime.InteropServices.ExternalException)
                    {
                        requestsNote = "Another app is holding the clipboard. Click Copy again.";
                    }
                    Later();
                    return true;
                case "reqTryClear":
                    requestsTrial = null;
                    requestsTrialNote = "";
                    Later();
                    return true;
                case "reqOffer":
                    if (!double.TryParse(text("price").Trim().TrimStart('$'), NumberStyles.Float, CultureInfo.InvariantCulture, out var price) || price <= 0)
                        return RequestTold("Type your price, like 2.40.");
                    var id = text("id");
                    var delivery = text("delivery");
                    string words = message.ContainsKey("message") ? text("message") : null;
                    RequestChange(() => hub.SendRequestOffer(id, Math.Round(price, 2), delivery, words), $"Offer sent: ${price:0.00}");
                    return true;
                case "reqWithdraw":
                    var withdrawId = text("id");
                    RequestChange(() => hub.WithdrawRequestOffer(withdrawId), "Offer withdrawn");
                    return true;
                case "reqHide":
                    var hideId = text("id");
                    var hide = text("hidden") != "False" && text("hidden") != "false";
                    RequestChange(() => hub.HideRequest(hideId, hide), hide ? "Hidden" : "Shown again");
                    return true;
                case "reqSkip":
                    var skipId = text("id");
                    var skip = text("skipped") != "False" && text("skipped") != "false";
                    RequestChange(() => hub.SkipRequest(skipId, skip), skip ? "Skipped" : "Back in To answer");
                    return true;
                default:
                    return false;
            }
        }

        private static string Said(Dictionary<string, object> settings)
        {
            if (settings.TryGetValue("mode", out var mode))
                switch (mode as string)
                {
                    case "live": return "Live: offers go out by themselves";
                    case "simulate": return "Simulate: prices requests, sends nothing";
                    case "off": return "Auto offers off";
                }
            return "Saved";
        }

        private bool RequestTold(string note)
        {
            requestsNote = note;
            Later();
            return true;
        }

        /// <summary>
        /// Switches the auto sender. The last click wins, and the server's reply to the save is the proof:
        /// waiting for a whole new list as well left the switch on the old mode for as long as that read took.
        /// </summary>
        private async void RequestMode(string mode)
        {
            if (hub == null)
            {
                RequestTold("Requests need your shared server. Add it in Settings, Connections.");
                return;
            }
            requestsMode = mode;
            Later();
            if (requestsModeSaving) return;   // the save under way sees the new choice when it is done
            requestsModeSaving = true;
            while (requestsBusy) await Task.Delay(150);
            requestsBusy = true;
            Interlocked.Increment(ref requestsWrites);
            requestsNote = "";
            Later();
            string sent = null;
            try
            {
                while (requestsMode != sent)
                {
                    var next = sent = requestsMode;
                    try
                    {
                        var saved = await Task.Run(() => hub.SaveRequestSettings(new Dictionary<string, object> { ["mode"] = next }));
                        if (requestsData != null) requestsData = new Dictionary<string, object>(requestsData) { ["settings"] = saved };
                        requestsNote = "";
                    }
                    catch (MarketError error)
                    {
                        Config.Log("requests: " + error.Message);
                        requestsNote = "The server did not confirm " + char.ToUpperInvariant(next[0]) + next.Substring(1) + ". " + error.Message;
                    }
                }
            }
            catch (Exception error)
            {
                requestsNote = Odd("requests", error);
            }
            requestsMode = null;
            requestsModeSaving = false;
            requestsBusy = false;
            Interlocked.Increment(ref requestsWrites);
            requestsWake.Set();
            Later();
        }

        /// <summary>Every change is followed by a fresh read, so the page shows the server's word, never a guess.</summary>
        private async void RequestChange(Func<Dictionary<string, object>> call, string done)
        {
            if (hub == null)
            {
                RequestTold("Requests need your shared server. Add it in Settings, Connections.");
                return;
            }
            while (requestsBusy) await Task.Delay(150);   // a click made while another save runs used to be dropped without a word
            requestsBusy = true;
            requestsNote = "Sending";
            Interlocked.Increment(ref requestsWrites);
            Later();
            try
            {
                var fresh = await Task.Run(() =>
                {
                    call();
                    return hub.Requests();
                });
                requestsData = fresh;
                requestsNote = done;
            }
            catch (MarketError error)
            {
                Config.Log("requests: " + error.Message);
                requestsNote = error.Message;
            }
            catch (Exception error)
            {
                requestsNote = Odd("requests", error);
            }
            requestsBusy = false;
            Interlocked.Increment(ref requestsWrites);
            Later();
        }
    }
}
