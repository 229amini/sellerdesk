using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// What the last run showed, on screen until each section's first fresh read lands. It only ever reaches the
    /// page: rows, orders and the ledger here stay empty until they are really read, so nothing can be sent or
    /// worked out from an old number. The page switches a section's buttons off meanwhile (HOLD in app.js).
    /// </summary>
    public partial class DashboardWindow
    {
        private const int CacheEverySeconds = 120;

        // What the market read adds to an offer. Filled in from the last run until this run has looked.
        private static readonly string[] MarketFields =
            { "site", "rank", "lowest", "lowestText", "cheaper", "cheaperCount", "gaps", "rivals", "insight" };

        // Sections that hold one block of server data under one key of their page entry.
        private static readonly Dictionary<string, string> Blocks = new Dictionary<string, string>
        {
            ["finance"] = "ledger", ["requests"] = "data", ["rivals"] = "data", ["autoprice"] = "data", ["stock"] = "data",
            ["team"] = "data",
        };

        // Messages that must not go out while the page still shows the last run's copy of these sections.
        private static readonly Dictionary<string, string[]> Needs = new Dictionary<string, string[]>
        {
            ["bulkPrice"] = new[] { "offers" }, ["bulkDelivery"] = new[] { "offers" },
            ["assign"] = new[] { "finance", "orders" }, ["offerEach"] = new[] { "finance", "orders" },
            ["saveFees"] = new[] { "finance", "orders" }, ["addPayment"] = new[] { "finance", "orders" },
            ["personImage"] = new[] { "finance", "orders" }, ["exportFinance"] = new[] { "finance", "orders" },
            ["addPerson"] = new[] { "finance" }, ["editPerson"] = new[] { "finance" }, ["orderEach"] = new[] { "finance" }, ["orderSkip"] = new[] { "finance" },
            ["deletePayment"] = new[] { "finance" }, ["setCost"] = new[] { "finance" }, ["buyerNote"] = new[] { "finance" },
            ["handoverDone"] = new[] { "handover" }, ["autoSet"] = new[] { "autoprice" }, ["stockLink"] = new[] { "stock" },
            ["stockDraft"] = new[] { "stock", "offers" }, ["stockCreate"] = new[] { "stock", "offers" },
            ["teamOffer"] = new[] { "team" }, ["teamPerson"] = new[] { "team", "finance" },
            ["reqSettings"] = new[] { "requests" }, ["reqTry"] = new[] { "requests" }, ["reqOffer"] = new[] { "requests" },
            ["reqWithdraw"] = new[] { "requests" }, ["reqHide"] = new[] { "requests" }, ["reqSkip"] = new[] { "requests" },
            ["rivAdd"] = new[] { "rivals" }, ["rivStar"] = new[] { "rivals" }, ["rivRemove"] = new[] { "rivals" },
            ["rivDraft"] = new[] { "rivals" }, ["rivCreate"] = new[] { "rivals" },
        };

        private PageCache cached;        // the last run's page, or null
        private bool offersRead, openRead, salesRead, handoverRead;
        private DateTime cacheSaved = DateTime.UtcNow;

        /// <summary>This run has read the section itself, so the last run's copy is over.</summary>
        private bool IsRead(string part)
        {
            switch (part)
            {
                case "offers": return offersRead;
                case "market": return pricesChecked != null;
                // With a shared server the advice comes from its market read; without one, from this PC's own file at once.
                case "pricing": return offersRead && (hub == null || pricesChecked != null);
                case "insights": return recentRead && IsRead("pricing");
                case "orders": return recentRead;
                case "sales": return salesRead && recentRead || salesDays != SoldDays;   // only the default period is kept
                case "finance": return ledger != null;
                case "handover": return handoverRead;
                case "requests": return requestsData != null;
                case "rivals": return rivalsData != null;
                case "autoprice": return autoData != null;
                case "stock": return stockData != null || stockOff;
                case "team": return teamData != null || teamOff;
                default: return true;
            }
        }

        private bool ShowsLastRun(string part) => cached != null && !IsRead(part) && cached.Parts.ContainsKey(part);

        private bool WaitsForRead(string type) => Needs.TryGetValue(type, out var parts) && parts.Any(ShowsLastRun);

        /// <summary>Puts the last run's copy in for every section this run hasn't read, and tells the page which and how old.</summary>
        private Dictionary<string, object> WithLastRun(Dictionary<string, object> page)
        {
            if (cached == null) return page;
            var stale = new Dictionary<string, object>();
            foreach (var entry in cached.Parts)
            {
                if (IsRead(entry.Key)) continue;
                stale[entry.Key] = entry.Value.At;
                var value = entry.Value.Value;
                if (Blocks.TryGetValue(entry.Key, out var key))
                {
                    var section = (Dictionary<string, object>)page[entry.Key];
                    section["ready"] = true;
                    section[key] = value;
                    continue;
                }
                if (entry.Key == "handover")
                {
                    page["handover"] = new Dictionary<string, object> { ["list"] = value, ["note"] = handoverNote, ["sending"] = new List<string>() };
                    continue;
                }
                var fields = (Dictionary<string, object>)value;
                if (entry.Key == "offers") page["offers"] = fields["offers"];
                else if (entry.Key == "orders") MergeOrders(page, fields);
                else foreach (var field in fields) page[field.Key] = field.Value;   // market, pricing, insights, sales
            }
            if (offersRead && stale.ContainsKey("market")) FillMarket(page);
            page["stale"] = stale.Count == 0 ? null : stale;
            return page;
        }

        /// <summary>Your offers are fresh, their places aren't yet: each keeps its last known place, and its place in the list.</summary>
        private void FillMarket(Dictionary<string, object> page)
        {
            if (!cached.Parts.TryGetValue("offers", out var part)) return;
            var before = (Dictionary<string, object>)part.Value;
            var known = new Dictionary<string, Dictionary<string, object>>();
            var order = new Dictionary<string, int>();
            foreach (var offer in ((IEnumerable)before["offers"]).Cast<Dictionary<string, object>>())
            {
                order[(string)offer["id"]] = order.Count;
                known[(string)offer["id"]] = offer;
            }
            var looked = new HashSet<string>(rows.Where(r => r.Looked).Select(r => r.Offer.Id));
            var offers = (List<Dictionary<string, object>>)page["offers"];
            foreach (var offer in offers)
            {
                var id = (string)offer["id"];
                if (!known.TryGetValue(id, out var old)) continue;
                if (!recentRead)
                {
                    offer["sold"] = old["sold"];
                    if (old.TryGetValue("soldUnits", out var units)) offer["soldUnits"] = units;
                }
                // A paused or closed offer has another story to tell than the one it had while listed.
                if (looked.Contains(id) || !Equals(old["stateText"], offer["stateText"])) continue;
                foreach (var field in MarketFields) offer[field] = old.TryGetValue(field, out var value) ? value : null;
                offer["old"] = true;
            }
            if (before["sort"] as string == sort && Equals(before["descending"], descending))
                page["offers"] = offers.OrderBy(o => order.TryGetValue((string)o["id"], out var at) ? at : int.MaxValue).ToList();
        }

        /// <summary>The open orders may already be fresh while the older ones aren't.</summary>
        private void MergeOrders(Dictionary<string, object> page, Dictionary<string, object> fields)
        {
            var live = (List<Dictionary<string, object>>)page["orders"];
            var ids = new HashSet<string>(live.Select(o => (string)o["id"]));
            var older = ((IEnumerable)fields["orders"]).Cast<Dictionary<string, object>>()
                .Where(o => !ids.Contains((string)o["id"]) && !(openRead && Equals(o["open"], true)))
                .Select(o => new Dictionary<string, object>(o) { ["old"] = true });
            page["orders"] = live.Concat(older).ToList();
            page["yourSales"] = fields["yourSales"];
            page["customers"] = fields["customers"];
        }

        /// <summary>Called on the window's thread after each pass; writes at most every CacheEverySeconds.</summary>
        private void KeepViewNowAndThen()
        {
            if (DateTime.UtcNow - cacheSaved < TimeSpan.FromSeconds(CacheEverySeconds)) return;
            var view = View();
            if (view == null) return;
            cacheSaved = DateTime.UtcNow;
            var now = Config.Load();
            if (now != null && SameShop(now)) Task.Run(() => view.Save(now));
        }

        /// <summary>For the moment before the window closes or locks, while the password's key is still here.</summary>
        private void KeepView()
        {
            var now = Config.Load();
            if (now != null && SameShop(now)) View()?.Save(now);
        }

        private bool SameShop(Config now) => now.SellerId == config.SellerId && now.HubUrl == config.HubUrl;

        /// <summary>Every section as it stands: fresh where this run read it, else the last run's copy with its own age. Null when nothing is fresh.</summary>
        private PageCache View()
        {
            if (locked) return null;
            var page = WebState();
            var view = new PageCache();
            var at = Stamp(DateTime.UtcNow).Value;
            var fresh = false;
            void Put(string part, Func<object> value)
            {
                if (IsRead(part))
                {
                    var now = value();
                    if (now == null) return;   // the server has no such section
                    view.Parts[part] = new PageCache.Part { At = at, Value = now };
                    fresh = true;
                }
                else if (cached != null && cached.Parts.TryGetValue(part, out var old))
                {
                    view.Parts[part] = old;
                }
            }
            Dictionary<string, object> Pick(params string[] keys) => keys.ToDictionary(k => k, k => page[k]);

            // Offers read but not yet looked up would be kept with blank places, over the last run's good ones.
            if (offersRead && !IsRead("market") && cached != null) WithOldMarket(page);
            Put("offers", () => new Dictionary<string, object>
            {
                ["offers"] = ((List<Dictionary<string, object>>)page["offers"]).Select(Settled).ToList(),
                ["sort"] = sort,
                ["descending"] = descending,
            });
            Put("market", () => Pick("checked", "siteChecked"));
            Put("pricing", () => Pick("pricing"));
            Put("insights", () => Pick("insights"));
            Put("orders", () =>
            {
                var kept = Pick("orders", "yourSales", "customers");
                foreach (var order in (List<Dictionary<string, object>>)kept["orders"]) order["note"] = "";
                return kept;
            });
            if (salesDays == SoldDays && sales != null && recentRead) Put("sales", () => Pick("sales", "best", "back"));
            else if (cached != null && cached.Parts.TryGetValue("sales", out var oldSales)) view.Parts["sales"] = oldSales;
            Put("finance", () => ledger);
            Put("handover", () => handover);
            Put("requests", () => requestsData);
            Put("rivals", () => rivalsData);
            Put("autoprice", () => autoData);
            Put("stock", () => stockData);
            Put("team", () => teamData);
            return fresh ? view : null;
        }

        private void WithOldMarket(Dictionary<string, object> page)
        {
            FillMarket(page);
            foreach (var offer in (List<Dictionary<string, object>>)page["offers"]) offer.Remove("old");
        }

        /// <summary>An offer as Eldorado has it: an edit still on its way belongs to this run only.</summary>
        private Dictionary<string, object> Settled(Dictionary<string, object> offer)
        {
            var row = rows.First(r => r.Offer.Id == (string)offer["id"]);
            return new Dictionary<string, object>(offer)
            {
                ["priceDraft"] = OfferRow.FormatPrice(row.LivePrice),
                ["stockDraft"] = row.Offer.Quantity.ToString(CultureInfo.InvariantCulture),
                ["pendingPrice"] = false, ["pendingStock"] = false, ["unsaved"] = null, ["parked"] = false, ["checking"] = false,
                ["note"] = "", ["needsConfirm"] = false, ["showUndo"] = false, ["move"] = 0, ["askOpen"] = false,
            };
        }
    }
}
