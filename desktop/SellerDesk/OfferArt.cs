using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;

namespace SellerDesk
{
    /// <summary>
    /// A new offer's picture, made from the item's own icon. Eldorado's catalog names each item's picture
    /// (Rubber_Duck.png) but serves it nowhere we found, so the icon comes from the game's wiki, which keeps
    /// the same file names, and goes on a dark square like the item cards on the site.
    /// </summary>
    public static class OfferArt
    {
        private const int Size = 512, Margin = 40;
        private static readonly Color Backdrop = Color.FromArgb(9, 11, 27);

        // Games whose wiki serves item icons by the catalog's file name.
        private static readonly Dictionary<string, string> Wikis = new Dictionary<string, string>
        {
            ["319"] = "https://arcraiders.wiki/wiki/Special:FilePath/",   // ARC Raiders
        };

        /// <summary>The finished PNG, or a MarketError that says why there is none.</summary>
        public static byte[] Make(Market market, string gameId, string itemId, string itemName)
        {
            if (!Wikis.TryGetValue(gameId ?? "", out var wiki))
                throw new MarketError("SellerDesk has no picture source for this game. Add the offer on Eldorado.");
            // The catalog call waits behind Eldorado's rate limit, which can hold for minutes while the
            // market is being read. The wiki names its files after the item, so skip the catalog then.
            var name = "";
            if (market.HeldUntil <= DateTime.UtcNow)
            {
                try
                {
                    name = market.ItemImageName(gameId, itemId);
                }
                catch (MarketError error)
                {
                    Config.Log($"offer picture: catalog unreadable, guessing the file name. {error.Message}");
                }
            }
            if (name.Length == 0 && !string.IsNullOrWhiteSpace(itemName)) name = itemName.Trim() + ".png";
            if (name.Length == 0)
                throw new MarketError("Eldorado's catalog has no picture for this item. Add the offer on Eldorado.");
            return Compose(Download(wiki + Uri.EscapeDataString(name.Replace(' ', '_'))));
        }

        private static byte[] Download(string url)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.Timeout = 30000;
                request.ReadWriteTimeout = 30000;   // the default is 5 minutes of a stalled read
                request.UserAgent = "SellerDesk";
                using (var response = request.GetResponse())
                using (var stream = response.GetResponseStream())
                using (var copy = new MemoryStream())
                {
                    stream.CopyTo(copy);
                    return copy.ToArray();
                }
            }
            catch (WebException error)
            {
                throw new MarketError("Can't get the item's picture. " + error.Message);
            }
        }

        public static byte[] Compose(byte[] icon) => Draw(icon, Size, Margin, Backdrop);

        /// <summary>The same picture at `side` pixels, for the form's preview.</summary>
        public static byte[] Shrink(byte[] png, int side) => Draw(png, side, 0, null);

        private static byte[] Draw(byte[] picture, int side, int margin, Color? backdrop)
        {
            try
            {
                using (var source = new MemoryStream(picture))
                using (var item = Image.FromStream(source))
                using (var canvas = new Bitmap(side, side, PixelFormat.Format32bppArgb))
                {
                    using (var g = Graphics.FromImage(canvas))
                    {
                        if (backdrop.HasValue) g.Clear(backdrop.Value);
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.SmoothingMode = SmoothingMode.HighQuality;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        var room = side - 2 * margin;
                        var scale = Math.Min((double)room / item.Width, (double)room / item.Height);
                        int w = (int)Math.Round(item.Width * scale), h = (int)Math.Round(item.Height * scale);
                        g.DrawImage(item, (side - w) / 2, (side - h) / 2, w, h);
                    }
                    using (var output = new MemoryStream())
                    {
                        canvas.Save(output, ImageFormat.Png);
                        return output.ToArray();
                    }
                }
            }
            catch (ArgumentException)
            {
                throw new MarketError("The item's picture isn't an image SellerDesk can read.");
            }
        }
    }
}
