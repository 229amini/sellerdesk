using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace SellerDesk
{
    /// <summary>
    /// Your offers against the market. A pass takes a minute or two at Market's pace, and only every
    /// fifth one reads the site order, because that walks the whole listing of each item. The page
    /// only draws: every offer and every edit lives here, and each change is sent to it as one state.
    /// </summary>
    public partial class DashboardWindow : Window
    {
        private const int PassSeconds = 30, SlowDownSeconds = 180, SiteEvery = 5, SendDelaySeconds = 6, UndoSeconds = 20;
        private const int RecentEvery = 10, SoldDays = 30, HistoryDays = 90, TopItems = 10, MaxBulkPercent = 50;
        private const double BigChange = 0.5;
        private const string Waiting = "Sending 6 seconds after your last change. Enter sends now, Esc cancels.";
        private const string TooFine = "Eldorado takes 2 decimals, or up to 5 on a price below 0.01.";
        private const string Domain = "app.local";
        private const string Origin = "https://" + Domain + "/";

        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        private readonly Dictionary<string, DispatcherTimer> waiting = new Dictionary<string, DispatcherTimer>();
        private readonly DispatcherTimer clock = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        private readonly DispatcherTimer redraw = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(80) };
        private readonly AutoResetEvent wake = new AutoResetEvent(false);
        private DateTime? checkAsked;    // Check now was clicked then, and no read that began after it has ended yet
        private DateTime? checkDone;
        private string checkFailed;      // why that read failed, or null
        private Config config;
        private Market market;
        private List<OfferRow> rows = new List<OfferRow>();
        private WebView2 web;
        private bool ready;
        private bool hasAlarms, ring;
        private string sort = "attention";
        private bool descending;
        private DateTime? pricesChecked, siteChecked;
        private string problem;
        private bool closeAsked;   // the window refused to close; says why until nothing waits any more
        private string orderText;
        private DateTime themeRead;
        private Dictionary<string, object> order;
        private volatile bool closing;
        private readonly Dictionary<string, SoldOrder> orders = new Dictionary<string, SoldOrder>();
        private readonly Dictionary<string, string> orderNotes = new Dictionary<string, string>();
        private readonly HashSet<string> dismissed = new HashSet<string>();
        private readonly List<Job> outbox = new List<Job>();   // writes to Eldorado, one at a time, oldest first
        private bool sending;
        private readonly DateTime autoSoon = DateTime.UtcNow.AddMinutes(3);   // by then a server that has Auto price has answered
        private volatile bool writing;   // the refresh loop holds off while the outbox has work
        private DateTime outboxHeld;     // UTC; the outbox waits until then after Eldorado asked for fewer requests
        private int slowDowns;           // in a row, so each wait is longer than the last
        private const int WriteGapMs = 2500, FirstSlowDownSeconds = 60, LongestSlowDownSeconds = 300;
        private List<Notice> notices = new List<Notice>();
        private List<Sale> sales;
        private bool recentRead;
        private int salesDays = SoldDays;
        private Logbook book;
        private Watched watched;
        // Locked: the window opens empty and reads nothing (not even this PC's saved history) until the password is
        // typed in Settings. Unlocked, it locks itself again after IdleLockMinutes without a touch.
        private bool locked;
        private const int IdleLockMinutes = 30;
        private DateTime lastActive = DateTime.UtcNow;
        private bool settingsOpen;

        /// <summary>Set before this window is closed to make room for a locked or unlocked one: the app keeps running.</summary>
        public bool Replaced { get; set; }

        public static DashboardWindow Locked(Config config) => new DashboardWindow(config, null, true);
        private string bulkNote = "";
        private bool bulkBusy;
        private Release update;          // a newer version on GitHub, once a check found one
        private bool updateHidden;       // Later: out of sight until the app starts again
        private int? updatePercent;      // downloading
        private bool updateStarting;     // the new exe is running and will close this window
        private string updateProblem = "";
        private const int PageRetrySeconds = 10, DoubleClickMs = 600;
        private const int FirstUpdateCheckSeconds = 20, UpdateCheckHours = 1, RecheckOnShowMinutes = 10;
        // Opening SellerDesk again only brings this window forward, so showing it is a cue to look again.
        private readonly AutoResetEvent lookForUpdate = new AutoResetEvent(false);
        private DateTime lastUpdateCheck = DateTime.MinValue;

        public DashboardWindow(Config config, Market market, bool locked = false)
        {
            InitializeComponent();
            this.config = config;
            this.market = market;
            this.locked = locked;
            hasAlarms = config.HasAlarms;
            ring = config.Ring;
            if (config.HasHub && !locked) hub = new Hub(config.HubUrl, config.HubToken);
            book = locked ? new Logbook() : Logbook.Load();
            watched = locked ? null : MarketWatch.Load();
            cached = locked ? null : PageCache.Load(config);
            Skin.Use(config.Theme);
            SourceInitialized += (_, __) => Restyle();
            clock.Tick += (_, __) =>
            {
                if (!locked) ReadOrder();
                FollowTheme();
                FollowDrafts();
                LockWhenIdle();
            };
            redraw.Tick += (_, __) =>
            {
                redraw.Stop();
                KeepUnsent();
                Push();
            };
            Closing += (_, e) =>
            {
                if (Replaced) return;
                if (waiting.Count == 0 && outbox.Count == 0)
                {
                    KeepUnsent();
                    KeepView();
                    return;
                }
                e.Cancel = true;   // a change is still on its timer, and closing now would lose it
                closeAsked = true;
                Later();
            };
            Closed += (_, __) =>
            {
                closing = true;
                ready = false;
                wake.Set();
                lookForUpdate.Set();
            };
            PreviewMouseDown += (_, __) => lastActive = DateTime.UtcNow;
            PreviewKeyDown += (_, __) => lastActive = DateTime.UtcNow;
            Activated += (_, __) =>
            {
                if (lastUpdateCheck != DateTime.MinValue && DateTime.UtcNow - lastUpdateCheck > TimeSpan.FromMinutes(RecheckOnShowMinutes))
                    lookForUpdate.Set();
            };
        }

        public async void Start()
        {
            clock.Start();
            if (!locked)
            {
                new Thread(Watch) { IsBackground = true, Name = "market" }.Start();
                StartRequests();
                StartRivals();
                StartAutoPrice();
                StartStock();
                StartTeam();
            }
            new Thread(WatchUpdates) { IsBackground = true, Name = "updates" }.Start();
            await OpenPage();
        }

        private async Task OpenPage()
        {
            try
            {
                for (var tries = 0; ; tries++)
                {
                    var surface = Skin.Current.Surface;
                    web = new WebView2 { DefaultBackgroundColor = System.Drawing.Color.FromArgb(surface.R, surface.G, surface.B) };
                    Host.Children.Add(web);
                    try
                    {
                        await web.EnsureCoreWebView2Async(await WebEnvironment());
                        break;
                    }
                    catch (COMException error) when (error.HResult == InvalidState && tries < BrowserTries && !closing)
                    {
                        // Right after an update the last version's browser is still closing, and it was started with other options.
                        if (tries == 0) Config.Log("dashboard: waiting for the last browser to close");
                        Host.Children.Remove(web);
                        web.Dispose();
                        environmentTask = null;
                        await Task.Delay(500);
                    }
                }
                web.ZoomFactor = config.Zoom > 0 ? config.Zoom : FitZoom();
                Lock(web.CoreWebView2);
                web.CoreWebView2.Navigate(Origin + "index.html");
            }
            catch (Exception error) when (error is WebView2RuntimeNotFoundException || error is DllNotFoundException)
            {
                Config.Log("dashboard: " + error.Message);
                if (web != null) Host.Children.Remove(web);
                Missing.Visibility = Visibility.Visible;
            }
        }

        private DateTime pageFailed = DateTime.MinValue;

        /// <summary>
        /// The browser behind the page can crash or be ended by Windows, which left a dead, blank window. Your offers
        /// and edits live in this process, so the page only has to open again.
        /// </summary>
        private async void RevivePage(CoreWebView2ProcessFailedKind kind)
        {
            Config.Log("page process failed: " + kind);
            if (closing || kind != CoreWebView2ProcessFailedKind.BrowserProcessExited && kind != CoreWebView2ProcessFailedKind.RenderProcessExited) return;
            ready = false;
            var again = DateTime.UtcNow - pageFailed < TimeSpan.FromSeconds(PageRetrySeconds);
            pageFailed = DateTime.UtcNow;
            if (again) await Task.Delay(TimeSpan.FromSeconds(PageRetrySeconds));   // failing at once again: don't spin
            if (closing) return;
            try
            {
                if (kind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                {
                    web.CoreWebView2.Reload();
                    return;
                }
                Host.Children.Remove(web);
                web.Dispose();
                await OpenPage();
            }
            catch (Exception error)
            {
                Config.Log("page reopen: " + error);
            }
        }

        private const int InvalidState = unchecked((int)0x8007139F);
        private const int BrowserTries = 40;
        private static Task<CoreWebView2Environment> environmentTask;
        private static bool loaderSet;

        /// <summary>
        /// One WebView2 environment per process: the loader folder can be set only before the first one, and the
        /// locked and unlocked dashboards follow each other in the same process.
        /// </summary>
        private static Task<CoreWebView2Environment> WebEnvironment()
        {
            if (environmentTask != null && !environmentTask.IsFaulted) return environmentTask;
            WebHost.Unpack();
            if (!loaderSet) CoreWebView2Environment.SetLoaderDllFolderPath(WebHost.LoaderFolder);
            loaderSet = true;
            // Windows' coloured text edges appear only on some parts of the page, so the same font looked sharp in one
            // place and frayed in the next. Without them every text has the same grey edges.
            return environmentTask = CoreWebView2Environment.CreateAsync(null, WebHost.DataFolder, new CoreWebView2EnvironmentOptions("--disable-lcd-text"));
        }

        /// <summary>
        /// The page was laid out on a 1080p screen. A 1440p screen at 100% Windows scaling shows it a third
        /// smaller, so the first size follows the screen's width in Windows' own units.
        /// </summary>
        private static double FitZoom()
        {
            var width = SystemParameters.PrimaryScreenWidth;
            return width >= 3200 ? 1.5 : width >= 2300 ? 1.25 : width >= 1800 ? 1.1 : 1.0;
        }

        /// <summary>Ctrl and +, - or 0 on the page. The size is kept per PC, because each has its own screen.</summary>
        private void Zoom(int step)
        {
            var next = step == 0 ? FitZoom() : Math.Max(0.7, Math.Min(2.0, Math.Round((web.ZoomFactor + step * 0.1) * 10) / 10));
            web.ZoomFactor = next;
            var saved = Config.Load();
            if (saved != null)
            {
                saved.Zoom = step == 0 ? 0 : next;
                saved.Save();
            }
            Later();
        }

        /// <summary>The page shows text from other sellers' listings, so it gets nothing it doesn't need.</summary>
        private void Lock(CoreWebView2 core)
        {
            var settings = core.Settings;
            settings.AreDevToolsEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsZoomControlEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Domain, WebHost.PageFolder, CoreWebView2HostResourceAccessKind.Deny);
            core.ProcessFailed += (_, e) =>
            {
                var kind = e.ProcessFailedKind;
                Dispatcher.BeginInvoke(new Action(() => RevivePage(kind)));   // the page can't be replaced from inside its own event
            };
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.NavigationStarting += (_, e) => { if (!e.Uri.StartsWith(Origin, StringComparison.Ordinal)) e.Cancel = true; };
            core.WebMessageReceived += (_, e) =>
            {
                if (!e.Source.StartsWith(Origin, StringComparison.Ordinal)) return;
                var message = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
                if (!IsDoubleClick(message, e.WebMessageAsJson, DateTime.UtcNow)) Handle(message);
            };
        }

        private string lastSave = "";
        private DateTime lastSaveAt = DateTime.MinValue;

        /// <summary>These saves wait their turn, so the second half of a double click would send the same thing again.</summary>
        private bool IsDoubleClick(Dictionary<string, object> message, string whole, DateTime now)
        {
            var type = message.TryGetValue("type", out var value) ? value as string ?? "" : "";
            if (!new[] { "req", "riv", "auto", "team" }.Any(start => type.StartsWith(start, StringComparison.Ordinal))) return false;
            var twice = whole == lastSave && now - lastSaveAt < TimeSpan.FromMilliseconds(DoubleClickMs);
            lastSave = whole;
            lastSaveAt = now;
            return twice;
        }

        // ---------- what the page is told ----------

        private void Later()
        {
            if (!redraw.IsEnabled) redraw.Start();
        }

        private string CloseNote()
        {
            if (closeAsked && waiting.Count > 0) return "A change is waiting to send. Press Enter to send it or Esc to cancel it, then close.";
            if (closeAsked && outbox.Count > 0)
                return (outbox.Count == 1 ? "1 change is" : $"{outbox.Count} changes are") + " still on their way to Eldorado. Close once they're sent, or press Esc on a row to drop its change.";
            closeAsked = false;
            return null;
        }

        private void Push()
        {
            if (!ready || web?.CoreWebView2 == null) return;
            web.CoreWebView2.PostWebMessageAsJson(json.Serialize(WithLastRun(WebState())));
        }

        /// <summary>The page as this run knows it. Sections not read yet are empty; WithLastRun fills those in.</summary>
        private Dictionary<string, object> WebState() => new Dictionary<string, object>
            {
                ["theme"] = Skin.Current.Name,
                ["alarms"] = hasAlarms,
                ["ring"] = ring,
                ["sort"] = sort,
                ["descending"] = descending,
                ["offline"] = rows.Any(r => r.State == "Offline"),
                ["problem"] = problem,
                ["closeNote"] = CloseNote(),
                ["unsaved"] = rows.Count(r => r.Unsaved != null && r.ParkedAt == null),
                ["parked"] = rows.Count(r => r.ParkedAt != null),
                ["checked"] = Stamp(pricesChecked),
                ["refresh"] = new Dictionary<string, object> { ["busy"] = checkAsked != null, ["done"] = Stamp(checkDone), ["failed"] = checkFailed },
                ["siteChecked"] = Stamp(siteChecked ?? pricesChecked),
                ["order"] = order,
                ["offers"] = rows.Select(r => r.ToWeb()).ToList(),
                ["orders"] = orders.Values.OrderByDescending(o => o.IsOpen).ThenByDescending(o => o.Placed).Select(OrderToWeb).ToList(),
                ["notices"] = notices.Where(n => !dismissed.Contains(n.Id)).Select(n => new Dictionary<string, object>
                {
                    ["id"] = n.Id, ["title"] = n.Title, ["text"] = n.Text, ["link"] = n.Link,
                }).ToList(),
                ["sales"] = SalesToWeb(),
                ["insights"] = recentRead ? Insights.Build(rows, orders.Values, book, watched, DateTime.UtcNow) : null,
                ["best"] = Sold(salesDays).Take(TopItems).Select(ItemToWeb).ToList(),
                ["back"] = Sold(HistoryDays).Where(i => i.Why.Length > 0).Take(TopItems).Select(ItemToWeb).ToList(),
                ["bulkNote"] = bulkNote,
                ["outbox"] = outbox.Count == 0 ? null : new Dictionary<string, object>
                {
                    ["count"] = outbox.Count,
                    ["until"] = outboxHeld > DateTime.UtcNow ? outboxHeld.ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture) : "",
                },
                ["bulkBusy"] = bulkBusy,
                ["pricing"] = Insights.Pricing(rows, watched, book, DateTime.UtcNow),
                ["yourSales"] = recentRead ? Insights.YourSales(orders.Values, book, DateTime.UtcNow) : null,
                ["customers"] = recentRead ? Customers.Build(orders.Values, DateTime.UtcNow) : null,
                ["hub"] = hub != null,
                ["finance"] = FinanceToWeb(),
                ["handover"] = HandoverToWeb(),
                ["requests"] = RequestsToWeb(),
                ["rivals"] = RivalsToWeb(),
                ["autoprice"] = AutoPriceToWeb(),
                ["sellers"] = SellersToWeb(),
                ["stock"] = StockToWeb(),
                ["team"] = TeamToWeb(),
                ["zoom"] = web == null ? 100 : Math.Round(web.ZoomFactor * 100),
                ["version"] = Updater.Current.ToString(),
                ["update"] = update == null || (updateHidden && updatePercent == null) ? null : new Dictionary<string, object>
                {
                    ["version"] = update.Version.ToString(),
                    ["notes"] = update.Notes,
                    ["percent"] = updatePercent,
                    ["starting"] = updateStarting,
                    ["problem"] = updateProblem,
                },
            };

        private Dictionary<string, object> OrderToWeb(SoldOrder o) => new Dictionary<string, object>
        {
            ["id"] = o.Id,
            ["title"] = o.Title,
            ["buyer"] = o.Buyer,
            ["quantity"] = o.Quantity,
            ["total"] = o.Total.ToString("0.00", CultureInfo.InvariantCulture) + " " + o.Currency,
            ["each"] = o.Quantity > 0 ? OfferRow.FormatPrice(OfferRow.Fit(o.Total / o.Quantity)) : "",
            ["amount"] = o.Total,
            ["currency"] = o.Currency,
            ["sale"] = o.IsSale,
            ["offer"] = o.OfferId,
            ["category"] = o.Category,
            ["request"] = o.RequestId.Length > 0,
            ["late"] = o.IsLate,
            ["state"] = o.State,
            ["open"] = o.IsOpen,
            ["placed"] = Stamp(o.Placed),
            ["deadline"] = o.Started == null || o.WindowSeconds == null ? (double?)null : Stamp(o.Started.Value.AddSeconds(o.WindowSeconds.Value)) / 1000,
            ["window"] = o.WindowSeconds,
            ["took"] = o.TookMinutes == null ? "" : OfferRow.Span(o.TookMinutes.Value),
            ["review"] = o.Review,
            ["dispute"] = o.Dispute,
            ["asked"] = o.Asked,
            ["note"] = orderNotes.TryGetValue(o.Id, out var note) ? note : "",
        };

        /// <summary>What sold, best earner first, and where each thing stands in your shop today.</summary>
        private List<SoldItem> Sold(int days)
        {
            var since = DateTime.UtcNow.AddDays(-days);
            return orders.Values.Where(o => o.IsSale && o.Placed >= since).GroupBy(o => o.Title).Select(group =>
            {
                var live = rows.Where(r => r.Title == group.Key || group.Any(o => o.OfferId == r.Offer.Id)).OrderByDescending(r => r.IsListed).FirstOrDefault();
                var units = group.Sum(o => o.Quantity);
                return new SoldItem
                {
                    Title = group.Key,
                    Orders = group.Count(),
                    Units = units,
                    Amount = group.Sum(o => o.Total),
                    Currency = group.First().Currency,
                    Last = group.Max(o => o.Placed),
                    OfferId = live?.Offer.Id ?? "",
                    Why = WhyBack(live, units),
                };
            }).OrderByDescending(i => i.Amount).ToList();
        }

        /// <summary>Empty when the offer is fine as it is. Currency stock counts another unit than its orders, so it can't run low here.</summary>
        private static string WhyBack(OfferRow row, int units)
        {
            if (row == null || row.State == "Closed") return "Not listed";
            if (row.State == "Paused") return "Paused";
            if (row.Offer.Quantity == 0) return "Out of stock";
            return !row.Offer.IsCurrency && row.Offer.Quantity <= units ? $"{row.Offer.Quantity} left" : "";
        }

        private Dictionary<string, object> ItemToWeb(SoldItem item) => new Dictionary<string, object>
        {
            ["title"] = item.Title,
            ["orders"] = item.Orders,
            ["units"] = item.Units,
            ["amount"] = item.Amount.ToString("0.00", CultureInfo.InvariantCulture),
            ["currency"] = item.Currency,
            ["last"] = Stamp(item.Last),
            ["offer"] = item.OfferId,
            ["why"] = item.Why,
        };

        /// <summary>Sales come from the orders, which see everything sold. Only money already cleared comes from the export.</summary>
        private Dictionary<string, object> SalesToWeb()
        {
            if (sales == null || !recentRead) return new Dictionary<string, object> { ["days"] = salesDays, ["ready"] = false };
            var since = DateTime.UtcNow.AddDays(-salesDays);
            var sold = orders.Values.Where(o => o.IsSale).ToList();
            var current = sold.Where(o => o.Placed >= since).ToList();
            var earlier = sold.Where(o => o.Placed < since && o.Placed >= since.AddDays(-salesDays)).ToList();
            var clearing = current.Where(o => o.State != "Completed").ToList();
            var today = DateTime.Now.Date;
            var daily = Enumerable.Range(0, salesDays).Select(i => today.AddDays(i + 1 - salesDays)).Select(day =>
            {
                var inDay = current.Where(o => o.Placed.ToLocalTime().Date == day).ToList();
                return new Dictionary<string, object>
                {
                    ["day"] = day.ToString("MMM d", CultureInfo.InvariantCulture),
                    ["amount"] = Math.Round(inDay.Sum(o => o.Total), 2),
                    ["count"] = inDay.Count,
                };
            }).ToList();
            return new Dictionary<string, object>
            {
                ["days"] = salesDays,
                ["ready"] = true,
                ["count"] = current.Count,
                ["amount"] = Math.Round(current.Sum(o => o.Total), 2),
                ["earlierCount"] = earlier.Count,
                ["earlierAmount"] = Math.Round(earlier.Sum(o => o.Total), 2),
                ["clearing"] = Math.Round(clearing.Sum(o => o.Total), 2),
                ["clearingCount"] = clearing.Count,
                ["cleared"] = Math.Round(sales.Sum(x => x.Amount), 2),
                ["fees"] = Math.Round(sales.Sum(x => x.Fees), 2),
                ["net"] = Math.Round(sales.Sum(x => x.Net), 2),
                ["daily"] = daily,
                ["kinds"] = current.GroupBy(o => o.Kind).OrderByDescending(g => g.Sum(o => o.Total)).Select(g => new Dictionary<string, object>
                {
                    ["name"] = g.Key,
                    ["count"] = g.Count(),
                    ["amount"] = Math.Round(g.Sum(o => o.Total), 2),
                }).ToList(),
            };
        }

        private static double? Stamp(DateTime? moment) =>
            moment == null ? (double?)null : (moment.Value - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;

        /// <summary>The alarm is another process, so it leaves its open order in a file for this window.</summary>
        private void ReadOrder()
        {
            var text = Config.ReadOrder();
            if (text == orderText) return;
            orderText = text;
            try
            {
                order = text == null ? null : json.Deserialize<Dictionary<string, object>>(text);
            }
            catch (Exception error) when (error is ArgumentException || error is InvalidOperationException)
            {
                order = null;   // caught half-written; the next read gets the whole file
            }
            Later();
        }

        // ---------- what the page asks ----------

        private void Handle(Dictionary<string, object> message)
        {
            string Text(string key) => message.TryGetValue(key, out var value) ? Convert.ToString(value, CultureInfo.InvariantCulture) ?? "" : "";
            var row = rows.FirstOrDefault(r => r.Offer.Id == Text("id"));
            var direction = message.TryGetValue("dir", out var dir) ? Convert.ToInt32(dir, CultureInfo.InvariantCulture) : 0;
            var type = Text("type");
            if (type != "ready" && type != "pageError") lastActive = DateTime.UtcNow;
            if (type == "active") return;
            // Locked, the page can change its own look and open Settings; nothing that reads or writes your data.
            if (locked && !new[] { "ready", "pageError", "zoom", "theme", "settings", "update", "updateLater", "sort", "sortFlip", "sortBy" }.Contains(type)) return;
            if (WaitsForRead(type)) return;
            if (HandleRivals(Text("type"), Text, message)) return;
            if (HandleAutoPrice(Text("type"), Text)) return;
            if (HandleSellers(Text("type"), Text)) return;
            if (HandleStock(Text("type"), Text, message)) return;
            if (HandleTeam(Text("type"), Text)) return;
            if (HandleRequests(Text("type"), Text, message)) return;
            if (HandleFinance(Text("type"), Text, message)) return;
            if (HandleHandover(Text("type"), Text)) return;

            switch (Text("type"))
            {
                case "ready":
                    ready = true;
                    Push();
                    return;
                case "refresh":
                    checkAsked = checkAsked ?? DateTime.UtcNow;
                    wake.Set();
                    Later();
                    return;
                case "retryAll": RetryAll(); return;
                case "pageError":
                    Config.Log("page: " + Text("text"));
                    if (cached == null) return;
                    cached = null;   // it may be the last run's copy, kept by an older version, that the page can't draw
                    Later();
                    return;
                case "zoom": Zoom(Convert.ToInt32(message["step"], CultureInfo.InvariantCulture)); return;
                case "sort":
                    sort = Text("value");
                    Resort(asked: true);
                    Later();
                    return;
                case "sortFlip":
                    descending = !descending;
                    Resort(asked: true);
                    Later();
                    return;
                case "sortBy":
                    // A column heading click, or the order saved from the last run: key and direction together.
                    // Keys the host can't order by (lowest, soldat, mine) keep the default order; the page sorts those.
                    sort = Text("value");
                    descending = message.TryGetValue("descending", out var sortDown) && sortDown is bool sortDownOn && sortDownOn;
                    Resort(asked: true);
                    Later();
                    return;
                case "theme": SetTheme(Text("value")); return;
                case "ring": SetRing(!ring); return;
                case "settings": OpenSettings(); return;
                case "ack": Acknowledge(Text("id")); return;
                case "openOrder": OpenLink(order != null && order.TryGetValue("link", out var link) ? link as string : ""); return;
                case "openUrl": OpenLink(Text("url")); return;
                case "dismissNotice":
                    dismissed.Add(Text("id"));
                    Later();
                    return;
                case "deliver": Deliver(Text("id")); return;
                case "extend": Extend(Text("id"), Text("time"), Text("reason")); return;
                case "salesDays": ReadSales(Convert.ToInt32(message["days"], CultureInfo.InvariantCulture)); return;
                case "bulkPrice": BulkPrice(Text("game"), Convert.ToDouble(message["percent"], CultureInfo.InvariantCulture)); return;
                case "bulkDelivery": BulkDelivery(Text("game"), Text("value")); return;
                case "update": Update(); return;
                case "updateLater":
                    updateHidden = true;
                    Later();
                    return;
            }
            if (row == null) return;
            switch (Text("type"))
            {
                case "stepPrice": Step(row, direction); break;
                case "typedPrice": PriceTyped(row, Text("text")); break;
                case "enterPrice": PriceEntered(row, Text("text")); break;
                case "match": MatchLowest(row); break;
                case "confirm": ConfirmPrice(row); break;
                case "cancelPrice": ResetPrice(row); break;
                case "undo": UndoLast(row); break;
                case "cancel": Cancel(row); break;
                case "stepStock": StepQuantity(row, direction); break;
                case "typedStock": QuantityTyped(row, Text("text")); break;
                case "enterStock": QuantityEntered(row, Text("text")); break;
                case "toggle": Toggle(row); break;
                case "reopen": Reopen(row); break;
                case "retry": Retry(row); break;
                case "bundle": SetBundle(row, Text("text")); break;
            }
            if (Text("low") == "1" && Text("type").EndsWith("Stock", StringComparison.Ordinal)) OpenSoon(row, Text("type") == "enterStock");
        }

        /// <summary>Settings runs as its own process, so a theme picked there reaches this window through the file.</summary>
        private void FollowTheme()
        {
            var stamp = Config.SavedAt;
            if (stamp == themeRead) return;
            var saved = Config.Load();
            if (saved == null) return;   // caught mid-write: the next tick reads it again
            themeRead = stamp;
            if (saved.HasAlarms != hasAlarms || saved.Ring != ring)
            {
                hasAlarms = saved.HasAlarms;
                ring = saved.Ring;
                Later();
            }
            if (saved.Theme == Skin.Current.Name) return;
            Skin.Use(saved.Theme);
            Restyle();
            Later();
        }

        /// <summary>The alarm reads this setting when it starts, so it restarts. That also clears an alarm on screen.</summary>
        private void SetRing(bool on)
        {
            var saved = Config.Load();
            if (saved == null) return;
            saved.Ring = on;
            saved.Save();
            ring = on;
            themeRead = Config.SavedAt;
            Task.Run(() =>
            {
                Installer.StopOthers(keepDashboard: true);
                Installer.StartAlarm();
            });
            Later();
        }

        private void SetTheme(string name)
        {
            var saved = Config.Load();
            if (saved == null) return;
            saved.Theme = name;
            saved.Save();
            Skin.Use(name);
            Restyle();
            Later();
        }

        /// <summary>
        /// Settings opens in this process, so the password typed there unlocks this window. A Settings opened from
        /// the tray or the Start menu is its own process: it can change settings but doesn't unlock this window.
        /// </summary>
        private void OpenSettings()
        {
            if (settingsOpen) return;
            settingsOpen = true;
            try
            {
                // Locked, Settings closes as soon as the password fits, and this window fills in where it stands.
                var settings = new SettingsWindow(Config.Load() ?? config) { Owner = this, CloseOnUnlock = locked };
                var saved = settings.ShowDialog() == true;
                lastActive = DateTime.UtcNow;
                if (!saved)
                {
                    var now = Config.Load();
                    if (locked && now != null && !now.IsLocked) Unlock(now);
                    return;
                }
                var before = settings.Before;
                var after = settings.Result;
                Task.Run(() =>
                {
                    Installer.StopOthers(keepDashboard: true);   // the alarm reads its settings when it starts
                    Installer.StartAlarm();
                });
                var same = before.SellerId == after.SellerId && before.SellerSecret == after.SellerSecret
                    && before.HubUrl == after.HubUrl && before.HubToken == after.HubToken;
                if (locked && !after.IsLocked) Unlock(after);
                else if (!same) Program.ShowDashboard(after, this);
            }
            finally
            {
                settingsOpen = false;
            }
        }

        /// <summary>The password fit: this same window starts reading, with no new window and no flash.</summary>
        private void Unlock(Config fresh)
        {
            if (!locked || !fresh.HasSellerKey) return;
            config = fresh;
            market = new Market(fresh.SellerId, fresh.SellerSecret);
            hub = fresh.HasHub ? new Hub(fresh.HubUrl, fresh.HubToken) : null;
            hasAlarms = fresh.HasAlarms;
            ring = fresh.Ring;
            book = Logbook.Load();
            watched = MarketWatch.Load();
            cached = PageCache.Load(fresh);
            locked = false;
            lastActive = DateTime.UtcNow;
            new Thread(Watch) { IsBackground = true, Name = "market" }.Start();
            StartRequests();
            StartRivals();
            StartAutoPrice();
            StartStock();
            StartTeam();
            Later();
        }

        /// <summary>After IdleLockMinutes without a click or key in this window, forget the password and empty the window.</summary>
        private void LockWhenIdle()
        {
            if (locked || Replaced || settingsOpen || !config.HasPassword || DateTime.UtcNow - lastActive < TimeSpan.FromMinutes(IdleLockMinutes)) return;
            if (waiting.Count > 0 || outbox.Count > 0 || updateStarting) return;   // a change still on its way: lock once it's sent
            KeepUnsent();
            KeepView();
            Vault.Close();
            Config.Log("locked after " + IdleLockMinutes + " idle minutes");
            Program.ShowDashboard(Config.Load() ?? config, this);
        }

        private void Acknowledge(string id)
        {
            if (id.Length == 0) return;
            Task.Run(() => config.PublishAck(id));
            order = null;
            Later();
        }

        /// <summary>Addresses arrive through ntfy and Eldorado, so only Eldorado's own pages open from here.</summary>
        internal static void OpenLink(string link)
        {
            if (string.IsNullOrEmpty(link)) return;
            if (link.StartsWith("/", StringComparison.Ordinal)) link = "https://www.eldorado.gg" + link;
            if (Uri.TryCreate(link, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps
                && (uri.Host.Equals("eldorado.gg", StringComparison.OrdinalIgnoreCase) || uri.Host.EndsWith(".eldorado.gg", StringComparison.OrdinalIgnoreCase)))
                Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }

        // ---------- orders and sales ----------

        private async void Deliver(string id) => await OrderWrite(id, () => market.Deliver(id), "Marked as delivered");

        private async void Extend(string id, string time, string reason) =>
            await OrderWrite(id, () => market.ExtendDelivery(id, time, reason), "Delivery time extended");

        private async Task OrderWrite(string id, Action call, string done)
        {
            orderNotes[id] = "Saving";
            Later();
            try
            {
                await Task.Run(call);
                orderNotes[id] = done;
                wake.Set();
            }
            catch (MarketError error)
            {
                Config.Log("order write: " + error.Message);
                orderNotes[id] = error.Message;
            }
            catch (Exception error)
            {
                orderNotes[id] = Odd("order write", error);
            }
            Later();
        }

        private async void ReadSales(int days)
        {
            salesDays = days;
            sales = null;
            Later();
            await Task.Run(() => FetchSales(days));
        }

        private void FetchSales(int days)
        {
            try
            {
                var now = DateTime.UtcNow;
                var read = market.Sales(now.AddDays(-days), now);
                Post(() =>
                {
                    if (days != salesDays) return;
                    sales = read;
                    salesRead = true;
                    Later();
                });
            }
            catch (MarketError error)
            {
                Config.Log("sales: " + error.Message);
                Post(() =>
                {
                    problem = error.Message;
                    Later();
                });
            }
        }

        /// <summary>Open orders come every pass. An order that left that list is gone until the recent walk finds it again.</summary>
        private void TakeOrders(List<SoldOrder> open, List<SoldOrder> recent, List<Notice> unread)
        {
            foreach (var stale in orders.Values.Where(o => o.IsOpen && open.All(x => x.Id != o.Id)).ToList()) orders.Remove(stale.Id);
            foreach (var o in (recent ?? new List<SoldOrder>()).Concat(open)) orders[o.Id] = o;
            notices = unread;
            openRead = true;
            if (recent != null)
            {
                recentRead = true;
                var since = DateTime.UtcNow.AddDays(-SoldDays);
                var counts = recent.Where(o => o.IsSale && o.Placed >= since).GroupBy(o => o.OfferId).ToDictionary(g => g.Key, g => new { Orders = g.Count(), Units = g.Sum(o => o.Quantity) });
                foreach (var row in rows)
                {
                    counts.TryGetValue(row.Offer.Id, out var count);
                    row.SoldUnits = count?.Units ?? 0;
                    row.Sold = count?.Orders ?? 0;
                }
                if (sort == "sold") Resort();
            }
            Later();
        }

        // ---------- bulk ----------

        /// <summary>
        /// Eldorado's bulk price call puts one price on every offer it matches, which would flatten a shop of
        /// different items. Sending each offer its own new price keeps them apart, at Market's pace.
        /// </summary>
        private void BulkPrice(string game, double percent)
        {
            if (bulkBusy || percent == 0 || Math.Abs(percent) > MaxBulkPercent) return;
            var targets = rows.Where(r => r.Offer.GameId == game && r.IsListed && r.PendingPrice == null).ToList();
            var queued = 0;
            var same = 0;
            foreach (var row in targets)
            {
                var price = OfferRow.Fit(row.LivePrice * (1 + percent / 100));
                if (price <= 0 || Math.Abs(price - row.LivePrice) < 0.0000001)
                {
                    same++;   // 5% off 0.04 rounds back to 0.04
                    continue;
                }
                row.PendingPrice = price;
                row.PriceDraft = OfferRow.FormatPrice(price);
                SendPrice(row, price, false);
                queued++;
            }
            bulkNote = $"{queued} prices queued, sent one at a time" + (same == 0 ? "" : $", {same} too low for this change to move");
            Later();
        }

        private async void BulkDelivery(string game, string promise)
        {
            if (bulkBusy) return;
            var categories = rows.Where(r => r.Offer.GameId == game && r.IsListed).Select(r => r.Offer.Category).Distinct().ToList();
            bulkBusy = true;
            bulkNote = "Saving";
            Later();
            try
            {
                var changed = 0;
                foreach (var category in categories) changed += await Task.Run(() => market.SetDelivery(game, category, promise));
                bulkNote = $"Delivery time changed on {changed} offers";
            }
            catch (MarketError error)
            {
                Config.Log("bulk delivery: " + error.Message);
                bulkNote = error.Message;
            }
            catch (Exception error)
            {
                bulkNote = Odd("bulk delivery", error);
            }
            bulkBusy = false;
            wake.Set();
            Later();
        }

        // ---------- refresh ----------

        private void Watch()
        {
            for (var pass = 0; !closing; pass++)
            {
                // Every read spends the same rate limit as your changes, so reading waits until they are sent.
                while (writing && !closing) wake.WaitOne(TimeSpan.FromSeconds(5));
                var wait = PassSeconds;
                var site = pass % SiteEvery == 0;
                var recentPass = pass % RecentEvery == 0;
                var readAt = DateTime.UtcNow;
                try
                {
                    var offers = market.Offers();
                    Post(() => Merge(offers, readAt));
                    MarketWatch.SaveShop(new Shop
                    {
                        Offers = offers.Select(o => o.Id).ToList(),
                        Listings = offers.Where(o => !o.IsCurrency).Select(o => o.GameId + "|" + o.Category).Distinct().ToList(),
                    });
                    var seen = MarketWatch.Load();
                    var open = market.OpenOrders();
                    var recent = recentPass ? market.RecentOrders(DateTime.UtcNow.AddDays(-HistoryDays * 2)) : null;
                    var unread = market.Notices();
                    // Request orders get the buyer's own words as their title (a missed one costs a few reads).
                    market.BackfillRequests(recent == null ? open : open.Concat(recent).ToList(), recentPass ? 20 : 1);
                    Post(() => TakeOrders(open, recent, unread));
                    if (recentPass || sales == null) FetchSales(salesDays);   // a period that failed to load is asked again
                    ReadLedger();
                    ReadHandover();
                    var shared = hub == null ? null : ReadHub();
                    if (hub == null)
                    {
                        foreach (var offer in offers.Where(o => o.State != "Closed"))
                        {
                            if (closing) return;
                            var standing = market.Look(offer, site);
                            Post(() => rows.FirstOrDefault(r => r.Offer.Id == offer.Id)?.Apply(standing));
                        }
                    }
                    Post(() =>
                    {
                        if (shared == null)
                        {
                            pricesChecked = DateTime.UtcNow;
                            if (site) siteChecked = pricesChecked;
                        }
                        else
                        {
                            pricesChecked = shared.Checked ?? pricesChecked;
                            siteChecked = shared.SiteChecked ?? siteChecked;
                        }
                        problem = shared?.Problem;
                        if (shared != null)
                        {
                            foreach (var row in rows)
                                if (shared.Standings.TryGetValue(row.Offer.Id, out var standing)) row.Apply(standing);
                            if (shared.Watched != null) watched = shared.Watched;
                        }
                        else if (seen != null) watched = seen;
                        book.NotePresence(offers.Any(o => o.State == "Offline"), DateTime.Now.Hour);
                        if (site)
                        {
                            book.Note(rows, DateTime.UtcNow);
                            book.Save();
                        }
                        SendParked(readAt);
                        Resort();
                        CheckEnded(readAt, problem);
                        Later();
                        KeepViewNowAndThen();
                    });
                }
                catch (MarketError error)
                {
                    Config.Log("market: " + error.Message);
                    if (error.Status == 429) wait = SlowDownSeconds;
                    Post(() =>
                    {
                        problem = error.Message;
                        CheckEnded(readAt, problem);
                        Later();
                    });
                }
                catch (Exception error)   // a reply shaped unlike before must not stop every later pass
                {
                    Config.Log("market: " + error);
                    Post(() =>
                    {
                        problem = "Something in Eldorado's answer was new to SellerDesk. It tries again shortly.";
                        CheckEnded(readAt, problem);
                        Later();
                    });
                }
                wake.WaitOne(TimeSpan.FromSeconds(wait));
            }
        }

        /// <summary>Answers Check now. A read that was already running when it was clicked doesn't count.</summary>
        private void CheckEnded(DateTime readAt, string failed)
        {
            if (checkAsked == null || readAt < checkAsked) return;
            checkAsked = null;
            checkDone = DateTime.UtcNow;
            checkFailed = failed;
        }

        private void Post(Action action) => Dispatcher.BeginInvoke(action);

        /// <summary>
        /// With a shared server this PC never reads the public listings, so several PCs don't share one rate
        /// limit. When the server can't be reached the market waits; the problem says why.
        /// </summary>
        private HubMarket ReadHub()
        {
            try
            {
                return hub.Market();
            }
            catch (MarketError error)
            {
                Config.Log("shared server: " + error.Message);
                return new HubMarket { Problem = "Shared server: " + error.Message };
            }
        }

        private sealed class SoldItem
        {
            public string Title, OfferId, Why, Currency;
            public int Orders, Units;
            public double Amount;
            public DateTime Last;
        }

        private void Merge(List<Offer> offers, DateTime readAt)
        {
            foreach (var offer in offers)
            {
                var row = rows.FirstOrDefault(r => r.Offer.Id == offer.Id);
                if (row == null)
                {
                    row = new OfferRow(offer);
                    row.PropertyChanged += (_, __) => Later();
                    rows.Add(row);
                }
                else
                {
                    row.Sync(offer, false, readAt);
                }
            }
            rows.RemoveAll(r => offers.All(o => o.Id != r.Offer.Id));
            offersRead = true;
            RestoreUnsent();
            Later();
        }

        /// <summary>
        /// A refresh holds the order still while an edit is on its way, so offers never jump under the pointer. An
        /// order you pick yourself always applies. An edit kept on a row (red, or on a closed offer) can wait for
        /// hours, so it doesn't freeze the order.
        /// </summary>
        private void Resort(bool asked = false)
        {
            if (!asked && (waiting.Count > 0 || outbox.Count > 0 || rows.Any(r => r.NeedsConfirm))) return;
            switch (sort)
            {
                case "site": rows = Ordered(r => r.SiteValue); break;
                case "price": rows = Ordered(r => r.PriceValue); break;
                case "cost": rows = Ordered(r => r.LivePrice); break;
                case "stock": rows = Ordered(r => r.Offer.Quantity); break;
                case "sold": rows = Ordered(r => r.SoldUnits); break;
                case "name":
                    rows = rows.OrderBy(r => r.Title, StringComparer.CurrentCultureIgnoreCase).ToList();
                    if (descending) rows.Reverse();
                    break;
                default: rows = rows.OrderBy(r => r.SiteMove >= 0).ThenByDescending(r => r.SiteValue ?? 0).ToList(); break;
            }
        }

        /// <summary>Offers with no value yet stay last either way, so a flip never puts them on top.</summary>
        private List<OfferRow> Ordered(Func<OfferRow, double?> value)
        {
            var known = rows.Where(r => value(r) != null);
            return (descending ? known.OrderByDescending(value) : known.OrderBy(value)).Concat(rows.Where(r => value(r) == null)).ToList();
        }

        // ---------- price ----------

        private void Step(OfferRow row, int direction)
        {
            if (!TryPrice(row.PriceDraft, out var price)) price = row.LivePrice;
            var tiny = price < 0.01 || (price <= 0.01 && direction < 0);
            var next = OfferRow.Fit(price + (tiny ? 0.001 : price < 1 ? 0.01 : 0.1) * direction);
            if (next <= 0) return;
            row.PriceDraft = OfferRow.FormatPrice(next);
            row.PendingPrice = next;
            row.Note = Waiting;
            Soon(row, "price", () => CommitPrice(row));
        }

        // ---------- updates ----------

        /// <summary>Looks for a newer release shortly after start, then every hour and whenever the window comes forward after 10 minutes. Offline just waits for the next look.</summary>
        private void WatchUpdates()
        {
            Thread.Sleep(TimeSpan.FromSeconds(FirstUpdateCheckSeconds));
            Updater.Tidy();
            while (!closing)
            {
                lastUpdateCheck = DateTime.UtcNow;
                try
                {
                    var found = Updater.Check();
                    if (found != null) Post(() =>
                    {
                        if (update == null || found.Version > update.Version) update = found;
                        Later();
                    });
                }
                catch (Exception error) when (error is System.Net.WebException || error is System.IO.IOException || error is ArgumentException || error is InvalidOperationException)
                {
                    Config.Log("update check: " + error.Message);
                }
                lookForUpdate.WaitOne(TimeSpan.FromHours(UpdateCheckHours));
            }
        }

        private async void Update()
        {
            if (update == null || updatePercent != null || updateStarting) return;
            if (waiting.Count > 0 || outbox.Count > 0)
            {
                updateProblem = "A change is waiting to send. Send or cancel it first, then update.";
                Later();
                return;
            }
            var release = update;
            updateProblem = "";
            updatePercent = 0;
            Later();
            try
            {
                var exe = await Task.Run(() => Updater.Download(release, percent => Post(() =>
                {
                    updatePercent = percent;
                    Later();
                })));
                updateStarting = true;
                Later();
                Updater.Launch(exe);   // the new exe stops this window, installs, and opens the dashboard again
            }
            catch (Exception error) when (error is System.Net.WebException || error is System.IO.IOException || error is System.IO.InvalidDataException
                || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception || error is UriFormatException
                || error is NotSupportedException || error is InvalidOperationException || error is ArgumentException)
            {
                Config.Log("update: " + error.Message);
                updateProblem = error is System.Net.WebException ? "GitHub couldn't be reached. Check the connection and try again." : error.Message;
                updateStarting = false;
            }
            finally
            {
                updatePercent = null;
                Later();
            }
        }

        /// <summary>Items per unit for one offer, when its title reads wrong. Blank or the title's own number clears it.</summary>
        private void SetBundle(OfferRow row, string text)
        {
            book.Bundles.Remove(row.Offer.Id);
            var guessed = Insights.SizeOf(row, book, out _);
            if (int.TryParse((text ?? "").Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var size)
                && size >= 1 && size <= Bundle.Biggest && size != guessed)
                book.Bundles[row.Offer.Id] = size;
            book.Save();
            Later();
        }

        private void PriceTyped(OfferRow row, string text)
        {
            row.PriceDraft = text;
            if (!TryPrice(text, out var price) || price <= 0)
            {
                Unfinished(row, "price");
                return;
            }
            if (!Fits(price))
            {
                StopWaiting(row, "price");
                row.PendingPrice = null;
                row.Note = TooFine;
                return;
            }
            row.PendingPrice = price;
            row.Note = Waiting;
            Soon(row, "price", () => CommitPrice(row));
        }

        /// <summary>
        /// The box is empty or half typed. The number it held a moment ago must not go out: clearing 120 passes
        /// through 12 and 1, and that 1 used to be sent a few seconds later.
        /// </summary>
        private void Unfinished(OfferRow row, string field)
        {
            StopWaiting(row, field);
            if (field == "price")
            {
                row.PendingPrice = null;
                row.NeedsConfirm = false;
            }
            else row.PendingQuantity = null;
            row.Note = "Nothing is sent until you type a number. Esc puts the old one back.";
        }

        private void MatchLowest(OfferRow row)
        {
            if (row.LowestValue == null) return;
            var lowest = OfferRow.Fit(row.LowestValue.Value);
            row.PriceDraft = OfferRow.FormatPrice(lowest);
            row.PendingPrice = lowest;
            CommitPrice(row);
        }

        private void PriceEntered(OfferRow row, string text)
        {
            row.PriceDraft = text;
            StopWaiting(row, "price");
            if (!TryPrice(text, out var price) || price <= 0)
            {
                row.PendingPrice = null;
                row.NeedsConfirm = false;
                row.Note = "Enter a price above zero, like 0.25.";
            }
            else if (!Fits(price))
            {
                row.PendingPrice = null;
                row.Note = TooFine;
            }
            else
            {
                row.PendingPrice = price;
                CommitPrice(row);
            }
        }

        private void CommitPrice(OfferRow row)
        {
            var price = row.PendingPrice;
            if (price == null || Held(row)) return;
            if (Math.Abs(price.Value - row.LivePrice) < 0.00001)
            {
                ResetPrice(row);
                return;
            }
            if (row.LivePrice > 0 && Math.Abs(price.Value - row.LivePrice) / row.LivePrice > BigChange)
            {
                row.Note = $"Big change: {OfferRow.FormatPrice(row.LivePrice)} to {OfferRow.FormatPrice(price.Value)}. Confirm to send it.";
                row.NeedsConfirm = true;
                return;
            }
            SendPrice(row, price.Value);
        }

        private void ConfirmPrice(OfferRow row)
        {
            row.NeedsConfirm = false;
            if (row.PendingPrice != null) SendPrice(row, row.PendingPrice.Value);
        }

        private void UndoLast(OfferRow row)
        {
            if (row.UndoPrice == null) return;
            var price = row.UndoPrice.Value;
            row.UndoPrice = null;
            row.PriceDraft = OfferRow.FormatPrice(price);
            row.PendingPrice = price;
            SendPrice(row, price, false);
        }

        private void Cancel(OfferRow row)
        {
            StopWaiting(row, "price");
            StopWaiting(row, "stock");
            StopWaiting(row, "reopen");
            row.AskOpen = false;
            outbox.RemoveAll(job => job.Row == row && !job.Running);
            NoteQueue();
            ResetPrice(row);
            ResetQuantity(row);
            problem = null;
            Later();
        }

        private static void ResetPrice(OfferRow row)
        {
            row.PendingPrice = null;
            row.NeedsConfirm = false;
            row.Note = "";
            row.PriceDraft = OfferRow.FormatPrice(row.LivePrice);
            if (row.PendingQuantity == null) row.Unsaved = null;
        }

        private void SendPrice(OfferRow row, double price, bool canUndo = true)
        {
            var before = row.LivePrice;
            Run(row, () => market.SetPrice(row.Offer, price), () =>
            {
                Saved(row, price);
                row.PendingPrice = null;
                row.Note = "Price saved. The next check confirms it.";
                if (canUndo) OfferUndo(row, before);
            }, "price");
        }

        /// <summary>Eldorado took the price. The next read of your offers has to show it, or the row turns red.</summary>
        private static void Saved(OfferRow row, double price)
        {
            row.Offer.Price = price;
            row.LivePrice = price;
            row.SentPrice = price;
            row.SentAt = DateTime.UtcNow;
        }

        /// <summary>Sends whatever a red row still holds: its price, its stock, or both.</summary>
        private void Retry(OfferRow row)
        {
            row.Unsaved = null;
            if (row.State == "Closed")
            {
                Reopen(row);
                return;
            }
            if (row.PendingPrice != null) SendPrice(row, row.PendingPrice.Value, false);
            if (row.PendingQuantity != null) SendQuantity(row);
        }

        /// <summary>
        /// Sends what waited, while Eldorado had you offline or SellerDesk was closed, after a read that shows you online.
        /// It goes only while the offer is as it was, and a price only while the lowest price is still the one you set it
        /// against; an offer on Auto price asks your server for today's price first. Anything else turns red and asks.
        /// </summary>
        private void SendParked(DateTime readAt)
        {
            if (rows.Any(r => r.State == "Offline") || !rows.Any(r => r.IsListed)) return;
            foreach (var row in rows.Where(r => r.ParkedAt != null && r.ParkedAt < readAt).ToList())
            {
                if (waiting.Keys.Any(key => key.StartsWith(row.Offer.Id, StringComparison.Ordinal))) continue;   // you are typing in it
                var closed = row.State == "Closed";
                if (row.PendingQuantity != null && row.ParkedStock != null && row.ParkedStock != row.Offer.Quantity && row.PendingQuantity != row.Offer.Quantity)
                {
                    row.Unsaved = $"The stock went from {row.ParkedStock} to {row.Offer.Quantity} while this waited. Check yours, then send it.";
                    continue;
                }
                if (closed && hub != null && autoData == null && DateTime.UtcNow < autoSoon) continue;   // Auto price isn't read yet
                if (closed && row.PendingQuantity > 0 && hub != null && AutoPriced(row.Offer.Id))
                {
                    row.Unsaved = null;
                    OpenAtMarket(row);
                    continue;
                }
                if (closed || row.PendingPrice != null)
                {
                    double? then = row.ParkedLowest, now = row.LowestValue;
                    if (row.PendingPrice != null && row.ParkedPrice != null && Math.Abs(row.ParkedPrice.Value - row.LivePrice) >= 0.00001)
                    {
                        row.Unsaved = $"Your price on Eldorado went from {OfferRow.FormatPrice(row.ParkedPrice.Value)} to {OfferRow.FormatPrice(row.LivePrice)} while this waited. Check it, then send it.";
                        continue;
                    }
                    if (then == null || now == null || Math.Abs(then.Value - now.Value) >= 0.00001)
                    {
                        row.Unsaved = then != null && now != null
                            ? $"The lowest price went from {OfferRow.FormatPrice(then.Value)} to {OfferRow.FormatPrice(now.Value)} while this waited. Check your price, then send it."
                            : "The market may have moved while this waited. Check the price, then send it.";
                        continue;
                    }
                }
                Retry(row);
            }
        }

        private void RetryAll()
        {
            foreach (var row in rows.Where(r => r.Unsaved != null).ToList()) Retry(row);
        }

        private static void OfferUndo(OfferRow row, double price)
        {
            row.UndoPrice = price;
            var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(UndoSeconds) };
            timer.Tick += (_, __) =>
            {
                timer.Stop();
                if (row.UndoPrice == price) row.UndoPrice = null;
            };
            timer.Start();
        }

        private static bool Fits(double price) => Math.Abs(OfferRow.Fit(price) - price) < 0.0000001;

        private static bool TryPrice(string text, out double price) =>
            double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out price);

        // ---------- stock ----------

        private void StepQuantity(OfferRow row, int direction)
        {
            if (!int.TryParse(row.QuantityDraft, out var quantity)) quantity = row.Offer.Quantity;
            var next = quantity + direction;
            if (next < 0) return;
            row.QuantityDraft = next.ToString(CultureInfo.InvariantCulture);
            row.PendingQuantity = next;
            row.Note = Waiting;
            Soon(row, "stock", () => SendQuantity(row));
        }

        private void QuantityTyped(OfferRow row, string text)
        {
            row.QuantityDraft = text;
            if (!int.TryParse(text, out var quantity) || quantity < 0)
            {
                Unfinished(row, "stock");
                return;
            }
            row.PendingQuantity = quantity;
            row.Note = Waiting;
            Soon(row, "stock", () => SendQuantity(row));
        }

        private void QuantityEntered(OfferRow row, string text)
        {
            row.QuantityDraft = text;
            StopWaiting(row, "stock");
            if (int.TryParse(text, out var quantity) && quantity >= 0)
            {
                row.PendingQuantity = quantity;
                SendQuantity(row);
            }
            else
            {
                row.PendingQuantity = null;
                row.Note = "Enter a whole number, like 20.";
            }
        }

        private void SendQuantity(OfferRow row)
        {
            var quantity = row.PendingQuantity;
            if (quantity == null || Held(row)) return;
            Run(row, () => market.SetQuantity(row.Offer, quantity.Value), () =>
            {
                row.Offer.Quantity = quantity.Value;
                row.PendingQuantity = null;
                row.Note = "Stock saved";
            }, "stock");
        }

        private static void ResetQuantity(OfferRow row)
        {
            row.PendingQuantity = null;
            row.Note = "";
            row.QuantityDraft = row.Offer.Quantity.ToString(CultureInfo.InvariantCulture);
            if (row.PendingPrice == null) row.Unsaved = null;
        }

        // ---------- pause ----------

        private void Toggle(OfferRow row)
        {
            var listed = row.IsListed;
            Run(row, () =>
            {
                if (listed) market.Pause(row.Offer);
                else market.Resume(row.Offer);
            }, () =>
            {
                row.State = listed ? "Paused" : "Active";
                row.Offer.State = row.State;
                row.Note = listed ? "Offer paused" : "Offer resumed";
            }, "toggle", keep: false);
        }

        // ---------- closed offers ----------

        /// <summary>A closed offer keeps your edits on the row until Reopen sends them together.</summary>
        private static bool Held(OfferRow row)
        {
            if (row.State != "Closed") return false;
            row.Note = "Kept on the row. Reopen offer sends the price and stock together.";
            return true;
        }

        /// <summary>
        /// Eldorado closes an offer when its stock runs out. The API has no reopen call, but new stock lists
        /// a sold-out offer again by itself (checked live 2026-11-09). Resume covers an offer closed for
        /// another reason, and refuses with "currently Active" when the stock already did the job.
        /// </summary>
        private void Reopen(OfferRow row)
        {
            if (!int.TryParse(row.QuantityDraft, out var quantity) || quantity <= 0)
            {
                row.Note = "Set the stock above 0 first.";
                return;
            }
            double? price = null;
            if (TryPrice(row.PriceDraft, out var typed) && Math.Abs(typed - row.LivePrice) >= 0.00001)
            {
                if (typed <= 0 || !Fits(typed))
                {
                    row.Note = typed <= 0 ? "Enter a price above zero, like 0.25." : TooFine;
                    return;
                }
                price = typed;
            }
            StopWaiting(row, "price");
            StopWaiting(row, "stock");
            StopWaiting(row, "reopen");
            row.AskOpen = false;
            string refused = null;
            Run(row, () =>
            {
                // Stock first: Eldorado refuses a price on an offer with 0 in stock (seen live 2026-11-10).
                market.SetQuantity(row.Offer, quantity);
                if (price != null) market.SetPrice(row.Offer, price.Value);
                try
                {
                    market.Resume(row.Offer);
                }
                catch (MarketError error) when (error.Message.IndexOf("currently Active", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    Config.Log("reopen: resume answered " + error.Message);
                    refused = error.Message;
                }
                catch (MarketError)
                {
                }
            }, () =>
            {
                if (price != null) Saved(row, price.Value);
                row.Offer.Quantity = quantity;
                row.PendingPrice = null;
                row.PendingQuantity = null;
                row.Note = refused == null
                    ? "Reopened. The next check confirms it's listed."
                    : $"Price and stock saved. Resume answered: {refused} The next check shows whether it's listed.";
            }, "reopen");
        }

        // ---------- sending ----------

        /// <summary>Holds your edits back until they stop, so they reach Eldorado as one change.</summary>
        private void Soon(OfferRow row, string field, Action send)
        {
            StopWaiting(row, field);
            if (Held(row)) return;
            Wait(row, field, send);
        }

        private void Wait(OfferRow row, string field, Action send)
        {
            var key = row.Offer.Id + field;
            var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(SendDelaySeconds) };
            timer.Tick += (_, __) =>
            {
                timer.Stop();
                waiting.Remove(key);
                send();
            };
            waiting[key] = timer;
            timer.Start();
        }

        private void StopWaiting(OfferRow row, string field)
        {
            var key = row.Offer.Id + field;
            if (!waiting.TryGetValue(key, out var timer)) return;
            timer.Stop();
            waiting.Remove(key);
        }

        private sealed class Job
        {
            public OfferRow Row;
            public string Kind;   // price, stock, toggle, reopen: a newer job of the same kind replaces a waiting one
            public Action Call;
            public Action Saved;
            public bool Keep;
            public bool Running;
        }

        /// <summary>
        /// Puts a change in the outbox. A refused edit stays on the row in red with your value, never quietly
        /// rolled back: a sale at the old price is the cost of missing it. Keep is off for actions with nothing
        /// typed to keep, like pause.
        /// </summary>
        private void Run(OfferRow row, Action call, Action saved, string kind, bool keep = true)
        {
            var waiting = outbox.FirstOrDefault(job => job.Row == row && job.Kind == kind && !job.Running);
            if (waiting != null)
            {
                waiting.Call = call;
                waiting.Saved = saved;
            }
            else
            {
                outbox.Add(new Job { Row = row, Kind = kind, Call = call, Saved = saved, Keep = keep });
            }
            row.Unsaved = null;
            NoteQueue();
            Pump();
        }

        /// <summary>
        /// Sends the outbox one change at a time with a gap between them. When Eldorado asks for fewer requests
        /// the change stays first in line and everything waits, longer each time it happens again, instead of
        /// each row failing on its own. The refresh runs once the outbox is empty, not after every change.
        /// </summary>
        private async void Pump()
        {
            if (sending) return;
            sending = writing = true;
            try
            {
                while (outbox.Count > 0 && !closing)
                {
                    var wait = outboxHeld - DateTime.UtcNow;
                    if (wait > TimeSpan.Zero)
                    {
                        NoteQueue();
                        await Task.Delay(wait < TimeSpan.FromSeconds(1) ? TimeSpan.FromSeconds(1) : wait);
                        continue;
                    }
                    var job = outbox[0];
                    job.Running = true;
                    job.Row.Note = "Saving";
                    Later();
                    try
                    {
                        await Task.Run(() => Market.OneTry(job.Call));
                        outbox.Remove(job);
                        slowDowns = 0;
                        job.Row.Unsaved = null;
                        job.Saved();
                    }
                    catch (MarketError error) when (error.Status == 429)
                    {
                        job.Running = false;
                        slowDowns++;
                        var backoff = Math.Min(LongestSlowDownSeconds, FirstSlowDownSeconds << Math.Min(slowDowns - 1, 3));
                        var told = market.HeldUntil;
                        outboxHeld = told > DateTime.UtcNow.AddSeconds(backoff) ? told : DateTime.UtcNow.AddSeconds(backoff);
                        Config.Log($"outbox: Eldorado asked for fewer requests, {outbox.Count} waiting until {outboxHeld.ToLocalTime():HH:mm:ss}");
                    }
                    catch (MarketError error)
                    {
                        outbox.Remove(job);
                        Config.Log("market write: " + error.Message);
                        var why = Plain(error.Message);
                        job.Row.Note = why;
                        if (job.Keep && error.Message.IndexOf("offline mode", StringComparison.OrdinalIgnoreCase) >= 0) job.Row.Park();
                        else if (job.Keep) job.Row.Unsaved = why;
                    }
                    catch (Exception error)   // a surprise must not leave this change stuck first in line, with every later one behind it
                    {
                        outbox.Remove(job);
                        job.Row.Note = Odd("market write", error);
                        if (job.Keep) job.Row.Unsaved = job.Row.Note;
                    }
                    NoteQueue();
                    if (outbox.Count > 0 && outboxHeld <= DateTime.UtcNow) await Task.Delay(WriteGapMs);
                }
            }
            finally
            {
                sending = writing = false;
                NoteQueue();
                wake.Set();   // one read of your offers confirms everything that was sent
            }
        }

        /// <summary>An error nobody expected, said plainly. The log keeps the whole of it.</summary>
        private static string Odd(string where, Exception error)
        {
            Config.Log(where + ": " + error);
            return "Something went wrong, so this may not be saved. Check it, then try again.";
        }

        /// <summary>Each waiting row says where it stands in line, or when the outbox sends again.</summary>
        private void NoteQueue()
        {
            var held = outboxHeld > DateTime.UtcNow;
            for (var i = 0; i < outbox.Count; i++)
            {
                var job = outbox[i];
                if (job.Running) continue;
                job.Row.Note = held
                    ? $"Waiting: Eldorado asked for fewer requests. Sends at {outboxHeld.ToLocalTime():HH:mm:ss}."
                    : i == 0 ? "Sending next" : $"Queued, {Ordinal(i + 1)} in line";
            }
            Later();
        }

        private static string Ordinal(int n) =>
            n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : n % 10 == 1 ? "st" : n % 10 == 2 ? "nd" : n % 10 == 3 ? "rd" : "th");

        /// <summary>Eldorado's stock limits, said as what to do about them.</summary>
        private static string Plain(string message)
        {
            var range = Regex.Match(message, @"quantity of: \d+\. It must fall in range between (\d+) and", RegexOptions.IgnoreCase);
            if (range.Success) return $"Eldorado needs at least {range.Groups[1].Value} in stock on this offer.";
            var floor = Regex.Match(message, @"Quantity of \d+ is too low\. Increase it to at least (\d+)", RegexOptions.IgnoreCase);
            if (floor.Success) return $"Eldorado needs at least {floor.Groups[1].Value} in stock before it takes a price. Set the stock first.";
            return message;
        }

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        /// <summary>The parts of the window the page can't reach.</summary>
        private void Restyle()
        {
            const int ImmersiveDarkMode = 20;
            Host.Background = new SolidColorBrush(Skin.Current.Surface);
            var on = Skin.Current == Skin.Light ? 0 : 1;
            DwmSetWindowAttribute(new WindowInteropHelper(this).Handle, ImmersiveDarkMode, ref on, sizeof(int));
        }
    }
}
