using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    public sealed class Config
    {
        public static readonly string Home =
            System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SellerDesk");
        private static readonly string ConfigPath = System.IO.Path.Combine(Home, "config.json");
        private static readonly string LogPath = System.IO.Path.Combine(Home, "sellerdesk.log");
        private static readonly string OrderPath = System.IO.Path.Combine(Home, "open-order.json");

        public string Url = "https://ntfy.sh";
        public string Topic = "eldorado";
        public string Token = "";
        public string Sound = "";   // optional path to your own .wav
        public int Volume = 15;     // percent of the sound file's own level
        public bool Ring = true;    // off while another app already rings for the same orders
        public string Theme = "dark";   // a Skin name
        public string SellerId = "";
        public string SellerSecret = "";   // stored encrypted for this Windows user
        public string HubUrl = "";         // your own server, which reads the market once for every PC
        public string HubToken = "";       // its DASHBOARD_TOKEN, stored encrypted like the seller secret
        public double Zoom;                // 0 picks a size from the screen

        // With a password, the seller secret and the server token are sealed with it (see Vault). Until the password
        // is typed in Settings, this process reads them as empty and the sealed copies are written back untouched.
        public string PassSalt = "", PassCheck = "", SealedSeller = "", SealedHub = "";

        // False when Load couldn't open a sealed secret: Save then hands the sealed copies on instead of sealing blanks.
        private bool secretsKnown = true;

        /// <summary>
        /// Opt-in for a PC only you use: an empty file named no-password in the SellerDesk folder. The secrets are then
        /// kept with Windows' own encryption for this user alone, no password is asked, and the dashboard never locks.
        /// A password already set is dropped the next time it is typed. Delete the file to ask for a password again.
        /// </summary>
        public static bool NoPassword => File.Exists(System.IO.Path.Combine(Home, "no-password"));

        public bool HasPassword => PassSalt.Length > 0 && PassCheck.Length > 0;
        // No password yet counts as locked (one must be set first), unless this PC opted out of the password.
        public bool IsLocked => HasPassword ? !Vault.IsOpenFor(PassCheck) : !NoPassword;
        public string AckTopic => Topic + "-ack";
        public bool HasSellerKey => SellerId.Length > 0 && (SellerSecret.Length > 0 || SealedSeller.Length > 0);
        public bool HasHub => HubUrl.Length > 0;
        public bool HasAlarms => Topic.Length > 0;
        public bool IsSetUp => HasAlarms || HasSellerKey;   // the dashboard works with no alarm server

        public static DateTime SavedAt => File.GetLastWriteTimeUtc(ConfigPath);

        public static Config Load()
        {
            try
            {
                var raw = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(ConfigPath));
                string Get(string key) => raw.TryGetValue(key, out var value) ? value as string ?? "" : "";
                var config = new Config
                {
                    Url = Get("url").TrimEnd('/'),
                    Topic = Get("topic"),
                    Token = Get("token"),
                    Sound = Get("sound"),
                    Volume = int.TryParse(Get("volume"), out var volume) ? volume : new Config().Volume,
                    Ring = Get("ring") != "off",
                    Theme = Get("theme").Length > 0 ? Get("theme") : new Config().Theme,
                    SellerId = Get("sellerId"),
                    SellerSecret = Unprotect(Get("sellerSecret")),
                    HubUrl = Get("hubUrl").TrimEnd('/'),
                    HubToken = Unprotect(Get("hubToken")),
                    Zoom = double.TryParse(Get("zoom"), NumberStyles.Float, CultureInfo.InvariantCulture, out var zoom) ? zoom : 0,
                    PassSalt = Get("passSalt"),
                    PassCheck = Get("passCheck"),
                    SealedSeller = Get("sealedSeller"),
                    SealedHub = Get("sealedHub"),
                };
                if (config.HasPassword)
                {
                    // Never the old unsealed copies: an older version could have written them back.
                    var open = Vault.IsOpenFor(config.PassCheck);
                    config.SellerSecret = open ? Vault.Open(config.SealedSeller) : "";
                    config.HubToken = open ? Vault.Open(config.SealedHub) : "";
                    config.secretsKnown = open && (config.SealedSeller.Length == 0 || config.SellerSecret.Length > 0)
                        && (config.SealedHub.Length == 0 || config.HubToken.Length > 0);
                    if (config.secretsKnown && NoPassword) config.DropPassword();
                }
                return config;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>Checks the password against this config and, when it fits, opens the vault for this process.</summary>
        public bool Unlock(string password) => HasPassword && Vault.Unlock(password, PassSalt, PassCheck);

        /// <summary>Seals the secrets with a new password from now on and opens the vault with it.</summary>
        public void SetPassword(string password)
        {
            var (salt, check) = Vault.Create(password);
            PassSalt = salt;
            PassCheck = check;
        }

        /// <summary>With no-password on and the secrets just opened: keeps them with Windows' encryption alone from now on.</summary>
        private void DropPassword()
        {
            PassSalt = PassCheck = SealedSeller = SealedHub = "";
            Save();
            Vault.Close();
            Log("password dropped (no-password file)");
        }

        public void Save()
        {
            Directory.CreateDirectory(Home);
            var values = new Dictionary<string, string>
            {
                ["url"] = Url,
                ["topic"] = Topic,
                ["token"] = Token,
                ["sound"] = Sound,
                ["volume"] = Volume.ToString(),
                ["ring"] = Ring ? "on" : "off",
                ["theme"] = Theme,
                ["sellerId"] = SellerId,
                ["sellerSecret"] = HasPassword ? "" : Protect(SellerSecret),
                ["hubUrl"] = HubUrl,
                ["hubToken"] = HasPassword ? "" : Protect(HubToken),
                ["zoom"] = Zoom.ToString(CultureInfo.InvariantCulture),
                ["passSalt"] = PassSalt,
                ["passCheck"] = PassCheck,
            };
            if (HasPassword && secretsKnown && Vault.IsOpenFor(PassCheck))
            {
                values["sealedSeller"] = Vault.Seal(SellerSecret);
                values["sealedHub"] = Vault.Seal(HubToken);
            }
            else
            {
                // Locked: this process never saw the secrets, so it hands the sealed copies on as they were.
                values["sealedSeller"] = SealedSeller;
                values["sealedHub"] = SealedHub;
            }
            WriteWhole(ConfigPath, new JavaScriptSerializer().Serialize(values));
        }

        /// <summary>
        /// Writes a file next to its old copy and swaps them, so a power cut or a killed process leaves either the
        /// old file or the new one, never half of one. A half config.json used to wipe the seller key.
        /// </summary>
        public static void WriteWhole(string path, string text)
        {
            var fresh = path + ".tmp";
            File.WriteAllText(fresh, text);
            if (File.Exists(path)) File.Replace(fresh, path, null);
            else File.Move(fresh, path);
        }

        // This key can change live prices, so it stays unreadable to other Windows users and to a copied file.
        private static string Protect(string text) => text.Length == 0 ? "" : Convert.ToBase64String(
            ProtectedData.Protect(Encoding.UTF8.GetBytes(text), null, DataProtectionScope.CurrentUser));

        private static string Unprotect(string text)
        {
            if (text.Length == 0) return "";
            try
            {
                return Encoding.UTF8.GetString(
                    ProtectedData.Unprotect(Convert.FromBase64String(text), null, DataProtectionScope.CurrentUser));
            }
            catch (Exception error) when (error is CryptographicException || error is FormatException)
            {
                return "";
            }
        }

        public void Authorize(WebRequest request)
        {
            if (Token.Length > 0) request.Headers[HttpRequestHeader.Authorization] = "Bearer " + Token;
        }

        /// <summary>Returns a message for the settings window, or null when the topic is readable.</summary>
        public string TestConnection()
        {
            try
            {
                var request = WebRequest.Create($"{Url}/{Topic}/json?poll=1");
                request.Timeout = 15000;
                Authorize(request);
                using (request.GetResponse()) return null;
            }
            catch (WebException error) when (error.Response is HttpWebResponse response)
            {
                return $"The server answered {(int)response.StatusCode}. Check the topic and token.";
            }
            catch (Exception error)
            {
                return "SellerDesk can't reach that server. " + error.Message;
            }
        }

        public string HandoverTopic => Topic + "-handover";

        /// <summary>Publishes an answer to the ack topic: an order id (Got it) or "done-" + order id (handed over).</summary>
        public bool PublishAck(string orderId)
        {
            try
            {
                var request = WebRequest.Create($"{Url}/{AckTopic}");
                request.Method = "POST";
                request.Timeout = 20000;
                Authorize(request);
                var body = Encoding.UTF8.GetBytes(orderId);
                using (var stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
                using (request.GetResponse()) { }
                return true;
            }
            catch (Exception error)
            {
                Log("ack failed: " + error.Message);
                return false;
            }
        }

        /// <summary>Leaves the most urgent open order for the dashboard, which runs as a separate process.</summary>
        public static void ShareOrder(Alarm order, string more)
        {
            try
            {
                Directory.CreateDirectory(Home);
                if (order == null)
                {
                    File.Delete(OrderPath);
                    return;
                }
                WriteWhole(OrderPath, new JavaScriptSerializer().Serialize(new Dictionary<string, object>
                {
                    ["id"] = order.Id,
                    ["title"] = order.Title,
                    ["price"] = order.Price,
                    ["more"] = more,
                    ["link"] = order.Link,
                    ["deadline"] = order.Deadline,
                    ["window"] = order.Window,
                }));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                Log("order file: " + error.Message);
            }
        }

        /// <summary>The open order as JSON, or null when there is none.</summary>
        public static string ReadOrder()
        {
            try
            {
                return File.Exists(OrderPath) ? File.ReadAllText(OrderPath) : null;
            }
            catch (IOException)
            {
                return null;   // mid-write: the next second reads it
            }
        }

        public static void Log(string line)
        {
            try
            {
                Directory.CreateDirectory(Home);
                File.AppendAllText(LogPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + line + Environment.NewLine);
            }
            catch (IOException)
            {
            }
        }
    }
}
