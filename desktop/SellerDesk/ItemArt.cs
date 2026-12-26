using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>
    /// Small pictures for the items on the Stock tab, offered or not. They come from the game's wiki once, 25 names
    /// per question, and then live next to the page, which shows them as plain files.
    /// </summary>
    public sealed class ItemArt
    {
        private const int Batch = 25, Side = 128, MaxBytes = 512 * 1024, PauseMs = 120, MissingDays = 7;
        private const string Folder = "items";

        // Games whose wiki answers MediaWiki's API and names its item pictures or pages after the item.
        private static readonly Dictionary<string, string> Wikis = new Dictionary<string, string>
        {
            ["319"] = "https://arcraiders.wiki/w/api.php",   // ARC Raiders
        };

        private readonly string folder = Path.Combine(WebHost.PageFolder, Folder);
        private readonly string indexPath = Path.Combine(WebHost.PageFolder, Folder, "index.json");
        private readonly object gate = new object();
        private readonly Dictionary<string, string> files = new Dictionary<string, string>();       // item name -> file
        private readonly Dictionary<string, DateTime> missing = new Dictionary<string, DateTime>(); // item name -> when the wiki had none

        public ItemArt()
        {
            try
            {
                if (!File.Exists(indexPath)) return;
                foreach (var pair in new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(File.ReadAllText(indexPath)))
                    if (File.Exists(Path.Combine(folder, pair.Value))) files[pair.Key] = pair.Value;
            }
            catch (Exception error)   // a broken index only means asking the wiki again
            {
                Config.Log("item pictures: " + error.Message);
            }
        }

        public static bool Knows(string gameId) => Wikis.ContainsKey(gameId ?? "");

        /// <summary>Item name to its picture's address, relative to the page.</summary>
        public Dictionary<string, string> Known()
        {
            lock (gate) return files.ToDictionary(f => f.Key, f => Folder + "/" + f.Value);
        }

        public List<string> Wanted(IEnumerable<string> names)
        {
            var old = DateTime.UtcNow.AddDays(-MissingDays);
            lock (gate)
                return names.Where(n => !string.IsNullOrWhiteSpace(n) && !files.ContainsKey(n) && !(missing.TryGetValue(n, out var when) && when > old))
                    .Distinct().ToList();
        }

        /// <summary>Gets the pictures of these items. `landed` runs after each batch. Throws when the wiki can't be reached.</summary>
        public void Fetch(string gameId, List<string> names, Func<bool> stop, Action landed)
        {
            var api = Wikis[gameId];
            Directory.CreateDirectory(folder);
            for (var at = 0; at < names.Count && !stop(); at += Batch)
            {
                var some = names.Skip(at).Take(Batch).ToList();
                var found = Ask(api, some);
                foreach (var name in some)
                {
                    if (stop()) break;
                    if (!found.TryGetValue(name, out var url))
                    {
                        lock (gate) missing[name] = DateTime.UtcNow;
                        continue;
                    }
                    var file = Save(url);
                    lock (gate) files[name] = file;
                }
                Remember();
                landed();
            }
        }

        /// <summary>The name to look for: a blueprint shows the item it makes, and "Mk.3" is spelled "Mk. 3".</summary>
        public static string Subject(string name) =>
            Regex.Replace(Regex.Replace(name.Trim(), @"\s+(Blueprint|Design)$", "", RegexOptions.IgnoreCase), @"\bMk\.(?=\d)", "Mk. ", RegexOptions.IgnoreCase);

        /// <summary>Picture addresses by item name: the file named after the item, else the picture of the item's own page.</summary>
        private static Dictionary<string, string> Ask(string api, List<string> names)
        {
            var titles = names.Select(Subject).Distinct().SelectMany(s => new[] { s, "File:" + s + ".png" });
            var query = $"action=query&format=json&formatversion=2&redirects=1&prop=pageimages%7Cimageinfo&piprop=thumbnail&pithumbsize={Side}" +
                        $"&pilimit=50&iiprop=url&iiurlwidth={Side}&titles=" + Uri.EscapeDataString(string.Join("|", titles));
            var reply = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 }
                .Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(Download(api + "?" + query)));
            var result = reply.TryGetValue("query", out var q) ? q as Dictionary<string, object> : null;
            if (result == null) throw new MarketError("The wiki's answer has no pages in it.");
            var moved = new Dictionary<string, string>();
            foreach (var row in Rows(result, "normalized").Concat(Rows(result, "redirects"))) moved[Text(row, "from")] = Text(row, "to");
            var pages = new Dictionary<string, Dictionary<string, object>>();
            foreach (var page in Rows(result, "pages")) pages[Text(page, "title")] = page;

            Dictionary<string, object> Page(string title)
            {
                for (var hop = 0; hop < 4 && moved.TryGetValue(title, out var next); hop++) title = next;
                return pages.TryGetValue(title, out var page) ? page : new Dictionary<string, object>();
            }

            var found = new Dictionary<string, string>();
            foreach (var name in names)
            {
                var subject = Subject(name);
                var url = Rows(Page("File:" + subject + ".png"), "imageinfo").Select(i => Text(i, "thumburl")).FirstOrDefault() ?? "";
                if (url.Length == 0 && Page(subject).TryGetValue("thumbnail", out var raw) && raw is Dictionary<string, object> thumb) url = Text(thumb, "source");
                // The page is handed only files from the wiki that was asked.
                if (Uri.TryCreate(url, UriKind.Absolute, out var address) && address.Scheme == "https" && address.Host == new Uri(api).Host) found[name] = url;
            }
            return found;
        }

        /// <summary>Several items can share one picture (keys of one map), so the file is named after its address.</summary>
        private string Save(string url)
        {
            var kind = Path.GetExtension(new Uri(url).AbsolutePath).ToLowerInvariant();
            if (kind != ".webp" && kind != ".png" && kind != ".jpg") throw new MarketError("The wiki sent a picture of a kind SellerDesk doesn't show: " + kind);
            string name;
            using (var sha = SHA256.Create())
                name = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(url)), 0, 10).Replace("-", "").ToLowerInvariant() + kind;
            var path = Path.Combine(folder, name);
            if (File.Exists(path)) return name;
            var bytes = Download(url);
            File.WriteAllBytes(path + ".part", bytes);
            File.Move(path + ".part", path);
            Thread.Sleep(PauseMs);   // a volunteer-run site: no burst
            return name;
        }

        private void Remember()
        {
            string text;
            lock (gate) text = new JavaScriptSerializer().Serialize(files);
            File.WriteAllText(indexPath, text);
        }

        private static byte[] Download(string url)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.Timeout = 30000;
                request.ReadWriteTimeout = 30000;
                request.UserAgent = "SellerDesk";
                using (var response = request.GetResponse())
                using (var stream = response.GetResponseStream())
                using (var copy = new MemoryStream())
                {
                    var block = new byte[16384];
                    int read;
                    while ((read = stream.Read(block, 0, block.Length)) > 0)
                    {
                        copy.Write(block, 0, read);
                        if (copy.Length > MaxBytes) throw new MarketError("The wiki's answer is too big.");
                    }
                    return copy.ToArray();
                }
            }
            catch (WebException error)
            {
                throw new MarketError("Can't reach the wiki. " + error.Message);
            }
        }

        private static IEnumerable<Dictionary<string, object>> Rows(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var raw) && raw is System.Collections.IEnumerable list && !(raw is string)
                ? list.OfType<Dictionary<string, object>>() : Enumerable.Empty<Dictionary<string, object>>();

        private static string Text(Dictionary<string, object> from, string key) =>
            from.TryGetValue(key, out var raw) ? Convert.ToString(raw) ?? "" : "";
    }
}
