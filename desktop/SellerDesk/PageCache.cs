using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>
    /// What the dashboard last showed, kept on this PC so the next start has something to show while the fresh read
    /// runs. It holds orders and the ledger, so it is encrypted like the keys: sealed with the password when there is
    /// one (unreadable until it's typed), else with Windows' own encryption for this user.
    /// </summary>
    public sealed class PageCache
    {
        /// <summary>One section of the page, and when it was read (milliseconds since 1970, as the page counts).</summary>
        public sealed class Part
        {
            public double At;
            public object Value;
        }

        private const string Sealed = "P:", Plain = "W:";
        private const string LastView = "last-view.dat";
        private static readonly object gate = new object();

        public readonly Dictionary<string, Part> Parts = new Dictionary<string, Part>();

        /// <summary>Null when there is none, when it's locked, or when it belongs to another account or server.</summary>
        public static PageCache Load(Config config, string name = LastView)
        {
            var path = Path.Combine(Config.Home, name);
            try
            {
                if (!File.Exists(path)) return null;
                var text = File.ReadAllText(path);
                var mark = config.HasPassword ? Sealed : Plain;
                if (!text.StartsWith(mark, StringComparison.Ordinal)) return null;
                text = text.Substring(mark.Length);
                byte[] packed;
                if (config.HasPassword)
                {
                    text = Vault.Open(text);
                    if (text.Length == 0) return null;
                    packed = Convert.FromBase64String(text);
                }
                else
                {
                    packed = ProtectedData.Unprotect(Convert.FromBase64String(text), null, DataProtectionScope.CurrentUser);
                }
                var raw = Json().Deserialize<Dictionary<string, object>>(Unpack(packed));
                if (raw == null || !raw.TryGetValue("for", out var owner) || owner as string != Owner(config)) return null;
                var cache = new PageCache();
                foreach (var entry in (Dictionary<string, object>)raw["parts"])
                {
                    var part = (Dictionary<string, object>)entry.Value;
                    cache.Parts[entry.Key] = new Part { At = Convert.ToDouble(part["at"]), Value = part["value"] };
                }
                return cache;
            }
            catch (Exception error)   // a copy of what the servers hold: anything wrong with it means starting without it
            {
                Config.Log(name + ": " + error.Message);
                return null;
            }
        }

        /// <summary>Safe from any thread. The parts must not change afterwards.</summary>
        public void Save(Config config, string name = LastView)
        {
            var path = Path.Combine(Config.Home, name);
            try
            {
                var parts = new Dictionary<string, object>();
                foreach (var entry in Parts) parts[entry.Key] = new Dictionary<string, object> { ["at"] = entry.Value.At, ["value"] = entry.Value.Value };
                var packed = Pack(Json().Serialize(new Dictionary<string, object> { ["for"] = Owner(config), ["parts"] = parts }));
                lock (gate)
                {
                    if (!config.HasPassword)
                        Config.WriteWhole(path, Plain + Convert.ToBase64String(ProtectedData.Protect(packed, null, DataProtectionScope.CurrentUser)));
                    else if (Vault.IsOpenFor(config.PassCheck))
                        Config.WriteWhole(path, Sealed + Vault.Seal(Convert.ToBase64String(packed)));
                    else if (File.Exists(path) && !File.ReadAllText(path).StartsWith(Sealed, StringComparison.Ordinal))
                        File.Delete(path);   // from before the password was set, so it must not outlive it
                }
            }
            catch (Exception error)
            {
                Config.Log(name + ": " + error.Message);
            }
        }

        private static JavaScriptSerializer Json() => new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        private static string Owner(Config config)
        {
            using (var sha = SHA256.Create())
                return Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(config.SellerId + "\n" + config.HubUrl)));
        }

        private static byte[] Pack(string text)
        {
            using (var memory = new MemoryStream())
            {
                using (var zip = new GZipStream(memory, CompressionLevel.Fastest))
                {
                    var bytes = Encoding.UTF8.GetBytes(text);
                    zip.Write(bytes, 0, bytes.Length);
                }
                return memory.ToArray();
            }
        }

        private static string Unpack(byte[] packed)
        {
            using (var zip = new GZipStream(new MemoryStream(packed), CompressionMode.Decompress))
            using (var reader = new StreamReader(zip, Encoding.UTF8))
                return reader.ReadToEnd();
        }
    }
}
