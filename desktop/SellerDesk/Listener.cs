using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace SellerDesk
{
    /// <summary>
    /// Streams the alarm, ack and hand-over topics forever and resumes from the last message after a drop. The
    /// hand-over topic carries the server's whole list each time, so only the newest one matters.
    /// </summary>
    public sealed class Listener
    {
        private readonly Config config;
        private readonly Action<Alarm> onAlarm;
        private readonly Action<string> onAnswered;
        private readonly Action<string> onHandover;
        private readonly object listLock = new object();
        private bool listStreamed;   // the stream brought a list, so a slower read of the cache is older
        private int reading;

        public Listener(Config config, Action<Alarm> onAlarm, Action<string> onAnswered, Action<string> onHandover = null)
        {
            this.config = config;
            this.onAlarm = onAlarm;
            this.onAnswered = onAnswered;
            this.onHandover = onHandover;
        }

        public void Start() => new Thread(Run) { IsBackground = true, Name = "ntfy" }.Start();

        private void Run()
        {
            var serializer = new JavaScriptSerializer();
            string since = null;
            while (true)
            {
                try
                {
                    var topics = $"{config.Topic},{config.AckTopic}" + (onHandover == null ? "" : "," + config.HandoverTopic);
                    var url = $"{config.Url}/{topics}/json" + (since == null ? "" : "?since=" + since);
                    var request = (HttpWebRequest)WebRequest.Create(url);
                    request.Timeout = 30000;
                    request.ReadWriteTimeout = 120000;  // ntfy sends a keepalive about every 45 s
                    // This answer never ends. .NET keeps two connections per server and queues the next request
                    // behind a busy one, so in the shared group the hand-over list could wait here until it timed out.
                    request.ConnectionGroupName = "stream";
                    request.Pipelined = false;
                    config.Authorize(request);
                    using (var response = request.GetResponse())
                    using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    {
                        Config.Log("connected");
                        // The first connection starts from now, so the list sent before it comes from the cache.
                        if (since == null && onHandover != null) ReadCachedList();
                        string line;
                        while ((line = reader.ReadLine()) != null)
                        {
                            var message = serializer.Deserialize<Dictionary<string, object>>(line);
                            if (!message.TryGetValue("event", out var kind) || (string)kind != "message") continue;
                            since = (string)message["id"];
                            var topic = (string)message["topic"];
                            if (topic == config.AckTopic)
                                onAnswered(((message["message"] as string) ?? "").Trim());
                            else if (topic == config.HandoverTopic)
                                Streamed((message["message"] as string) ?? "");
                            else if (Alarm.From(message, config.AckTopic) is Alarm alarm)
                                onAlarm(alarm);
                        }
                    }
                }
                catch (Exception error)
                {
                    Config.Log("stream error: " + error.Message);
                    Thread.Sleep(5000);
                }
            }
        }

        private void Streamed(string list)
        {
            lock (listLock)
            {
                listStreamed = true;
                onHandover?.Invoke(list);
            }
        }

        /// <summary>
        /// Reads the cached list beside the stream, so a slow answer never holds an alarm back, and tries again until
        /// it works: the server sends an unchanged list only once an hour, and the widget stays hidden without one.
        /// </summary>
        private void ReadCachedList()
        {
            if (Interlocked.Exchange(ref reading, 1) == 1) return;
            new Thread(() =>
            {
                try
                {
                    for (var wait = 2; !TryCachedList(); wait = Math.Min(wait * 2, 60)) Thread.Sleep(wait * 1000);
                }
                finally
                {
                    Interlocked.Exchange(ref reading, 0);
                }
            }) { IsBackground = true, Name = "hand-over list" }.Start();
        }

        /// <summary>The newest list the server cached (ntfy keeps a day), or nothing when the topic is empty.</summary>
        private bool TryCachedList()
        {
            lock (listLock) if (listStreamed) return true;
            try
            {
                var serializer = new JavaScriptSerializer();
                var request = WebRequest.Create($"{config.Url}/{config.HandoverTopic}/json?poll=1&since=all");
                request.Timeout = 20000;
                config.Authorize(request);
                string latest = null;
                using (var response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null)
                    {
                        var message = serializer.Deserialize<Dictionary<string, object>>(line);
                        if (message.TryGetValue("event", out var kind) && (string)kind == "message")
                            latest = message["message"] as string;
                    }
                }
                lock (listLock) if (latest != null && !listStreamed) onHandover(latest);
                return true;
            }
            catch (Exception error)
            {
                Config.Log("hand-over list: " + error.Message);
                return false;
            }
        }
    }
}
