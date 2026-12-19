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
                    config.Authorize(request);
                    using (var response = request.GetResponse())
                    using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    {
                        Config.Log("connected");
                        // The first connection starts from now, so the list sent before it comes from the cache.
                        if (since == null && onHandover != null) LatestHandover(serializer);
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
                                onHandover?.Invoke((message["message"] as string) ?? "");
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

        /// <summary>The newest list the server cached (ntfy keeps a day), or nothing when the topic is empty.</summary>
        private void LatestHandover(JavaScriptSerializer serializer)
        {
            try
            {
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
                if (latest != null) onHandover(latest);
            }
            catch (Exception error)
            {
                Config.Log("hand-over list: " + error.Message);
            }
        }
    }
}
