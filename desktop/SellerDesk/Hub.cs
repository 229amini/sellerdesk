using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>What the shared server last read from the public listings.</summary>
    public sealed class HubMarket
    {
        public Watched Watched;
        public Dictionary<string, Standing> Standings = new Dictionary<string, Standing>();
        public DateTime? Checked, SiteChecked;
        public string Problem;
    }

    /// <summary>
    /// Your own SellerDesk server. It reads the market once for every PC, so several dashboards don't
    /// share one rate limit, and it keeps the Finance ledger, so every PC sees the same people and balances.
    /// </summary>
    public sealed class Hub
    {
        private readonly string url;
        private readonly string token;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        // The pieces of the last answer per path, by hash. They are shared with what the callers hold: never change one.
        private readonly Dictionary<string, Dictionary<string, object>> kept = new Dictionary<string, Dictionary<string, object>>();
        private const int LongestHave = 6000;   // proxies refuse a header line over 8 KB

        public Hub(string url, string token)
        {
            this.url = url.TrimEnd('/');
            this.token = token;
        }

        public HubMarket Market()
        {
            var reply = Call("GET", "/api/market", null);
            var market = new HubMarket
            {
                Checked = Moment(reply, "checked"),
                SiteChecked = Moment(reply, "siteChecked"),
                Problem = reply.TryGetValue("problem", out var problem) ? problem as string : null,
            };
            if (reply.TryGetValue("watched", out var watched) && watched != null) market.Watched = json.ConvertToType<Watched>(watched);
            if (reply.TryGetValue("standings", out var standings) && standings is IDictionary all)
                foreach (DictionaryEntry entry in all)
                    market.Standings[(string)entry.Key] = json.ConvertToType<Standing>(entry.Value);
            return market;
        }

        public Dictionary<string, object> Ledger() => Call("GET", "/api/ledger", null);

        public Dictionary<string, object> AddPerson(string name, string note) =>
            Call("POST", "/api/ledger/people", new Dictionary<string, object> { ["name"] = name, ["note"] = note });

        /// <summary>seen is the person's "changed" value this PC showed; the server answers 409 if it moved on.</summary>
        public Dictionary<string, object> EditPerson(string id, Dictionary<string, object> change, long seen) =>
            Call("PUT", "/api/ledger/people/" + Uri.EscapeDataString(id), change, seen);

        public Dictionary<string, object> SaveOrder(string orderId, Dictionary<string, object> order, long seen) =>
            Call("PUT", "/api/ledger/orders/" + Uri.EscapeDataString(orderId), order, seen);

        public Dictionary<string, object> AddPayment(Dictionary<string, object> payment) =>
            Call("POST", "/api/ledger/payments", payment);

        public Dictionary<string, object> DeletePayment(string id) =>
            Call("DELETE", "/api/ledger/payments/" + Uri.EscapeDataString(id), null);

        /// <summary>What one sold unit of the offer costs you; null forgets it.</summary>
        public Dictionary<string, object> SetCost(string offerId, double? cost, string title) =>
            Call("PUT", "/api/ledger/costs/" + Uri.EscapeDataString(offerId), new Dictionary<string, object> { ["cost"] = cost, ["title"] = title });

        /// <summary>The fee list (name and rates); the first save switches the ledger to fee rules.</summary>
        public Dictionary<string, object> SaveFees(Dictionary<string, object> body) =>
            Call("PUT", "/api/ledger/fees", body);

        /// <summary>A price per unit for one order, ahead of its offer's; null forgets it.</summary>
        public Dictionary<string, object> SetOrderEach(string orderId, double? each) =>
            Call("PUT", "/api/ledger/each/" + Uri.EscapeDataString(orderId), new Dictionary<string, object> { ["each"] = each });

        /// <summary>Whether one person is counted at what the buyer paid on this order, not at a price you set.</summary>
        public Dictionary<string, object> SetOrderSkip(string orderId, string person, bool skip) =>
            Call("PUT", "/api/ledger/skip/" + Uri.EscapeDataString(orderId), new Dictionary<string, object> { ["person"] = person, ["skip"] = skip });

        /// <summary>A price per unit for one offer's orders from now on; known stamps the offer on older orders.</summary>
        public Dictionary<string, object> SetOfferEach(string offerId, double? each, Dictionary<string, object> known) =>
            Call("PUT", "/api/ledger/offer-each/" + Uri.EscapeDataString(offerId),
                new Dictionary<string, object> { ["each"] = each, ["known"] = known });

        /// <summary>Which alerts the server sends: all of them on or off, and the kinds switched off.</summary>
        public Dictionary<string, object> AlertSwitches() => Call("GET", "/api/alerts", null);

        public Dictionary<string, object> SetAlertSwitches(bool paused, IEnumerable<string> off) =>
            Call("PUT", "/api/alerts", new Dictionary<string, object> { ["paused"] = paused, ["off"] = off.ToArray() });

        /// <summary>The thank-you messages the server writes in the order chat: on or off, and the texts.</summary>
        public Dictionary<string, object> Thanks() => Call("GET", "/api/thanks", null);

        public Dictionary<string, object> SaveThanks(Dictionary<string, object> settings) =>
            Call("PUT", "/api/thanks", settings);

        /// <summary>Orders marked Delivered that wait for Done: {minutes, orders: [{id, title, buyer, delivered, due, ringing}]}.</summary>
        public Dictionary<string, object> Handover() => Call("GET", "/api/handover", null);

        public Dictionary<string, object> HandoverDone(string orderId) =>
            Call("POST", "/api/handover/" + Uri.EscapeDataString(orderId) + "/done", new Dictionary<string, object>());

        public Dictionary<string, object> SetBuyerNote(string buyer, string note) =>
            Call("PUT", "/api/ledger/buyers/" + Uri.EscapeDataString(buyer), new Dictionary<string, object> { ["note"] = note });

        /// <summary>The request desk: requests your server read and priced, its settings and today's counts.</summary>
        /// <summary>tz: minutes east of UTC here, so Stats' "today" starts at this PC's midnight.</summary>
        public Dictionary<string, object> Requests() =>
            Call("GET", "/api/requests?tz=" + ((int)TimeZoneInfo.Local.GetUtcOffset(DateTime.Now).TotalMinutes).ToString(CultureInfo.InvariantCulture), null);

        public Dictionary<string, object> SaveRequestSettings(Dictionary<string, object> settings) =>
            Call("PUT", "/api/requests/settings", settings);

        /// <summary>What these settings would do on recent requests (and on one typed in). Sends and saves nothing.</summary>
        public Dictionary<string, object> TryRequests(Dictionary<string, object> settings, Dictionary<string, object> sample)
        {
            var body = new Dictionary<string, object> { ["settings"] = settings ?? new Dictionary<string, object>() };
            if (sample != null) body["sample"] = sample;
            return Call("POST", "/api/requests/try", body);
        }

        /// <summary>Sends your offer, or changes the one already out. message null uses your saved message.</summary>
        public Dictionary<string, object> SendRequestOffer(string id, double price, string delivery, string message)
        {
            var body = new Dictionary<string, object> { ["price"] = price };
            if (!string.IsNullOrEmpty(delivery)) body["delivery"] = delivery;
            if (message != null) body["message"] = message;
            return Call("POST", "/api/requests/" + Uri.EscapeDataString(id) + "/offer", body);
        }

        public Dictionary<string, object> WithdrawRequestOffer(string id) =>
            Call("DELETE", "/api/requests/" + Uri.EscapeDataString(id) + "/offer", null);

        public Dictionary<string, object> HideRequest(string id, bool hidden) =>
            Call("PUT", "/api/requests/" + Uri.EscapeDataString(id) + "/hidden", new Dictionary<string, object> { ["hidden"] = hidden });

        public Dictionary<string, object> SkipRequest(string id, bool skipped) =>
            Call("PUT", "/api/requests/" + Uri.EscapeDataString(id) + "/skipped", new Dictionary<string, object> { ["skipped"] = skipped });

        public Dictionary<string, object> Rivals() => Call("GET", "/api/rivals", null);

        /// <summary>Auto price rules, the last result per offer and the change log.</summary>
        public Dictionary<string, object> AutoPrice() => Call("GET", "/api/autoprice", null);

        /// <summary>What Auto price would set right now: {target, reference, limit, note}. Changes nothing.</summary>
        public Dictionary<string, object> AutoPriceQuote(string offerId) =>
            Call("GET", "/api/autoprice/" + Uri.EscapeDataString(offerId) + "/quote", null);

        public Dictionary<string, object> SetAutoPrice(string offerId, Dictionary<string, object> change) =>
            Call("PUT", "/api/autoprice/" + Uri.EscapeDataString(offerId), change);

        /// <summary>Who delivers each offer, and each member's Finance person: {given: {offer: [member ids]}, members: [{id, name, person}], problem}.</summary>
        public Dictionary<string, object> Team() => Call("GET", "/api/team", null);

        /// <summary>Offers this member delivers from now on, and offers they no longer do.</summary>
        public Dictionary<string, object> SetTeamItems(string memberId, string[] add, string[] remove) =>
            Call("PUT", "/api/team/members/" + Uri.EscapeDataString(memberId) + "/items", new Dictionary<string, object> { ["add"] = add, ["remove"] = remove });

        /// <summary>person null: the member's orders stay under To assign.</summary>
        public Dictionary<string, object> SetTeamPerson(string memberId, string person) =>
            Call("PUT", "/api/team/members/" + Uri.EscapeDataString(memberId), new Dictionary<string, object> { ["person"] = person });

        /// <summary>Game-account inventories next to your offers, and which account gives each open order.</summary>
        public Dictionary<string, object> Stock() => Call("GET", "/api/stock", null);

        /// <summary>What each game account gained and lost between two times (Unix seconds).</summary>
        public Dictionary<string, object> StockReport(long from, long to) =>
            Call("GET", "/api/stock/report?from=" + from + "&to=" + to, null);

        /// <summary>Ties an offer to inventory items by name; an empty list goes back to matching by the offer's item.</summary>
        public Dictionary<string, object> SetStockLink(string offerId, IList<string> items) =>
            Call("PUT", "/api/stock/links/" + Uri.EscapeDataString(offerId), new Dictionary<string, object> { ["items"] = items });

        public Dictionary<string, object> AddRival(string name) =>
            Call("POST", "/api/rivals/sellers", new Dictionary<string, object> { ["name"] = name });

        public Dictionary<string, object> StarRival(string id, bool starred) =>
            Call("PUT", "/api/rivals/sellers/" + Uri.EscapeDataString(id) + "/starred", new Dictionary<string, object> { ["starred"] = starred });

        public Dictionary<string, object> RemoveRival(string id) =>
            Call("DELETE", "/api/rivals/sellers/" + Uri.EscapeDataString(id), null);

        private Dictionary<string, object> Call(string method, string path, object body, long? seen = null)
        {
            if (method != "GET") return Send(method, path, body, seen, null);
            Dictionary<string, object> held;
            lock (kept) kept.TryGetValue(path, out held);
            var have = held == null ? "-" : string.Join(",", held.Keys);
            if (have.Length > LongestHave) have = "-";
            var reply = Send(method, path, null, null, have);
            if (!reply.ContainsKey("parts") || !reply.ContainsKey("new")) return reply;   // a server from before 2.1.2
            var now = new Dictionary<string, object>();
            var whole = Whole(reply, held, now);
            if (whole == null)
            {
                lock (kept) kept.Remove(path);
                return Send(method, path, null, null, null);
            }
            lock (kept) kept[path] = now;
            return whole;
        }

        /// <summary>Puts an answer back together from its new pieces and the ones held; null when one is missing.</summary>
        internal static Dictionary<string, object> Whole(Dictionary<string, object> reply, Dictionary<string, object> held, Dictionary<string, object> now)
        {
            if (!(reply["parts"] is Dictionary<string, object> parts) || !(reply["new"] is Dictionary<string, object> fresh)) return null;
            bool Take(object hash, out object piece)
            {
                piece = null;
                if (!(hash is string h)) return false;
                if (!fresh.TryGetValue(h, out piece) && (held == null || !held.TryGetValue(h, out piece))) return false;
                now[h] = piece;
                return true;
            }
            var whole = new Dictionary<string, object>();
            foreach (var part in parts)
            {
                if (!(part.Value is Dictionary<string, object> cut))
                {
                    if (!Take(part.Value, out var piece)) return null;
                    whole[part.Key] = piece;
                }
                else if (cut.TryGetValue("list", out var chunks) && chunks is ArrayList lists)
                {
                    var all = new ArrayList();
                    foreach (var hash in lists)
                    {
                        if (!Take(hash, out var piece) || !(piece is ArrayList rows)) return null;
                        all.AddRange(rows);
                    }
                    whole[part.Key] = all;
                }
                else if (cut.TryGetValue("dict", out chunks) && chunks is ArrayList dicts)
                {
                    var all = new Dictionary<string, object>();
                    foreach (var hash in dicts)
                    {
                        if (!Take(hash, out var piece) || !(piece is Dictionary<string, object> rows)) return null;
                        foreach (var row in rows) all[row.Key] = row.Value;
                    }
                    whole[part.Key] = all;
                }
                else return null;
            }
            return whole;
        }

        private Dictionary<string, object> Send(string method, string path, object body, long? seen, string have)
        {
            HttpWebRequest request;
            try
            {
                request = (HttpWebRequest)WebRequest.Create(url + path);
            }
            catch (Exception error) when (error is UriFormatException || error is NotSupportedException)
            {
                throw new MarketError("The shared server address isn't a web address. Check it in Settings, Connections.");
            }
            request.Method = method;
            request.Timeout = 20000;
            request.ReadWriteTimeout = 30000;   // the default is 5 minutes of a stalled reply
            request.UserAgent = "SellerDesk";
            request.Accept = "application/json";
            request.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            // Two per host is the default: two slow answers then hold up every small one until it times out.
            request.ServicePoint.ConnectionLimit = 6;
            if (have != null) request.Headers["X-Have"] = have;
            if (token.Length > 0) request.Headers[HttpRequestHeader.Authorization] = "Bearer " + token;
            if (seen != null) request.Headers[HttpRequestHeader.IfMatch] = "\"" + seen.Value.ToString(CultureInfo.InvariantCulture) + "\"";
            var bytes = method == "GET" ? new byte[0] : Encoding.UTF8.GetBytes(body == null ? "" : json.Serialize(body));
            if (method != "GET")
            {
                request.Headers["X-Manager"] = "1";   // the server refuses writes without it, which keeps other sites out
                request.ContentType = "application/json";
                request.ContentLength = bytes.Length;
            }
            try
            {
                if (bytes.Length > 0)
                    using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    var text = reader.ReadToEnd();
                    if (text.Length == 0) return new Dictionary<string, object>();
                    // A proxy or captive portal can answer 200 with a web page: a MarketError, never a crash.
                    try
                    {
                        return json.Deserialize<Dictionary<string, object>>(text) ?? new Dictionary<string, object>();
                    }
                    catch (Exception error) when (error is ArgumentException || error is InvalidOperationException)
                    {
                        throw new MarketError("The shared server's answer wasn't readable. Check the address in Settings, Connections.");
                    }
                }
            }
            catch (IOException error)
            {
                throw new MarketError("The shared server's answer broke off. " + error.Message);
            }
            catch (ObjectDisposedException error)   // the connection was closed under the read
            {
                throw new MarketError("The shared server's answer broke off. " + error.Message);
            }
            catch (WebException error) when (error.Response is HttpWebResponse response)
            {
                var status = (int)response.StatusCode;
                string said;
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) said = reader.ReadToEnd();
                var message = Regex.Match(said, "\"error\"\\s*:\\s*\"([^\"]+)\"");
                if (status == 401) throw new MarketError("The shared server refused the token. Check it in Settings, Connections.", status);
                if (status == 404 && !message.Success) throw new MarketError("The shared server doesn't know this. Update it to the same version as this app.", status);
                throw new MarketError(message.Success ? message.Groups[1].Value : $"The shared server answered {status}.", status);
            }
            catch (WebException error)
            {
                throw new MarketError("Can't reach the shared server. " + error.Message);
            }
        }

        private static DateTime? Moment(Dictionary<string, object> reply, string key) =>
            reply.TryGetValue(key, out var value) && value is string text &&
            DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var when)
                ? when : (DateTime?)null;
    }
}
