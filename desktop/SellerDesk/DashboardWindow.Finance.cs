using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace SellerDesk
{
    /// <summary>
    /// The Finance tab: who each sold unit belongs to, what they earned from it after Eldorado's fee, and what
    /// you already paid them. The ledger lives on your shared server, so every PC sees the same balances.
    /// </summary>
    public partial class DashboardWindow
    {
        private Hub hub;
        private Dictionary<string, object> ledger;
        private string financeNote = "";
        private bool financeBusy;

        private Dictionary<string, object> FinanceToWeb() => new Dictionary<string, object>
        {
            ["ready"] = ledger != null,
            ["note"] = financeNote,
            ["busy"] = financeBusy,
            ["ledger"] = ledger,
        };

        /// <summary>Runs on the market thread every pass, so a change made on another PC shows up here too.</summary>
        private void ReadLedger()
        {
            if (hub == null) return;
            try
            {
                var fresh = hub.Ledger();
                Post(() =>
                {
                    ledger = fresh;
                    if (!financeBusy && financeNote.StartsWith("Can't", StringComparison.Ordinal)) financeNote = "";
                    Later();
                });
            }
            catch (MarketError error)
            {
                Post(() =>
                {
                    financeNote = error.Message;
                    Later();
                });
            }
        }

        private bool HandleFinance(string type, Func<string, string> text, Dictionary<string, object> message)
        {
            switch (type)
            {
                case "addPerson":
                    var name = text("name").Trim();
                    if (name.Length == 0) return Told("Give the person a name.");
                    Change(() => hub.AddPerson(name, text("note").Trim()), $"{name} added");
                    return true;
                case "editPerson":
                    var change = new Dictionary<string, object>();
                    if (message.ContainsKey("name")) change["name"] = text("name").Trim();
                    if (message.ContainsKey("note")) change["note"] = text("note").Trim();
                    if (message.ContainsKey("archived")) change["archived"] = text("archived") == "True" || text("archived") == "true";
                    var person = text("person");
                    var seenPerson = Seen(text("changed"), Items(ledger ?? new Dictionary<string, object>(), "people").FirstOrDefault(p => Str(p, "id") == person));
                    Change(() => hub.EditPerson(person, change, seenPerson), "Saved");
                    return true;
                case "assign":
                    Assign(text("order"), message.TryGetValue("shares", out var shares) ? shares as IEnumerable : null, text("changed"));
                    return true;
                case "addPayment":
                    if (!double.TryParse(text("amount"), NumberStyles.Float, CultureInfo.InvariantCulture, out var amount) || amount == 0)
                        return Told("Enter the amount you paid, like 25 or 12.50.");
                    var day = text("date").Length > 0 ? text("date") : DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                    var paid = new Dictionary<string, object>
                    {
                        ["person"] = text("person"), ["amount"] = Math.Round(amount, 2), ["date"] = day, ["note"] = text("note").Trim(),
                    };
                    // A settlement also names the order days it pays for (the server keeps them for the next one).
                    var settles = text("from").Length > 0 && text("until").Length > 0;
                    if (settles)
                    {
                        paid["from"] = text("from");
                        paid["until"] = text("until");
                    }
                    Change(() => hub.AddPayment(paid), settles ? "Settled" : "Payment recorded");
                    return true;
                case "deletePayment":
                    Change(() => hub.DeletePayment(text("payment")), "Payment removed");
                    return true;
                case "setCost":
                    var costText = text("cost").Trim().TrimStart('$');
                    double? cost = null;
                    if (costText.Length > 0)
                    {
                        if (!double.TryParse(costText, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) || parsed < 0)
                            return Told("Enter what one unit costs you, like 0.05 or 2.");
                        cost = parsed;
                    }
                    Change(() => hub.SetCost(text("offer"), cost, text("title")), cost == null ? "Cost removed" : "Cost saved");
                    return true;
                case "buyerNote":
                    var buyer = text("buyer").Trim();
                    if (buyer.Length == 0) return true;
                    Change(() => hub.SetBuyerNote(buyer, text("note").Trim()), "Note saved");
                    return true;
                case "exportFinance":
                    Export(text("person"), text("from"), text("until"));
                    return true;
                default:
                    return false;
            }
        }

        private bool Told(string note)
        {
            financeNote = note;
            Later();
            return true;
        }

        /// <summary>The "changed" value the page showed, else the one this PC holds for the record (0 = not stored yet).</summary>
        private static long Seen(string fromPage, Dictionary<string, object> held) =>
            long.TryParse(fromPage, NumberStyles.Integer, CultureInfo.InvariantCulture, out var shown) ? shown
            : held != null && long.TryParse(Str(held, "changed"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var known) ? known : 0;

        private void Assign(string orderId, IEnumerable shares, string seenText)
        {
            if (!orders.TryGetValue(orderId, out var order))
            {
                Told("That order isn't in the last few months of orders this PC read.");
                return;
            }
            var list = new List<Dictionary<string, object>>();
            foreach (var raw in shares ?? new object[0])
            {
                if (!(raw is IDictionary share)) continue;
                // A part of a unit is fine (half of a one-unit custom order); six places, like the ledger keeps.
                var units = Math.Round(Convert.ToDouble(share["units"], CultureInfo.InvariantCulture), 6);
                if (units > 0 && !double.IsInfinity(units)) list.Add(new Dictionary<string, object> { ["person"] = Convert.ToString(share["person"], CultureInfo.InvariantCulture), ["units"] = units });
            }
            if (list.Sum(s => (double)s["units"]) > order.Quantity + 1e-9)
            {
                Told($"This order has {order.Quantity} units, so the shares can't add up to more.");
                return;
            }
            // Worked out when the write's turn comes: an Undo sent with no revision follows the give it undoes,
            // and must use the revision that give left behind.
            Func<long> seen = () =>
            {
                var book = ledger;
                return Seen(seenText, book != null && Part(book, "orders").TryGetValue(order.Id, out var held) ? held : null);
            };
            Change(() => hub.SaveOrder(order.Id, new Dictionary<string, object>
            {
                ["title"] = order.Title,
                ["placed"] = order.Placed.ToString("o", CultureInfo.InvariantCulture),
                ["quantity"] = order.Quantity,
                ["total"] = order.Total,
                ["currency"] = order.Currency,
                ["category"] = order.Category,
                ["shares"] = list,
            }, seen()), list.Count == 0 ? "Order unassigned" : "Order assigned");
        }

        private readonly Queue<KeyValuePair<Func<Dictionary<string, object>>, string>> financeQueue = new Queue<KeyValuePair<Func<Dictionary<string, object>>, string>>();

        /// <summary>
        /// Every write is followed by a fresh read, so the page shows the server's numbers, never a guess. Writes
        /// wait their turn: a click made while another save runs used to be dropped without a word.
        /// </summary>
        private async void Change(Func<Dictionary<string, object>> call, string done)
        {
            if (hub == null)
            {
                Told("Finance needs your shared server. Add it in Settings, Eldorado key.");
                return;
            }
            financeQueue.Enqueue(new KeyValuePair<Func<Dictionary<string, object>>, string>(call, done));
            if (financeBusy) return;   // the running loop below picks it up
            financeBusy = true;
            string failed = null;
            while (financeQueue.Count > 0)
            {
                var next = financeQueue.Dequeue();
                financeNote = financeQueue.Count > 0 ? $"Saving, {financeQueue.Count + 1} to go" : "Saving";
                Later();
                try
                {
                    var fresh = await Task.Run(() =>
                    {
                        next.Key();
                        return hub.Ledger();
                    });
                    ledger = fresh;
                    financeNote = next.Value;
                }
                catch (Exception error) when (error is MarketError || error is InvalidOperationException || error is IOException)
                {
                    Config.Log("finance: " + error.Message);
                    failed = failed ?? error.Message;
                    if (error is MarketError market && market.Status == 409)   // another PC saved first: show what it saved
                    {
                        try { ledger = await Task.Run(() => hub.Ledger()); }
                        catch (MarketError) { }
                    }
                }
            }
            // One failure in a run of saves stays on screen, even if later saves worked.
            if (failed != null) financeNote = failed;
            financeBusy = false;
            Later();
        }

        // ---------- export ----------

        private void Export(string personId, string fromText, string untilText)
        {
            if (ledger == null) return;
            var from = Day(fromText) ?? DateTime.MinValue;
            var until = (Day(untilText) ?? DateTime.MaxValue.Date).AddDays(1);   // inclusive of the last day
            var people = Items(ledger, "people").Where(p => personId.Length == 0 || Str(p, "id") == personId).ToList();
            if (people.Count == 0) return;
            var dialog = new SaveFileDialog
            {
                Filter = "Excel workbook (*.xlsx)|*.xlsx",
                FileName = $"Eldorado {(people.Count == 1 ? Str(people[0], "name") : "settlement")} {Span(fromText, untilText)}.xlsx",
            };
            if (dialog.ShowDialog(this) != true) return;
            try
            {
                Xlsx.Write(dialog.FileName, Workbook(people, from, until));
                financeNote = "Saved " + Path.GetFileName(dialog.FileName);
                Process.Start("explorer.exe", $"/select,\"{dialog.FileName}\"");
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                financeNote = "Couldn't save it: " + error.Message;
            }
            Later();
        }

        private List<Sheet> Workbook(List<Dictionary<string, object>> people, DateTime from, DateTime until)
        {
            var summary = new Sheet
            {
                Name = "Summary",
                Header = { "Person", "Units", "Earned in period", "Paid in period", "Balance today", "Note" },
                Widths = { 22, 8, 16, 16, 16, 40 },
            };
            var sheets = new List<Sheet> { summary };
            var ledgerOrders = Part(ledger, "orders");
            var payments = Items(ledger, "payments");
            var balances = Items(ledger, "summary").ToDictionary(s => Str(s, "person"), s => Num(s, "balance"));
            foreach (var person in people)
            {
                var id = Str(person, "id");
                var sheet = new Sheet
                {
                    Name = Str(person, "name"),
                    Header = { "Date", "Item", "Buyer", "Units", "Of", "Order total", "Order net", "Their share", "Net is", "Order id" },
                    Widths = { 17, 34, 16, 7, 6, 12, 12, 12, 10, 38 },
                };
                var units = 0.0;
                var earned = 0.0;
                foreach (var entry in ledgerOrders.OrderBy(e => Str(e.Value, "placed")))
                {
                    var o = entry.Value;
                    // Days are this PC's calendar days, the same ones the Finance page settles by.
                    var placed = Moment(Str(o, "placed"))?.ToLocalTime();
                    if (placed == null || placed < from || placed >= until) continue;
                    foreach (var share in Items(o, "shares").Where(s => Str(s, "person") == id))
                    {
                        var mine = Num(share, "units");
                        var quantity = Math.Max(1, (int)Num(o, "quantity"));
                        var exact = Num(o, "net") * mine / quantity;
                        var part = Math.Round(exact, 2);
                        units += mine;
                        earned += exact;   // the total rounds once, like the server's balance and the Settle button
                        sheet.Rows.Add(new object[]
                        {
                            placed.Value, Str(o, "title"), orders.TryGetValue(entry.Key, out var known) ? known.Buyer : "",
                            Units(mine), quantity, Num(o, "total"), Num(o, "net"), part,
                            Str(o, "netExact") == "True" ? "Exact" : "Estimated", entry.Key,
                        });
                    }
                }
                sheet.Rows.Add(new object[] { "Total", "", "", Units(units), null, null, null, new Xlsx.Total(Math.Round(earned, 2)) });
                sheet.Rows.Add(new object[0]);
                sheet.Rows.Add(new object[] { "Payments" });
                var paid = 0.0;
                foreach (var payment in payments.Where(p => Str(p, "person") == id).OrderBy(p => Str(p, "date")))
                {
                    var when = Day(Str(payment, "date"));
                    if (when == null || when < from || when >= until) continue;
                    paid += Num(payment, "amount");
                    sheet.Rows.Add(new object[] { when.Value, Str(payment, "note"), null, null, null, null, null, Num(payment, "amount") });
                }
                sheet.Rows.Add(new object[] { "Total paid", "", "", null, null, null, null, new Xlsx.Total(Math.Round(paid, 2)) });
                sheet.Rows.Add(new object[] { "Balance today", "", "", null, null, null, null, new Xlsx.Total(balances.TryGetValue(id, out var left) ? left : 0) });
                sheets.Add(sheet);
                summary.Rows.Add(new object[] { Str(person, "name"), Units(units), Math.Round(earned, 2), Math.Round(paid, 2), balances.TryGetValue(id, out var b) ? b : 0, Str(person, "note") });
            }
            return sheets;
        }

        /// <summary>Whole units stay a plain number in Excel; a part of a unit stays a number too, cut to four places.</summary>
        private static object Units(double units)
        {
            var rounded = Math.Round(units, 4);
            return rounded == Math.Floor(rounded) && Math.Abs(rounded) < int.MaxValue ? (object)(int)rounded : rounded;
        }

        private static string Span(string from, string until) =>
            from.Length == 0 && until.Length == 0 ? DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            : $"{(from.Length > 0 ? from : "start")} to {(until.Length > 0 ? until : "today")}";

        private static DateTime? Day(string text) =>
            DateTime.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) ? day : (DateTime?)null;

        private static DateTime? Moment(string text) =>
            DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var when) ? when : (DateTime?)null;

        private static Dictionary<string, Dictionary<string, object>> Part(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var value) && value is Dictionary<string, object> all
                ? all.Where(e => e.Value is Dictionary<string, object>).ToDictionary(e => e.Key, e => (Dictionary<string, object>)e.Value)
                : new Dictionary<string, Dictionary<string, object>>();

        private static List<Dictionary<string, object>> Items(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var value) && value is IEnumerable list && !(value is string)
                ? list.OfType<Dictionary<string, object>>().ToList()
                : new List<Dictionary<string, object>>();

        private static string Str(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var value) && value != null ? Convert.ToString(value, CultureInfo.InvariantCulture) : "";

        private static double Num(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var value) && value != null ? Convert.ToDouble(value, CultureInfo.InvariantCulture) : 0;
    }
}
