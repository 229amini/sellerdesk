using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// Orders, Hand over: orders you marked Delivered on Eldorado but haven't given in the game yet. The list
    /// lives on your shared server, which rings when one waits too long, so Done on one PC clears every PC.
    /// </summary>
    public partial class DashboardWindow
    {
        private Dictionary<string, object> handover;
        private string handoverNote = "";
        private readonly HashSet<string> handoverSending = new HashSet<string>();

        private Dictionary<string, object> HandoverToWeb() => handover == null ? null : new Dictionary<string, object>
        {
            ["list"] = handover,
            ["note"] = handoverNote,
            ["sending"] = new List<string>(handoverSending),
        };

        /// <summary>Runs on the market thread every pass.</summary>
        private void ReadHandover()
        {
            if (hub == null) return;
            try
            {
                var fresh = hub.Handover();
                Post(() =>
                {
                    handover = fresh;
                    handoverRead = true;
                    if (handoverNote.StartsWith("Can't", StringComparison.Ordinal)) handoverNote = "";
                    Later();
                });
            }
            catch (MarketError error)
            {
                // A server from before hand over answers 404: no list, no section.
                Post(() =>
                {
                    if (error.Status == 404)
                    {
                        handover = null;
                        handoverRead = true;
                    }
                    else handoverNote = "Can't read the hand-over list: " + error.Message;
                    Later();
                });
            }
        }

        private bool HandleHandover(string type, Func<string, string> text)
        {
            if (type != "handoverDone") return false;
            var id = text("id");
            if (hub == null || id.Length == 0 || !handoverSending.Add(id)) return true;
            Later();
            DoneSend(id);
            return true;
        }

        private async void DoneSend(string id)
        {
            try
            {
                var fresh = await Task.Run(() => hub.HandoverDone(id));
                handover = fresh;
                handoverNote = "";
            }
            catch (MarketError error)
            {
                Config.Log("hand over: " + error.Message);
                handoverNote = error.Status == 404 ? "" : "Can't save Done: " + error.Message;
                if (error.Status == 404) wake.Set();   // already gone (Done elsewhere, or Received): read again
            }
            catch (Exception error)
            {
                handoverNote = Odd("hand over", error);
            }
            finally
            {
                handoverSending.Remove(id);
                Later();
            }
        }
    }
}
