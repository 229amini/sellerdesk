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
                BuyerNotes.Keep(fresh);   // for the alarm, which can't read the server while it has no password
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
                    if (message.ContainsKey("salePrice")) change["salePrice"] = text("salePrice") == "True" || text("salePrice") == "true";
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
                        paid["tz"] = Tz();   // the server holds the settled orders' numbers by this PC's days
                    }
                    Change(() => hub.AddPayment(paid), settles ? "Settled" : "Payment recorded");
                    return true;
                case "saveFees":
                    var fees = message.TryGetValue("fees", out var feeList) ? feeList : null;
                    Change(() => hub.SaveFees(new Dictionary<string, object> { ["fees"] = fees, ["tz"] = Tz(), ["known"] = KnownOrders() }), "Fees saved");
                    return true;
                case "orderEach":
                    double? one = null;
                    var oneText = text("each").Trim().TrimStart('$').Replace(',', '.');
                    if (oneText.Length > 0)
                    {
                        if (!double.TryParse(oneText, NumberStyles.Float, CultureInfo.InvariantCulture, out var orderEach) || orderEach <= 0)
                            return Told("Enter the price of one unit, like 1 or 0.05.");
                        one = orderEach;
                    }
                    var eachOrder = text("order");
                    Change(() => hub.SetOrderEach(eachOrder, one), one == null ? "Price per unit removed" : "Price per unit saved");
                    return true;
                case "orderSkip":
                    var skipOrder = text("order");
                    var skipPerson = text("person");
                    var skipOn = text("skip") == "True" || text("skip") == "true";
                    Change(() => hub.SetOrderSkip(skipOrder, skipPerson, skipOn), "Saved");
                    return true;
                case "offerEach":
                    double? all = null;
                    var allText = text("each").Trim().TrimStart('$').Replace(',', '.');
                    if (allText.Length > 0)
                    {
                        if (!double.TryParse(allText, NumberStyles.Float, CultureInfo.InvariantCulture, out var offerEach) || offerEach <= 0)
                            return Told("Enter the price of one unit, like 1 or 0.05.");
                        all = offerEach;
                    }
                    var eachOffer = text("offer");
                    Change(() => hub.SetOfferEach(eachOffer, all, KnownOrders()), all == null ? "Price per unit removed" : "Price per unit saved");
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
                case "personImage":
                    SavePicture(text("name"), text("from"), text("until"), text("png"));
                    return true;
                case "exportFinance":
                    Export(text("person"), text("from"), text("until"));
                    return true;
                default:
                    return false;
            }
        }

        /// <summary>Minutes east of UTC on this PC.</summary>
        private static int Tz() => (int)TimeZoneInfo.Local.GetUtcOffset(DateTime.Now).TotalMinutes;

        /// <summary>
        /// Offer ids for ledger orders saved before orders carried them, from the orders this PC read, so the
        /// server can match them to an offer's fees.
        /// </summary>
        private Dictionary<string, object> KnownOrders()
        {
            var known = new Dictionary<string, object>();
            if (ledger == null) return known;
            foreach (var entry in Part(ledger, "orders"))
            {
                if (Str(entry.Value, "offer").Length > 0 || !orders.TryGetValue(entry.Key, out var o)) continue;
                known[entry.Key] = new Dictionary<string, object> { ["offer"] = o.OfferId ?? "", ["request"] = o.RequestId.Length > 0 };
            }
            return known;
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
                ["offer"] = order.OfferId ?? "",
                ["request"] = order.RequestId.Length > 0,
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
                Told("Finance needs your shared server. Add it in Settings, Connections.");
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
                catch (Exception error)
                {
                    var said = error is MarketError || error is InvalidOperationException || error is IOException ? error.Message : Odd("finance", error);
                    Config.Log("finance: " + error.Message);
                    failed = failed ?? said;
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

        /// <summary>
        /// A person's orders drawn by the page as a PNG: copied to the clipboard to paste into a chat, and saved in
        /// Downloads so it can be sent as a file too.
        /// </summary>
        private void SavePicture(string name, string fromText, string untilText, string dataUrl)
        {
            const string prefix = "data:image/png;base64,";
            byte[] png;
            try
            {
                if (!dataUrl.StartsWith(prefix, StringComparison.Ordinal)) throw new FormatException();
                png = Convert.FromBase64String(dataUrl.Substring(prefix.Length));
            }
            catch (FormatException)
            {
                financeNote = "Couldn't make the picture.";
                Later();
                return;
            }
            var safe = string.Concat((name.Length > 0 ? name : "person").Split(Path.GetInvalidFileNameChars()));
            var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            var file = Path.Combine(folder, $"{safe} {Span(fromText, untilText)}.png");
            var notes = new List<string>();
            try
            {
                Directory.CreateDirectory(folder);
                File.WriteAllBytes(file, png);
                notes.Add("saved as " + Path.GetFileName(file) + " in Downloads");
                // Open it in the default viewer so the user sees exactly what they are about to send.
                try { Process.Start(new ProcessStartInfo(file) { UseShellExecute = true }); }
                catch (Exception error) when (error is System.ComponentModel.Win32Exception || error is InvalidOperationException)
                {
                    notes.Add("couldn't open it: " + error.Message);
                }
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                notes.Add("couldn't save it: " + error.Message);
            }
            try
            {
                var picture = new System.Windows.Media.Imaging.BitmapImage();
                using (var stream = new MemoryStream(png))
                {
                    picture.BeginInit();
                    picture.CacheOption = System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
                    picture.StreamSource = stream;
                    picture.EndInit();
                }
                picture.Freeze();
                System.Windows.Clipboard.SetImage(picture);
                notes.Insert(0, "Picture copied: paste it in the chat with Ctrl+V");
            }
            catch (Exception error) when (error is System.Runtime.InteropServices.ExternalException || error is NotSupportedException)
            {
                notes.Insert(0, "Couldn't copy it (another app holds the clipboard)");
            }
            financeNote = string.Join("; ", notes) + ".";
            Later();
        }

        /// <summary>The share base of a ledger order: pay, else net (a server older than fee rules).</summary>
        private static double Pay(Dictionary<string, object> o) => o.ContainsKey("pay") ? Num(o, "pay") : Num(o, "net");

        /// <summary>The numbers a person's part comes from: what the buyer paid when your own price leaves them out.</summary>
        private static Dictionary<string, object> NumbersFor(Dictionary<string, object> o, string person) =>
            o.TryGetValue("sale", out var sale) && sale is Dictionary<string, object> sold
            && o.TryGetValue("skip", out var skip) && skip is IEnumerable people && !(skip is string) && people.Cast<object>().Contains(person) ? sold : o;

        private List<Sheet> Workbook(List<Dictionary<string, object>> people, DateTime from, DateTime until)
        {
            var ledgerOrders = Part(ledger, "orders");
            // One column per fee, by name: the fee list first, then any name only a settled order still carries.
            var feeNames = Items(ledger, "fees").Select(f => Str(f, "name")).ToList();
            foreach (var o in ledgerOrders.Values)
                foreach (var cut in Items(o, "cuts"))
                    if (!feeNames.Contains(Str(cut, "name"))) feeNames.Add(Str(cut, "name"));
            var blank = feeNames.Select(_ => (object)null);
            var summary = new Sheet { Name = "Summary" };
            summary.Header.AddRange(new[] { "Person", "Units", "Sales in period" }.Concat(feeNames).Concat(new[] { "Earned in period", "Paid in period", "Balance today", "Note" }));
            summary.Widths.AddRange(new double[] { 22, 8, 14 }.Concat(feeNames.Select(_ => 12.0)).Concat(new double[] { 16, 16, 16, 40 }));
            var sheets = new List<Sheet> { summary };
            var payments = Items(ledger, "payments");
            var balances = Items(ledger, "summary").ToDictionary(s => Str(s, "person"), s => Num(s, "balance"));
            foreach (var person in people)
            {
                var id = Str(person, "id");
                var sheet = new Sheet { Name = Str(person, "name") };
                // "Worked on" is what the fees were taken from: the order total, or units times the set price per unit.
                sheet.Header.AddRange(new[] { "Date", "Item", "Buyer", "Units", "Of", "Order total", "Worked on" }.Concat(feeNames).Concat(new[] { "Their share", "Order id" }));
                sheet.Widths.AddRange(new double[] { 17, 34, 16, 7, 6, 12, 12 }.Concat(feeNames.Select(_ => 12.0)).Concat(new double[] { 12, 38 }));
                var units = 0.0;
                var earned = 0.0;
                var sales = 0.0;
                var feeSums = new double[feeNames.Count];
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
                        var part = mine / quantity;
                        var numbers = NumbersFor(o, id);
                        var exact = Pay(numbers) * part;
                        var baseAmount = numbers.ContainsKey("base") ? Num(numbers, "base") : Num(o, "total");
                        units += mine;
                        earned += exact;   // the total rounds once, like the server's balance and the Settle button
                        sales += baseAmount * part;
                        // Their part of each fee, like their part of the order.
                        var cuts = new object[feeNames.Count];
                        foreach (var cut in Items(numbers, "cuts"))
                        {
                            var at = feeNames.IndexOf(Str(cut, "name"));
                            if (at < 0) continue;
                            feeSums[at] += Num(cut, "amount") * part;
                            cuts[at] = Math.Round(Num(cut, "amount") * part, 4);
                        }
                        sheet.Rows.Add(new object[]
                        {
                            placed.Value, Str(o, "title"), orders.TryGetValue(entry.Key, out var known) ? known.Buyer : "",
                            Units(mine), quantity, Num(o, "total"), Math.Round(baseAmount * part, 4),
                        }.Concat(cuts).Concat(new object[] { Math.Round(exact, 2), entry.Key }).ToArray());
                    }
                }
                var lead = new object[] { "", "", null, null, null };
                sheet.Rows.Add(new object[] { "Total", "", "", Units(units), null, null, Math.Round(sales, 2) }
                    .Concat(feeSums.Select(s => (object)Math.Round(s, 2))).Concat(new object[] { new Xlsx.Total(Math.Round(earned, 2)) }).ToArray());
                sheet.Rows.Add(new object[0]);
                sheet.Rows.Add(new object[] { "Payments" });
                var paid = 0.0;
                foreach (var payment in payments.Where(p => Str(p, "person") == id).OrderBy(p => Str(p, "date")))
                {
                    var when = Day(Str(payment, "date"));
                    if (when == null || when < from || when >= until) continue;
                    paid += Num(payment, "amount");
                    sheet.Rows.Add(new object[] { when.Value, Str(payment, "note") }.Concat(lead).Concat(blank).Concat(new object[] { Num(payment, "amount") }).ToArray());
                }
                sheet.Rows.Add(new object[] { "Total paid", "" }.Concat(lead).Concat(blank).Concat(new object[] { new Xlsx.Total(Math.Round(paid, 2)) }).ToArray());
                sheet.Rows.Add(new object[] { "Balance today", "" }.Concat(lead).Concat(blank).Concat(new object[] { new Xlsx.Total(balances.TryGetValue(id, out var left) ? left : 0) }).ToArray());
                sheets.Add(sheet);
                summary.Rows.Add(new object[] { Str(person, "name"), Units(units), Math.Round(sales, 2) }
                    .Concat(feeSums.Select(s => (object)Math.Round(s, 2)))
                    .Concat(new object[] { Math.Round(earned, 2), Math.Round(paid, 2), balances.TryGetValue(id, out var b) ? b : 0, Str(person, "note") }).ToArray());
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
