using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>
    /// Your notes on buyers, so an alarm can show the note for the buyer who just ordered. With a password the alarm
    /// can't read the shared server itself, so an unlocked dashboard leaves the notes here (encrypted for this
    /// Windows user) each time it reads the ledger. Without a password the alarm reads the server every few minutes.
    /// </summary>
    public static class BuyerNotes
    {
        private static readonly TimeSpan Every = TimeSpan.FromMinutes(10);
        private static readonly string NotesPath = Path.Combine(Config.Home, "buyer-notes.dat");
        private static Dictionary<string, string> notes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private static int started;

        public static void Start()
        {
            if (Interlocked.Exchange(ref started, 1) == 1) return;
            new Thread(Watch) { IsBackground = true, Name = "buyer notes" }.Start();
        }

        /// <summary>The note for an alarm's "buyer name" part, or empty.</summary>
        public static string For(string buyer)
        {
            var name = buyer.StartsWith("buyer ", StringComparison.Ordinal) ? buyer.Substring(6) : buyer;
            return Volatile.Read(ref notes).TryGetValue(name.Trim(), out var note) ? note : "";
        }

        /// <summary>Called by the dashboard with a fresh ledger.</summary>
        public static void Keep(Dictionary<string, object> ledger)
        {
            try
            {
                var text = new JavaScriptSerializer().Serialize(FromLedger(ledger));
                var bytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(text), null, DataProtectionScope.CurrentUser);
                Config.WriteWhole(NotesPath, Convert.ToBase64String(bytes));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is CryptographicException)
            {
                Config.Log("buyer notes file: " + error.Message);
            }
        }

        private static Dictionary<string, string> FromLedger(Dictionary<string, object> ledger)
        {
            var fresh = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (ledger != null && ledger.TryGetValue("buyers", out var all) && all is Dictionary<string, object> buyers)
            {
                foreach (var entry in buyers.Values)
                {
                    if (entry is Dictionary<string, object> b && b.TryGetValue("name", out var n) && b.TryGetValue("note", out var t))
                        fresh[Convert.ToString(n) ?? ""] = Convert.ToString(t) ?? "";
                }
            }
            return fresh;
        }

        private static Dictionary<string, string> FromFile()
        {
            if (!File.Exists(NotesPath)) return null;
            var bytes = ProtectedData.Unprotect(Convert.FromBase64String(File.ReadAllText(NotesPath)), null, DataProtectionScope.CurrentUser);
            var saved = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(bytes));
            return saved == null ? null : new Dictionary<string, string>(saved, StringComparer.OrdinalIgnoreCase);
        }

        private static void Watch()
        {
            Hub hub = null;   // kept between reads, so an unchanged ledger costs next to nothing
            var address = "";
            while (true)
            {
                var config = Config.Load();   // read each time, so a server added in Settings is picked up
                if (config != null && config.HasHub)
                {
                    try
                    {
                        if (!config.HasPassword && (hub == null || address != config.HubUrl + " " + config.HubToken))
                        {
                            hub = new Hub(config.HubUrl, config.HubToken);
                            address = config.HubUrl + " " + config.HubToken;
                        }
                        var fresh = config.HasPassword ? FromFile() : FromLedger(hub.Ledger());
                        if (fresh != null) Volatile.Write(ref notes, fresh);
                    }
                    catch (Exception error)   // this thread lives in the alarm process, which must never die
                    {
                        Config.Log("buyer notes: " + error.Message);
                    }
                }
                Thread.Sleep(config != null && config.HasPassword ? TimeSpan.FromMinutes(1) : Every);
            }
        }
    }
}
