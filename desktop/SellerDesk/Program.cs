using System;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

namespace SellerDesk
{
    /// <summary>
    /// SellerDeskSetup.exe is both installer and app. Run from anywhere, it installs itself. Run from the
    /// install folder, it opens the dashboard and starts the alarm behind it. Flags: --background (the
    /// alarm alone, used at sign-in), --dashboard, --settings, --uninstall, --updated (an install started by
    /// the in-app update, which skips the welcome),
    /// --demo [calm|critical|late|flow], --snapshot DIR.
    /// </summary>
    public static class Program
    {
        private static Mutex instance;

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SetCurrentProcessExplicitAppUserModelID(string id);

        [STAThread]
        public static void Main(string[] args)
        {
            // The taskbar keeps an app's icon by identity, so without its own it shows what Windows cached for the exe path.
            SetCurrentProcessExplicitAppUserModelID("SellerDesk.App");
            // Text the app builds ("1.5 h", "$0.42") must not turn into "1/5 h" on a Persian or "1,5 h" on a German Windows.
            CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
            Thread.CurrentThread.CurrentCulture = CultureInfo.InvariantCulture;
            Guard();
            WebHost.Prepare();
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var demo = Array.IndexOf(args, "--demo");
            var snapshot = Array.IndexOf(args, "--snapshot");

            if (snapshot >= 0 && snapshot + 1 < args.Length)
            {
                Run(window =>
                {
                    Snapshot.Write(window, args[snapshot + 1]);
                    Application.Current.Shutdown();
                });
            }
            else if (args.Length == 3 && args[0] == "--drafts")
            {
                Environment.ExitCode = Drafts.Command(args[1], System.IO.Path.GetFullPath(args[2]));
            }
            else if (demo >= 0)
            {
                Run(window => window.PlayDemo(demo + 1 < args.Length ? args[demo + 1] : "flow"));
            }
            else if (args.Contains("--dashboard"))
            {
                Dashboard();
            }
            else if (args.Contains("--uninstall"))
            {
                Installer.Uninstall();
            }
            else if (args.Contains("--settings"))
            {
                Watch(new Application());
                // The window starts reading the server while it is built, before a message loop runs. Without this the
                // answer comes back on another thread and Settings closes itself.
                SynchronizationContext.SetSynchronizationContext(new System.Windows.Threading.DispatcherSynchronizationContext());
                var before = Config.Load();
                var settings = new SettingsWindow(before);
                if (settings.ShowDialog() == true && System.IO.File.Exists(Installer.InstalledExe))
                {
                    var after = settings.Result;
                    before = before == null ? null : settings.Before;   // with the secrets, once the password was typed
                    // A dashboard holds the seller key and the shared server it started with, so a change to either restarts it.
                    var same = before != null && before.SellerId == after.SellerId && before.SellerSecret == after.SellerSecret
                        && before.HubUrl == after.HubUrl && before.HubToken == after.HubToken;
                    var hadDashboard = System.Diagnostics.Process.GetProcessesByName("SellerDesk").Any(p => p.MainWindowTitle == "SellerDesk");
                    Installer.StopOthers(keepDashboard: same);
                    Installer.StartAlarm();
                    if (!same && hadDashboard) Installer.StartDashboard();
                }
            }
            else if (!Installer.IsInstalledCopy)
            {
                Installer.Install(args.Contains("--updated"));
            }
            else if (args.Contains("--background") || args.Contains("--welcome"))
            {
                Alarm(args.Contains("--welcome"));
            }
            else
            {
                Open();
            }
        }

        /// <summary>A double-click. First run goes to the alarm, which asks for settings before anything else.</summary>
        private static void Open()
        {
            var config = Config.Load();
            if (config == null || !config.IsSetUp)
            {
                Alarm(false);
                return;
            }
            Installer.StartAlarm();   // does nothing if the alarm is already running
            Dashboard();
        }

        private static void Alarm(bool welcome)
        {
            if (!Claim(@"Local\SellerDesk")) return;
            Run(window =>
            {
                var config = Config.Load();
                if (config == null || !config.IsSetUp)
                {
                    var settings = new SettingsWindow(config);
                    if (settings.ShowDialog() != true)
                    {
                        Application.Current.Shutdown();
                        return;
                    }
                    config = settings.Result;
                    welcome = true;
                }
                // Silent still runs this process, because the market watch and the hand-over widget live in it.
                var ring = config.HasAlarms && config.Ring;
                if (config.HasAlarms) window.Listen(config);   // with ring off it shows only the hand-over widget
                else Config.ShareOrder(null, "");   // an order left from before would hang on in the dashboard
                new MarketWatch().Start();
                BuyerNotes.Start();
                if (!welcome) return;
                if (ring) window.Welcome();
                if (config.HasSellerKey) Installer.StartDashboard();
            });
        }

        /// <summary>
        /// One alarm and one dashboard per user. An update kills the old ones and starts the new ones at once, and
        /// a killed process can hold its mutex a moment longer, so the new one waits up to 15 s for it before it
        /// decides another copy is really running. It used to quit at once and leave no alarm at all.
        /// </summary>
        private static bool Claim(string name)
        {
            instance = new Mutex(true, name, out var createdNew);
            if (createdNew) return true;
            try
            {
                return instance.WaitOne(TimeSpan.FromSeconds(15));
            }
            catch (AbandonedMutexException)
            {
                return true;   // the old copy died holding it, which hands it over
            }
        }

        private static void Dashboard()
        {
            if (!Claim(@"Local\SellerDeskDashboard")) return;
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            Watch(app);
            app.Startup += (_, __) =>
            {
                var config = Config.Load();
                if (config == null || !config.HasSellerKey)
                {
                    var settings = new SettingsWindow(config, true);
                    if (settings.ShowDialog() != true)
                    {
                        app.Shutdown();
                        return;
                    }
                    config = settings.Result;
                }
                ShowDashboard(config, null);   // right after a first setup the password was just chosen, so it opens
            };
            app.Run();
        }

        /// <summary>
        /// The dashboard, locked (empty, reads nothing) until the password is typed in Settings in this process. With
        /// old set, the new window takes its place and size, and the app keeps running when old closes.
        /// </summary>
        public static void ShowDashboard(Config config, DashboardWindow old)
        {
            var window = config.IsLocked ? DashboardWindow.Locked(config) : new DashboardWindow(config, new Market(config.SellerId, config.SellerSecret));
            window.Closed += (s, e) =>
            {
                if (!window.Replaced) Application.Current.Shutdown();
            };
            if (old != null)
            {
                window.WindowStartupLocation = WindowStartupLocation.Manual;
                var bounds = old.WindowState == WindowState.Normal ? new Rect(old.Left, old.Top, old.Width, old.Height) : old.RestoreBounds;
                window.Left = bounds.Left;
                window.Top = bounds.Top;
                window.Width = bounds.Width;
                window.Height = bounds.Height;
                window.WindowState = old.WindowState == WindowState.Minimized ? WindowState.Minimized : old.WindowState;
            }
            window.Show();
            window.Start();
            if (old == null) return;
            old.Replaced = true;
            old.Close();
        }

        /// <summary>
        /// The last line of defence: an error no handler caught is logged, and on the window's thread it is
        /// swallowed, so a surprise in Eldorado's reply can't end the alarm or the dashboard.
        /// </summary>
        private static void Guard()
        {
            AppDomain.CurrentDomain.UnhandledException += (_, e) => Config.Log("crash: " + e.ExceptionObject);
            TaskScheduler.UnobservedTaskException += (_, e) =>
            {
                Config.Log("task: " + e.Exception.GetBaseException());
                e.SetObserved();
            };
        }

        private static void Watch(Application app) => app.DispatcherUnhandledException += (_, e) =>
        {
            Config.Log("unhandled: " + e.Exception);
            e.Handled = true;
        };

        private static void Run(Action<AlarmWindow> start)
        {
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            Watch(app);
            app.Startup += (_, __) => start(new AlarmWindow());
            app.Run();
        }
    }
}
