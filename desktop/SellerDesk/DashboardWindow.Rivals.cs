using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// The Opportunities tab: the shops your server watches every hour (starred ones every few minutes), and what their stock says about items
    /// to add or reprice. The server reads and works it out; this window shows it and sends your price clicks
    /// through the same path as a price typed on the Offers tab.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int RivalsOpenSeconds = 60;    // the server reads each shop once an hour, so a minute is plenty
        private const int RivalsAwaySeconds = 300;

        private Dictionary<string, object> rivalsData;
        private string rivalsNote = "";
        private string rivalsNoteTab = "rivals";     // the new-offer form also opens on Stock; the note shows where it belongs
        private bool rivalsBusy;
        private volatile bool rivalsShown;
        private readonly AutoResetEvent rivalsWake = new AutoResetEvent(false);
        private bool rivalsStarted;

        private Dictionary<string, object> RivalsToWeb() => new Dictionary<string, object>
        {
            ["ready"] = rivalsData != null,
            ["note"] = rivalsNote,
            ["noteTab"] = rivalsNoteTab,
            ["busy"] = rivalsBusy,
            ["data"] = rivalsData,
            ["draft"] = rivalsDraft,
        };

        private Dictionary<string, object> rivalsDraft;   // the new offer the page is filling in, or null; its "tab" says where
        private int rivalsDraftStamp;

        private void StartRivals()
        {
            if (hub == null || rivalsStarted) return;
            rivalsStarted = true;
            Task.Run(() =>
            {
                while (!closing)
                {
                    try
                    {
                        var fresh = hub.Rivals();
                        Post(() =>
                        {
                            rivalsData = fresh;
                            if (!rivalsBusy && rivalsNote.StartsWith("Can't", StringComparison.Ordinal)) rivalsNote = "";
                            Later();
                        });
                    }
                    catch (MarketError error)
                    {
                        Post(() =>
                        {
                            if (!rivalsBusy) rivalsNote = error.Message;
                            Later();
                        });
                    }
                    catch (Exception error)   // the loop must outlive a surprise, or the tab freezes until restart
                    {
                        Config.Log("rivals: " + error);
                    }
                    rivalsWake.WaitOne(TimeSpan.FromSeconds(rivalsShown ? RivalsOpenSeconds : RivalsAwaySeconds));
                }
            });
        }

        private bool HandleRivals(string type, Func<string, string> text, Dictionary<string, object> message)
        {
            if (type == "rivAdd" || type == "rivStar" || type == "rivRemove" || type == "rivPrice") rivalsNoteTab = "rivals";
            switch (type)
            {
                case "tab":
                    rivalsShown = text("value") == "rivals";
                    if (rivalsShown) rivalsWake.Set();
                    return false;   // the requests handler and the page see it too
                case "rivAdd":
                    var name = text("name").Trim();
                    if (name.Length == 0) return RivalsTold("Type a seller's username or paste their profile link.");
                    RivalChange(() => hub.AddRival(name), "Added and starred. Its first read comes within a few minutes.");
                    return true;
                case "rivStar":
                    var starId = text("id");
                    var on = text("on") == "1";
                    RivalChange(() => hub.StarRival(starId, on), on
                        ? "Starred. It is read every few minutes now, and its sales show after two reads."
                        : "Unstarred. It goes back to the hourly read.");
                    return true;
                case "rivRemove":
                    var id = text("id");
                    RivalChange(() => hub.RemoveRival(id), "Removed. It won't be added back on its own.");
                    return true;
                case "rivPrice":
                    RivalPrice(text("id"), text("price"));
                    return true;
                case "rivDraft":
                    RivalDraft(text("key"), text("name"), text("kind"), text("price"));
                    return true;
                case "rivDraftClear":
                    if (!rivalsBusy) rivalsDraft = null;
                    Later();
                    return true;
                case "rivCreate":
                    RivalCreate(text("key"), text("title"), text("description"), text("price"), text("quantity"), text("stamp"));
                    return true;
                default:
                    return false;
            }
        }

        /// <summary>
        /// One click on a suggested price. The click is the confirmation, so a big change goes out without the
        /// Offers tab's second ask; everything else (outbox, unsaved row, undo, the 429 hold) is the usual path.
        /// </summary>
        private void RivalPrice(string offerId, string text)
        {
            var row = rows.FirstOrDefault(r => r.Offer.Id == offerId);
            if (row == null)
            {
                RivalsTold("That offer isn't in your list any more. Refresh and try again.");
                return;
            }
            if (!double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var price) || price <= 0)
            {
                RivalsTold("That price can't be sent.");
                return;
            }
            price = OfferRow.Fit(price);
            if (Held(row)) return;
            StopWaiting(row, "price");
            row.NeedsConfirm = false;
            row.PriceDraft = OfferRow.FormatPrice(price);
            row.PendingPrice = price;
            if (Math.Abs(price - row.LivePrice) < 0.00001)
            {
                ResetPrice(row);
                RivalsTold($"{row.Offer.Title} is already at {OfferRow.FormatPrice(price)}.");
                return;
            }
            SendPrice(row, price);
            RivalsTold($"{row.Offer.Title}: {OfferRow.FormatPrice(row.LivePrice)} to {OfferRow.FormatPrice(price)}, sending.");
        }

        /// <summary>
        /// Fills in a new offer from your own offer of the same kind (or any item offer): its title, description
        /// and delivery promise, with the item's name and kind swapped in. Nothing is sent yet.
        /// </summary>
        private void RivalDraft(string key, string name, string kind, string price, string tab = "rivals", int quantity = 0, string inGame = null)
        {
            if (rivalsBusy) return;
            rivalsNoteTab = tab;
            if (key.Length == 0 || name.Length == 0)
            {
                RivalsTold("That item has no name yet. Wait for the next read and try again.");
                return;
            }
            var items = rows.Select(r => r.Offer)
                .Where(o => !o.IsCurrency && o.Category == "CustomItem" && o.EnvironmentValues != null && o.EnvironmentValues.Length > 1)
                .ToList();
            // A single-item offer first: copied from "x30", the new title and text would promise 30. Then the same
            // kind, then the plainest title, since an extra part such as "Full Durability" belongs to that one item.
            var from = items.Where(o => o.Title.Contains(o.EnvironmentValues.Last()) && (inGame == null || o.GameId == inGame))
                .OrderBy(o => Bundle.Size(o.Title, o.EnvironmentValues.Last()) > 1 ? 1 : 0)
                .ThenBy(o => o.EnvironmentValues[0] == kind ? 0 : 1)
                .ThenBy(o => o.Title.Count(c => c == '|'))
                .FirstOrDefault();
            var game = inGame ?? from?.GameId ?? items.FirstOrDefault()?.GameId;
            if (game == null)
            {
                RivalsTold("Add offer needs one item offer of yours to copy from. List one on Eldorado first.");
                return;
            }
            double.TryParse(price, NumberStyles.Float, CultureInfo.InvariantCulture, out var each);
            rivalsDraft = new Dictionary<string, object>
            {
                ["stamp"] = (++rivalsDraftStamp).ToString(CultureInfo.InvariantCulture),
                ["tab"] = tab,
                ["key"] = key,
                ["game"] = game,
                ["name"] = name,
                ["kind"] = kind,
                ["title"] = from == null ? $"{name} x1" : Swap(from.Title, from, name, kind),
                ["description"] = from == null ? "" : Swap(from.Description, from, name, kind),
                ["delivery"] = from != null && from.Delivery.Length > 0 ? from.Delivery : "Minute20",
                ["price"] = each > 0 ? OfferRow.FormatPrice(OfferRow.Fit(each)).TrimStart('$') : "",
                ["quantity"] = quantity > 0 ? quantity.ToString(CultureInfo.InvariantCulture) : "",
                ["market"] = "",                               // what the cheapest sellers ask, once read
                ["from"] = from?.Title ?? "",
                ["picture"] = "",                              // a small preview, as a data: address
                ["pictureNote"] = "Getting the item's picture",
            };
            rivalsPicture = null;
            rivalsNote = "";
            Later();
            FetchPicture(rivalsDraft, game, key, name);
        }

        private const double SmallestOrder = 0.05;   // Eldorado refuses an offer whose price x minimum quantity is under this
        private byte[] rivalsPicture;   // the full picture for the current draft, uploaded on Create

        /// <summary>Eldorado wants a picture with every new offer, so the form gets the item's icon as soon as it opens.</summary>
        private void FetchPicture(Dictionary<string, object> draft, string game, string key, string name)
        {
            Task.Run(() =>
            {
                try
                {
                    if (market == null) throw new MarketError("Add your Eldorado key in Settings first.");
                    var full = OfferArt.Make(market, game, key, name);
                    var preview = "data:image/png;base64," + Convert.ToBase64String(OfferArt.Shrink(full, 128));
                    Post(() =>
                    {
                        if (!ReferenceEquals(rivalsDraft, draft)) return;   // the form moved on
                        rivalsPicture = full;
                        draft["picture"] = preview;
                        draft["pictureNote"] = "";
                        Later();
                    });
                }
                catch (Exception error)
                {
                    // Every failure must reach the form: an escaped one left it on "Getting the item's picture" for good.
                    var known = error is MarketError || error is IOException || error is InvalidOperationException;
                    Config.Log($"rivals picture for {key}: {(known ? "" : error.GetType().Name + ": ")}{error.Message}");
                    var note = known ? error.Message : "Can't make the item's picture. " + error.Message;
                    Post(() =>
                    {
                        if (!ReferenceEquals(rivalsDraft, draft)) return;
                        draft["pictureNote"] = note + " Cancel and press Add offer to try again.";
                        Later();
                    });
                }
            });
        }

        /// <summary>The template's own item name and kind replaced by the new ones, name first.</summary>
        private static string Swap(string text, Offer from, string name, string kind)
        {
            if (string.IsNullOrEmpty(text)) return "";
            var oldName = from.EnvironmentValues.Last();
            var oldKind = from.EnvironmentValues[0];
            const string mark = "\u0001";
            var swapped = text.Replace(oldName, mark);
            if (kind.Length > 0 && oldKind.Length > 0 && kind != oldKind)
            {
                // "Looting Mk. 3 Augment x1" must not become "Anvil IV Augment x1": drop the old kind's
                // singular word that follows the name before the plural kind is swapped.
                var single = oldKind.EndsWith("s") ? oldKind.Substring(0, oldKind.Length - 1) : oldKind;
                swapped = swapped.Replace(mark + " " + single + " ", mark + " ");
            }
            if (kind.Length > 0 && oldKind.Length > 0) swapped = swapped.Replace(oldKind, kind);
            return swapped.Replace(mark, name);
        }

        /// <summary>The Create click on the filled-in form: one POST, never repeated, then a fresh read of your offers.</summary>
        private async void RivalCreate(string key, string title, string description, string price, string quantity, string stamp)
        {
            // Each step is logged: a Create click that did nothing once left no trace at all (2026-12-01).
            Config.Log($"rivals create: clicked for {key}");
            if (rivalsBusy)
            {
                Config.Log("rivals create: busy, ignored");
                return;
            }
            var draft = rivalsDraft;
            if (draft == null || (string)draft["stamp"] != stamp || (string)draft["key"] != key)
            {
                CreateRefused("That form is out of date. Click Add offer again.");
                return;
            }
            if (!double.TryParse(price, NumberStyles.Float, CultureInfo.InvariantCulture, out var each) || each <= 0)
            {
                CreateRefused("Type a price above zero, like 0.45.");
                return;
            }
            if (!int.TryParse(quantity, NumberStyles.None, CultureInfo.InvariantCulture, out var stock) || stock <= 0)
            {
                CreateRefused("Type how many you have, a whole number above zero.");
                return;
            }
            if (title.Trim().Length == 0)
            {
                CreateRefused("The offer needs a title.");
                return;
            }
            each = OfferRow.Fit(each);
            var least = Math.Max(1, (int)Math.Ceiling(SmallestOrder / each - 1e-9));
            if (stock < least)
            {
                CreateRefused($"Eldorado's smallest order is $0.05. At ${OfferRow.FormatPrice(each)} that takes {least} in stock, " +
                              $"so raise the price to ${OfferRow.FormatPrice(Math.Ceiling(SmallestOrder / stock * 100 - 1e-9) / 100)} or list more.");
                return;
            }
            var picture = rivalsPicture;
            if (picture == null)
            {
                CreateRefused("The picture isn't ready yet. Eldorado won't list an offer without one.");
                return;
            }
            var offer = new NewOffer
            {
                GameId = (string)draft["game"],
                EnvironmentId = key,
                Title = title.Trim(),
                Description = description ?? "",
                Delivery = (string)draft["delivery"],
                Price = each,
                Quantity = stock,
                MinQuantity = least,
            };
            rivalsBusy = true;
            rivalsNote = "Creating the offer on Eldorado";
            Later();
            try
            {
                var id = await Task.Run(() =>
                {
                    var made = "";
                    Market.OneTry(() =>
                    {
                        offer.Picture = market.UploadOfferPicture(picture);
                        made = market.CreateItemOffer(offer);
                    });
                    return made;
                });
                Config.Log($"rivals: created offer {id} for {key} at {offer.Price} x{offer.Quantity}");
                rivalsDraft = null;
                rivalsPicture = null;
                if ((string)draft["tab"] == "stock") stockMade.Add(Market.NameKey((string)draft["name"]));
                rivalsNote = $"{draft["name"]} is listed at ${OfferRow.FormatPrice(offer.Price)} with {stock} in stock. " +
                             "It shows on Offers after the next read.";
                wake.Set();
            }
            catch (MarketError error)
            {
                Config.Log("rivals create: " + error.Message);
                rivalsNote = "Eldorado didn't take it: " + error.Message;
            }
            catch (Exception error)   // an unreadable reply: say so rather than take the window down
            {
                Config.Log("rivals create failed: " + error);
                rivalsNote = "Something went wrong. Check Offers before you try again: it may have gone up. " + error.Message;
            }
            rivalsBusy = false;
            Later();
        }

        private void CreateRefused(string note)
        {
            Config.Log("rivals create: " + note);
            RivalsTold(note);
        }

        private bool RivalsTold(string note)
        {
            rivalsNote = note;
            Later();
            return true;
        }

        private async void RivalChange(Func<Dictionary<string, object>> call, string done)
        {
            if (hub == null)
            {
                RivalsTold("Opportunities need your shared server. Add it in Settings, Eldorado key.");
                return;
            }
            while (rivalsBusy) await Task.Delay(150);   // a click made while another save runs used to be dropped without a word
            rivalsBusy = true;
            rivalsNote = "Sending";
            Later();
            try
            {
                var fresh = await Task.Run(() =>
                {
                    call();
                    return hub.Rivals();
                });
                rivalsData = fresh;
                rivalsNote = done;
            }
            catch (MarketError error)
            {
                Config.Log("rivals: " + error.Message);
                rivalsNote = error.Message;
            }
            catch (Exception error)
            {
                rivalsNote = Odd("rivals", error);
            }
            rivalsBusy = false;
            Later();
        }
    }
}
