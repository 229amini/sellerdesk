using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Media;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace SellerDesk
{
    public partial class SettingsWindow : Window
    {
        private Config existing;
        private readonly bool keysOnly;
        private readonly bool firstRun;
        private bool locked;

        /// <summary>The settings as they were when the window opened, with the secrets once the password was typed.</summary>
        public Config Before => existing;

        /// <summary>Raised once the password was typed here, so a dashboard in this process can load right away.</summary>
        public event Action Unlocked;

        /// <summary>Close (as Cancel) once the password fits, instead of showing the settings. For the dashboard's own Settings.</summary>
        public bool CloseOnUnlock { get; set; }

        /// <param name="keysOnly">Asks only for the Eldorado key, because the dashboard needs nothing else.</param>
        public SettingsWindow(Config existing, bool keysOnly = false)
        {
            this.existing = existing ?? new Config { Topic = "" };   // a shared default topic would ring for strangers' messages
            this.keysOnly = keysOnly;
            firstRun = this.existing.Topic.Length == 0 || existing == null;
            Skin.Use(this.existing.Theme);
            InitializeComponent();
            foreach (var skin in Skin.All)
            {
                var choice = new RadioButton
                {
                    Content = Look(skin),
                    Style = (Style)FindResource("Swatch"),
                    IsChecked = skin == Skin.Current,
                };
                choice.Checked += (_, __) => PickTheme(skin.Name);
                Themes.Children.Add(choice);
            }
            // Locked: only the password box, and nothing is read from the PC's secrets or the server until it fits.
            if (this.existing.HasPassword && this.existing.IsLocked)
            {
                locked = true;
                LockPart.Visibility = Visibility.Visible;
                Frame();
                SaveButton.Content = "Open";
                Loaded += (_, __) => UnlockBox.Focus();
                return;
            }
            Frame();
            Fill();
        }

        /// <summary>The whole window, the keys alone, or just the password box.</summary>
        private void Frame()
        {
            Side.Visibility = locked || keysOnly ? Visibility.Collapsed : Visibility.Visible;
            Width = locked ? 480 : keysOnly ? 660 : 860;
            Body.Height = locked ? double.NaN : 500;
        }

        /// <summary>A small picture of a look: its sidebar, a sheet with two lines of text and its button.</summary>
        private static UIElement Look(Skin skin)
        {
            Brush Paint(Color color) => new SolidColorBrush(color);
            Border Line(double width, Color color) => new Border
            {
                Width = width, Height = 5, CornerRadius = new CornerRadius(2.5), Background = Paint(color),
                HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 6),
            };
            var text = new StackPanel { Margin = new Thickness(10, 10, 10, 9) };
            text.Children.Add(Line(56, skin.Ink));
            text.Children.Add(Line(38, skin.Muted));
            text.Children.Add(new Border
            {
                Width = 34, Height = 13, CornerRadius = new CornerRadius(6.5), Background = Paint(skin.PillFace),
                HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 4, 0, 0),
            });
            var rail = new StackPanel { Width = 26, Margin = new Thickness(8, 11, 4, 0) };
            rail.Children.Add(Line(18, skin.Signal));
            rail.Children.Add(Line(18, skin.FieldLine));
            rail.Children.Add(Line(18, skin.FieldLine));
            DockPanel.SetDock(rail, Dock.Left);
            var inside = new DockPanel();
            inside.Children.Add(rail);
            inside.Children.Add(new Border { Margin = new Thickness(0, 7, 7, 7), CornerRadius = new CornerRadius(7), Background = Paint(skin.Field), Child = text });
            var look = new StackPanel();
            look.Children.Add(new Border
            {
                CornerRadius = new CornerRadius(10), Background = Paint(skin.Surface), BorderBrush = Paint(skin.FieldLine), BorderThickness = new Thickness(1), Child = inside,
            });
            look.Children.Add(new TextBlock { Text = skin.Label, Margin = new Thickness(4, 6, 0, 2) });
            return look;
        }

        private async void TryUnlock()
        {
            var password = UnlockBox.Password;
            if (password.Length == 0) return;
            SaveButton.IsEnabled = false;
            var salt = existing.PassSalt;
            var check = existing.PassCheck;
            var fits = await Task.Run(() => Vault.Unlock(password, salt, check));
            SaveButton.IsEnabled = true;
            UnlockBox.Clear();
            if (!fits)
            {
                Show("That password isn't right.");
                return;
            }
            existing = Config.Load() ?? existing;   // read again, now with the secrets
            if (CloseOnUnlock)
            {
                Unlocked?.Invoke();
                DialogResult = false;
                return;
            }
            locked = false;
            Status.Visibility = Visibility.Hidden;
            LockPart.Visibility = Visibility.Collapsed;
            SaveButton.Content = "Save";
            Frame();
            Fill();
            Unlocked?.Invoke();
        }

        private void Fill()
        {
            UrlBox.Text = this.existing.Url;
            TopicBox.Text = this.existing.Topic;
            TokenBox.Password = this.existing.Token;
            SellerIdBox.Text = this.existing.SellerId;
            SellerSecretBox.Password = this.existing.SellerSecret;
            HubUrlBox.Text = this.existing.HubUrl;
            HubTokenBox.Password = this.existing.HubToken;
            VolumeBox.Value = this.existing.Volume;
            (this.existing.Ring ? RingOn : RingOff).IsChecked = true;
            PasswordHint.Text = Config.NoPassword
                ? "Password is off on this PC (the no-password file in the SellerDesk folder). Your keys are kept with Windows' encryption for your user only."
                : existing.HasPassword
                ? "SellerDesk loads your offers, orders and server data only after it is typed here. Fill these in only to change it."
                : "Choose one. SellerDesk will load your offers, orders and server data only after it is typed here in Settings. It never leaves this PC.";
            PassFields.Visibility = Config.NoPassword ? Visibility.Collapsed : Visibility.Visible;   // nothing would use them
            if (firstRun) SaveButton.Content = "Save and start";
            Open(keysOnly ? "key" : firstRun ? "alarms" : !Config.NoPassword && !existing.HasPassword && existing.HasSellerKey ? "password" : "general");
            if (keysOnly)
            {
                AlarmPart.Visibility = Visibility.Collapsed;
            }
            else
            {
                LoadAlertSwitches();
                LoadMessages();
            }
        }

        // The kinds of alert, in the server's names. The server keeps the choice, so every PC and channel follows it.
        private static readonly (string Id, string Label)[] AlertKinds =
        {
            ("order", "New order"), ("deadline", "Deadline"), ("handover", "Hand over"), ("dispute", "Dispute"), ("boosting", "Boosting"),
            ("news", "Eldorado news"), ("connection", "Connection"), ("other", "Other events"),
        };
        private readonly Dictionary<string, ToggleButton> kindButtons = new Dictionary<string, ToggleButton>();
        private bool alertsLoaded;

        private async void LoadAlertSwitches()
        {
            foreach (var (id, label) in AlertKinds)
            {
                var button = new ToggleButton { Content = label, Style = (Style)FindResource("Choice"), Margin = new Thickness(0, 0, 8, 8) };
                kindButtons[id] = button;
                Kinds.Children.Add(button);
            }
            SetAlertsEnabled(false);
            if (!existing.HasHub)
            {
                AlertsHint.Text = "These switches live on your SellerDesk server. Fill in its address and token under Connections, then open Settings again.";
                return;
            }
            var hub = new Hub(existing.HubUrl, existing.HubToken);
            try
            {
                var reply = await Task.Run(() => hub.AlertSwitches());
                var off = reply.TryGetValue("off", out var list) && list is IEnumerable names
                    ? new HashSet<string>(names.Cast<object>().Select(n => n as string)) : new HashSet<string>();
                foreach (var pair in kindButtons) pair.Value.IsChecked = !off.Contains(pair.Key);
                var paused = reply.TryGetValue("paused", out var p) && p is bool b && b;
                (paused ? AlertsOff : AlertsOn).IsChecked = true;
                alertsLoaded = true;
                SetAlertsEnabled(true);
            }
            catch (MarketError problem)
            {
                AlertsHint.Text = "Can't read the alert switches: " + problem.Message;
            }
        }

        /// <summary>For --snapshot: the switches as if the server had answered.</summary>
        public void PreviewAlerts(bool paused, string[] off)
        {
            foreach (var pair in kindButtons) pair.Value.IsChecked = !off.Contains(pair.Key);
            (paused ? AlertsOff : AlertsOn).IsChecked = true;
            alertsLoaded = true;
            AlertsHint.Text = "What your SellerDesk server sends to your phone, chat apps and every PC. An alert server you forward to with WEBHOOK_URL still gets everything; it has its own switches.";
            SetAlertsEnabled(true);
        }

        private void SetAlertsEnabled(bool on)
        {
            AlertsSwitch.IsEnabled = on;
            Kinds.IsEnabled = on && AlertsOn.IsChecked == true;
            KindsLabel.Opacity = Kinds.IsEnabled ? 1 : 0.5;
        }

        private void AlertsChanged(object sender, RoutedEventArgs e)
        {
            if (Kinds == null) return;      // still building the window
            SetAlertsEnabled(alertsLoaded);
        }

        /// <summary>Sends the alert switches to the server. Returns an error, or null.</summary>
        private string SaveAlertSwitches(Config config)
        {
            if (!alertsLoaded || !config.HasHub) return null;
            var paused = false;
            List<string> off = null;
            Dispatcher.Invoke(() =>
            {
                paused = AlertsOff.IsChecked == true;
                off = kindButtons.Where(pair => pair.Value.IsChecked != true).Select(pair => pair.Key).ToList();
            });
            try
            {
                new Hub(config.HubUrl, config.HubToken).SetAlertSwitches(paused, off);
                return null;
            }
            catch (MarketError problem)
            {
                return "Alert switches: " + problem.Message;
            }
        }

        private bool messagesLoaded;

        private async void LoadMessages()
        {
            MessagesHint.Text = MessagesAbout;
            SetMessagesEnabled(false);
            if (!existing.HasHub)
            {
                MessagesHint.Text = "These messages are sent by your SellerDesk server. Fill in its address and token under Connections, then open Settings again.";
                return;
            }
            try
            {
                var reply = await Task.Run(() => new Hub(existing.HubUrl, existing.HubToken).Thanks());
                if (!(reply.TryGetValue("available", out var a) && a is bool available && available))
                {
                    MessagesHint.Text = "Your SellerDesk server can't write in the order chat yet: it needs the talk helper (docker compose up -d talk) and TALK_URL. See docs/configuration.md.";
                    return;
                }
                ShowMessages(reply.TryGetValue("settings", out var s) ? s as Dictionary<string, object> : null);
                if (reply.TryGetValue("problem", out var p) && p is string problem && problem.Length > 0)
                    MessagesHint.Text = "The last try failed: " + problem;
            }
            catch (MarketError problem)
            {
                MessagesHint.Text = "Can't read the message settings: " + problem.Message;
            }
        }

        private void ShowMessages(Dictionary<string, object> settings)
        {
            settings = settings ?? new Dictionary<string, object>();
            string Text(string key) => settings.TryGetValue(key, out var v) && v is string t ? t : "";
            GreetingBox.Text = Text("greeting");
            ReceivedBox.Text = Text("received");
            ConfirmBox.Text = Text("confirm");
            GreetingBackBox.Text = Text("greetingBack");
            ReceivedBackBox.Text = Text("receivedBack");
            ConfirmBackBox.Text = Text("confirmBack");
            backKnown = settings.ContainsKey("greetingBack");   // an older server has no Back texts
            GreetingBackBox.IsEnabled = ReceivedBackBox.IsEnabled = ConfirmBackBox.IsEnabled = backKnown;
            var on = settings.TryGetValue("enabled", out var e) && e is bool b && b;
            (on ? MessagesOn : MessagesOff).IsChecked = true;
            messagesLoaded = true;
            SetMessagesEnabled(true);
        }

        /// <summary>For --snapshot: the message settings as if the server had answered.</summary>
        public void PreviewMessages()
        {
            MessagesHint.Text = MessagesAbout;
            ShowMessages(new Dictionary<string, object>
            {
                ["enabled"] = true,
                ["greeting"] = "Hey!",
                ["received"] = "Thanks a ton for the order \U0001F64C Hope to see you again!",
                ["confirm"] = "Your order's all set \U0001F64C If everything looks good, a quick click on \"Received\" would help us a lot. Thanks!",
                ["greetingBack"] = "Oh hi again!",
                ["receivedBack"] = "Glad to see you back, my friend \U0001F64C Thanks for ordering again!",
                ["confirmBack"] = "All done on your order \U0001F64C When you get a sec, a click on \"Received\" would be great. Thanks again!",
            });
        }

        private bool backKnown;

        private const string MessagesAbout = "Your server writes these in the order chat: a thank-you when the buyer clicks Received, and a reminder when an order still waits for that an hour after you deliver. A buyer with several orders in an hour gets each message once. An empty text under Ordered before uses the first-order one.";

        private void SetMessagesEnabled(bool on)
        {
            MessagesSwitch.IsEnabled = on;
            MessageTexts.IsEnabled = on && MessagesOn.IsChecked == true;
            MessageTexts.Opacity = MessageTexts.IsEnabled ? 1 : 0.5;
        }

        private void MessagesChanged(object sender, RoutedEventArgs e)
        {
            if (MessageTexts == null) return;      // still building the window
            SetMessagesEnabled(messagesLoaded);
        }

        /// <summary>Sends the message settings to the server. Returns an error, or null.</summary>
        private string SaveMessages(Config config)
        {
            if (!messagesLoaded || !config.HasHub) return null;
            Dictionary<string, object> settings = null;
            Dispatcher.Invoke(() =>
            {
                settings = new Dictionary<string, object>
                {
                    ["enabled"] = MessagesOn.IsChecked == true,
                    ["greeting"] = GreetingBox.Text.Trim(),
                    ["received"] = ReceivedBox.Text.Trim(),
                    ["confirm"] = ConfirmBox.Text.Trim(),
                };
                if (backKnown)
                {
                    settings["greetingBack"] = GreetingBackBox.Text.Trim();
                    settings["receivedBack"] = ReceivedBackBox.Text.Trim();
                    settings["confirmBack"] = ConfirmBackBox.Text.Trim();
                }
            });
            try
            {
                new Hub(config.HubUrl, config.HubToken).SaveThanks(settings);
                return null;
            }
            catch (MarketError problem)
            {
                Dispatcher.Invoke(() => Open("messages"));
                return "Messages: " + problem.Message;
            }
        }

        public void Open(string part)
        {
            var section = part == "alarms" ? AlarmPart : part == "password" ? PassPart : part == "key" ? KeyPart : null;
            (section != null ? ConnectTab : part == "sound" ? SoundTab : part == "alerts" ? AlertsTab
                : part == "messages" ? MessagesTab : GeneralTab).IsChecked = true;
            // Once the part has its size: a section further down comes into view.
            if (section != null && section != KeyPart) Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(section.BringIntoView));
        }

        private void PartChanged(object sender, RoutedEventArgs e)
        {
            foreach (var (tab, part) in new (RadioButton, UIElement)[] { (GeneralTab, GeneralPart), (SoundTab, SoundPart),
                (AlertsTab, AlertsPart), (MessagesTab, MessagesPart), (ConnectTab, ConnectPart) })
                part.Visibility = tab.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
            Body.ScrollToTop();
        }

        /// <summary>A theme needs no connection test, so it saves at once and an open dashboard follows it.</summary>
        private void PickTheme(string name)
        {
            Skin.Use(name);
            KeepTheme(name);
        }

        private static void KeepTheme(string name)
        {
            var saved = Config.Load();
            if (saved == null) return;
            saved.Theme = name;
            saved.Save();
        }

        private void VolumeChanged(object sender, RoutedPropertyChangedEventArgs<double> e) =>
            VolumeText.Text = (int)e.NewValue + "%";

        /// <summary>Plays the critical alarm, the loudest sound the app makes.</summary>
        private void TestSound(object sender, RoutedEventArgs e)
        {
            using (var player = new SoundPlayer(Sounds.Load("alarm.wav", (int)VolumeBox.Value))) player.Play();
        }

        public Config Result { get; private set; }

        private void Drag(object sender, MouseButtonEventArgs e)
        {
            if (e.ButtonState == MouseButtonState.Pressed) DragMove();
        }

        private async void Save(object sender, RoutedEventArgs e)
        {
            if (locked)
            {
                TryUnlock();
                return;
            }
            var config = new Config
            {
                Url = UrlBox.Text.Trim().TrimEnd('/'),
                Topic = TopicBox.Text.Trim(),
                Token = TokenBox.Password.Trim(),
                Sound = existing.Sound,
                Volume = (int)VolumeBox.Value,
                Ring = RingOff.IsChecked != true,
                Theme = Skin.Current.Name,
                SellerId = SellerIdBox.Text.Trim(),
                SellerSecret = SellerSecretBox.Password.Trim(),
                HubUrl = HubUrlBox.Text.Trim().TrimEnd('/'),
                HubToken = HubTokenBox.Password.Trim(),
                Zoom = existing.Zoom,
                PassSalt = existing.PassSalt,
                PassCheck = existing.PassCheck,
                SealedSeller = existing.SealedSeller,
                SealedHub = existing.SealedHub,
            };
            var password = Config.NoPassword ? "" : NewPassBox.Password;
            if (password.Length > 0 || (!Config.NoPassword && !existing.HasPassword && (config.HasSellerKey || config.HasHub)))
            {
                string wrong = password.Length < 6 ? (password.Length == 0 ? "Choose a password first." : "Make the password at least 6 characters.")
                    : password != RepeatPassBox.Password ? "The two passwords don't match." : null;
                if (wrong != null)
                {
                    Open("password");
                    Show(wrong);
                    return;
                }
            }
            if (!keysOnly && !config.IsSetUp)
            {
                Open("alarms");
                Show("Enter a topic for alarms, or an Eldorado key for the dashboard.");
                return;
            }
            if (!keysOnly && config.HasAlarms && !Regex.IsMatch(config.Topic, "^[-_A-Za-z0-9]{1,64}$"))
            {
                Open("alarms");
                Show("A topic is one word: letters, numbers, - or _. For example: eldorado-7f3kq9x2mz");
                return;
            }
            if (keysOnly && !config.HasSellerKey)
            {
                Show("Enter both the client ID and the client secret.");
                return;
            }
            SaveButton.IsEnabled = false;
            Show("Testing the connection", false);
            var error = await Task.Run(() => Test(config));
            SaveButton.IsEnabled = true;
            if (error != null)
            {
                Show(error);
                return;
            }
            if (password.Length > 0)
            {
                SaveButton.IsEnabled = false;
                await Task.Run(() => config.SetPassword(password));
                SaveButton.IsEnabled = true;
                NewPassBox.Clear();
                RepeatPassBox.Clear();
            }
            config.Save();
            Result = config;
            DialogResult = true;
        }

        private string Test(Config config)
        {
            var error = keysOnly || !config.HasAlarms ? null : config.TestConnection();
            if (error == null && config.HasHub)
            {
                try
                {
                    new Hub(config.HubUrl, config.HubToken).Ledger();
                }
                catch (MarketError problem)
                {
                    return "Shared server: " + problem.Message;
                }
            }
            if (error == null && !keysOnly) error = SaveAlertSwitches(config);
            if (error == null && !keysOnly) error = SaveMessages(config);
            if (error != null || !config.HasSellerKey) return error;
            try
            {
                new Market(config.SellerId, config.SellerSecret).Offers();
                return null;
            }
            catch (MarketError problem)
            {
                return problem.Message;
            }
        }

        private void Show(string text, bool wrong = true)
        {
            Status.Text = text;
            Status.SetResourceReference(ForegroundProperty, wrong ? "SkinError" : "SkinMuted");
            Status.Visibility = Visibility.Visible;
        }

        private void Cancel(object sender, RoutedEventArgs e)
        {
            PickTheme(existing.Theme);
            DialogResult = false;
        }
    }
}
