using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace SellerDesk
{
    /// <summary>
    /// Team orders: the offers whose orders also ring your team on your alert server, and the Finance person each
    /// member stands for. Your server keeps both, so every PC shows the same; this window reads and changes them.
    /// </summary>
    public partial class DashboardWindow
    {
        private const int TeamSeconds = 60;

        private Dictionary<string, object> teamData;
        private bool teamOff;            // the alert server has no teams, or your server is older than this app
        private string teamNote = "";
        private string teamNoteFor = ""; // the offer the note is about, or "" for the member list
        private bool teamBusy;
        private bool teamStarted;

        private Dictionary<string, object> TeamToWeb() => new Dictionary<string, object>
        {
            ["ready"] = teamData != null,
            ["data"] = teamData,
            ["note"] = teamNote,
            ["noteFor"] = teamNoteFor,
            ["busy"] = teamBusy,
        };

        private void StartTeam()
        {
            if (hub == null || teamStarted) return;
            teamStarted = true;
            Task.Run(() =>
            {
                while (!closing)
                {
                    try
                    {
                        var fresh = hub.Team();
                        Post(() =>
                        {
                            if (teamBusy) return;   // read before the change now being saved
                            teamData = fresh;
                            teamOff = false;
                            Later();
                        });
                    }
                    catch (MarketError error) when (error.Status == 404)
                    {
                        Post(() =>
                        {
                            teamData = null;
                            teamOff = true;
                            Later();
                        });
                    }
                    catch (MarketError error)
                    {
                        Config.Log("team: " + error.Message);
                    }
                    catch (Exception error)   // the loop must outlive a surprise
                    {
                        Config.Log("team: " + error);
                    }
                    Thread.Sleep(TimeSpan.FromSeconds(TeamSeconds));
                }
            });
        }

        private bool HandleTeam(string type, Func<string, string> text)
        {
            if (type == "teamOffer")
            {
                var offer = text("offer");
                var on = text("on") == "1";
                TeamChange(offer, () => hub.SetTeamOffer(offer, on), on ? "New orders for this offer ring your team." : "Orders for this offer ring only you.");
                return true;
            }
            if (type == "teamPerson")
            {
                var member = text("member");
                var person = text("person");
                TeamChange("", () => hub.SetTeamPerson(member, person.Length == 0 ? null : person), "Saved");
                return true;
            }
            return false;
        }

        private async void TeamChange(string offer, Func<Dictionary<string, object>> call, string done)
        {
            if (hub == null) return;
            while (teamBusy) await Task.Delay(150);   // a click made while another save runs used to be dropped without a word
            teamBusy = true;
            teamNote = "Saving";
            teamNoteFor = offer;
            Later();
            try
            {
                teamData = await Task.Run(call);
                teamNote = done;
            }
            catch (MarketError error)
            {
                Config.Log("team: " + error.Message);
                teamNote = error.Message;
            }
            catch (Exception error)
            {
                teamNote = Odd("team", error);
            }
            teamBusy = false;
            Later();
        }
    }
}
