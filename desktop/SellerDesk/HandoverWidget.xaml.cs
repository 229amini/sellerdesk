using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Path = System.Windows.Shapes.Path;

namespace SellerDesk
{
    /// <summary>One order waiting to be handed over in the game, as the server's hand-over topic sends it.</summary>
    public sealed class HandoverOrder
    {
        public string Id = "", Title = "", Picture = "", From = "";   // From: which game account gives it, "From Main 3"
        public string BuyerId = "";   // the buyer's game ID: from the order form, else from the chat
        public string ChatId = "";    // another one the buyer wrote in the chat
        public int Quantity = 1;
        public double Delivered;   // Unix seconds
    }

    /// <summary>
    /// The hand-over list on top of every window, alive in the alarm process, so it shows with the dashboard
    /// closed or locked. It opens while an order you marked Delivered waits for the trade in the game, and closes
    /// when the last one is ticked. A tick publishes "done-" + id to the ack topic, which the server takes as Done.
    /// Past the hand-over minutes a row turns red instead of the Windows reminder popping up.
    /// </summary>
    public partial class HandoverWidget : Window
    {
        private const string Pictures = "https://assetsdelivery.eldorado.gg/v7/_offers-v2_/";
        private const double PendingSeconds = 180;   // a tick the server hasn't confirmed by then comes back
        private static readonly string PlacePath = System.IO.Path.Combine(Config.Home, "widget.json");
        private static readonly Dictionary<string, ImageSource> pictureCache = new Dictionary<string, ImageSource>();

        private readonly Func<string, bool> publish;
        private readonly Dictionary<string, double> pending = new Dictionary<string, double>();
        private readonly DispatcherTimer ticker = new DispatcherTimer { Interval = TimeSpan.FromSeconds(15) };
        private List<HandoverOrder> orders = new List<HandoverOrder>();
        private int minutes = 10, more;
        private string linkBase = "https://www.eldorado.gg";
        private bool folded, placed;
        private bool exitWhenEmpty;

        /// <param name="publish">Sends an ack-topic message; true when it went out.</param>
        public HandoverWidget(Func<string, bool> publish)
        {
            InitializeComponent();
            this.publish = publish;
            ticker.Tick += (_, __) => Refresh();
            Head.MouseLeftButtonDown += Drag;
            SizeChanged += (_, __) => Place();
            SourceInitialized += (_, __) => KeepOutOfAltTab();
            LoadPlace();
        }

        // ---------- input ----------

        /// <summary>Takes the server's newest list (JSON from the hand-over topic). Runs on the window's thread.</summary>
        public void Update(string json)
        {
            try
            {
                var raw = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
                minutes = raw.TryGetValue("minutes", out var m) ? Convert.ToInt32(m, CultureInfo.InvariantCulture) : 10;
                more = raw.TryGetValue("more", out var n) ? Convert.ToInt32(n, CultureInfo.InvariantCulture) : 0;
                if (raw.TryGetValue("base", out var b) && b is string text && text.StartsWith("https://", StringComparison.Ordinal))
                    linkBase = text.TrimEnd('/');
                var fresh = new List<HandoverOrder>();
                foreach (var entry in raw.TryGetValue("orders", out var list) && list is IEnumerable items ? items : new object[0])
                {
                    if (!(entry is Dictionary<string, object> row)) continue;
                    fresh.Add(new HandoverOrder
                    {
                        Id = Str(row, "i"),
                        Title = Str(row, "t"),
                        Picture = Str(row, "p"),
                        From = Str(row, "f"),
                        BuyerId = Str(row, "b"),
                        ChatId = Str(row, "c"),
                        Quantity = row.TryGetValue("q", out var q) ? Convert.ToInt32(q, CultureInfo.InvariantCulture) : 1,
                        Delivered = row.TryGetValue("d", out var d) ? Convert.ToDouble(d, CultureInfo.InvariantCulture) : Alarm.Now,
                    });
                }
                orders = fresh.Where(o => o.Id.Length > 0).ToList();
                // Gone from the server's list: the tick arrived (or the buyer clicked Received).
                foreach (var id in pending.Keys.Where(id => orders.All(o => o.Id != id)).ToList()) pending.Remove(id);
            }
            catch (Exception error)
            {
                Config.Log("hand-over list: " + error.Message);
                return;
            }
            Refresh();
        }

        /// <summary>--demo handover: a sample list; ticks only take rows away, and the last one ends the demo.</summary>
        public void PlayDemo()
        {
            exitWhenEmpty = true;
            orders = Sample();
            Refresh();
        }

        public static List<HandoverOrder> Sample() => new List<HandoverOrder>
        {
            new HandoverOrder { Id = "demo-1", Title = "Wasp Driver x1 | ARC Raiders Materials | Fast Delivery", Quantity = 4, Delivered = Alarm.Now - 14 * 60, From = "From Main 4", BuyerId = "Sample#1234" },
            new HandoverOrder { Id = "demo-2", Title = "Pneumatic Actuator x1 | ARC Raiders Materials | Fast Delivery", Quantity = 3, Delivered = Alarm.Now - 5 * 60, From = "From Alt 2 + Farm 1", BuyerId = "Sample#1234", ChatId = "Sample#1243" },
            new HandoverOrder { Id = "demo-3", Title = "Custom Request | 100 herbals | PC", Quantity = 1, Delivered = Alarm.Now - 60 },
        };

        private void Tick(HandoverOrder order, Border tick)
        {
            if (pending.ContainsKey(order.Id)) return;
            pending[order.Id] = Alarm.Now;
            Check(tick, true);
            // A beat with the tick visible, then the row goes; the server's next list confirms it.
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(450) };
            timer.Tick += (_, __) =>
            {
                timer.Stop();
                Refresh();
            };
            timer.Start();
            if (exitWhenEmpty) return;
            var id = order.Id;
            Task.Run(() => publish("done-" + id)).ContinueWith(sent =>
            {
                if (sent.Result) return;
                pending.Remove(id);   // not sent: the row comes back so the tick can be tried again
                Refresh();
            }, TaskScheduler.FromCurrentSynchronizationContext());
        }

        private void OpenOrder(HandoverOrder order)
        {
            if (exitWhenEmpty) return;
            try
            {
                DashboardWindow.OpenLink(linkBase + "/order/" + Uri.EscapeDataString(order.Id));
            }
            catch (Exception error)
            {
                Config.Log("open link: " + error.Message);
            }
        }

        /// <summary>Right-click on a row: the order's page, and the buyer's game ID when they gave one.</summary>
        private ContextMenu RowMenu(HandoverOrder order, Skin skin)
        {
            var menu = new ContextMenu
            {
                Template = (ControlTemplate)FindResource("RowMenu"), HasDropShadow = false, FontFamily = FontFamily, FontSize = 13,
                Background = Brush(skin.Surface), BorderBrush = Brush(skin.SurfaceLine), Foreground = Brush(skin.Ink),
            };
            void Add(string text, Action act)
            {
                var item = new MenuItem
                {
                    Header = new TextBlock { Text = text }, Template = (ControlTemplate)FindResource("RowMenuItem"),
                    Background = Brush(skin.Quiet), Foreground = Brush(skin.Ink), Cursor = Cursors.Hand,
                };
                item.Click += (_, __) => act();
                menu.Items.Add(item);
            }
            Add("Open the order on Eldorado", () => OpenOrder(order));
            if (order.ChatId.Length > 0)
            {
                Add("Copy ID from the order form: " + order.BuyerId, () => CopyId(order.BuyerId));
                Add("Copy ID from the chat: " + order.ChatId, () => CopyId(order.ChatId));
            }
            else if (order.BuyerId.Length > 0) Add("Copy buyer's ID: " + order.BuyerId, () => CopyId(order.BuyerId));

            // This window never becomes the active one, so Windows doesn't tell the menu about a click in another app.
            var watch = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(50) };
            watch.Tick += (_, __) => { if (MousePressed() && !menu.IsMouseOver) menu.IsOpen = false; };
            menu.Opened += (_, __) => { MousePressed(); watch.Start(); };
            menu.Closed += (_, __) => watch.Stop();
            return menu;
        }

        private static void CopyId(string id) => Task.Run(() =>   // the widget never waits for another app's clipboard
        {
            try
            {
                DirectClipboard.SetText(id);
            }
            catch (ExternalException error)   // another app holds the clipboard
            {
                Config.Log("copy the buyer's ID: " + error.Message);
            }
        });

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int key);

        /// <summary>A left or right press now, or since the last call.</summary>
        private static bool MousePressed()
        {
            int left = GetAsyncKeyState(1), right = GetAsyncKeyState(2);
            return left != 0 || right != 0;
        }

        private void Fold(object sender, RoutedEventArgs e)
        {
            folded = !folded;
            SavePlace();
            Refresh();
        }

        // ---------- drawing ----------

        private List<HandoverOrder> Shown()
        {
            var now = Alarm.Now;
            foreach (var id in pending.Where(p => now - p.Value > PendingSeconds).Select(p => p.Key).ToList()) pending.Remove(id);
            return orders.Where(o => !pending.ContainsKey(o.Id)).OrderBy(o => o.Delivered).ToList();
        }

        private bool IsLate(HandoverOrder order) => minutes > 0 && Alarm.Now >= order.Delivered + minutes * 60;

        private void Refresh()
        {
            var shown = Shown();
            if (shown.Count == 0)
            {
                ticker.Stop();
                Hide();
                if (exitWhenEmpty) Application.Current.Shutdown();
                return;
            }
            if (!IsVisible) Skin.Reload();
            Paint(shown);
            if (!IsVisible)
            {
                Show();
                Place();
            }
            ticker.Start();
        }

        private void Paint(List<HandoverOrder> shown)
        {
            var skin = Skin.Current;
            Card.Background = Brush(skin.Surface);
            Card.BorderBrush = Brush(skin.SurfaceLine);
            Body.BorderBrush = Brush(skin.SurfaceLine);
            HeadTitle.Foreground = Brush(skin.Ink);
            CountFace.Background = Brush(skin.Signal);
            Count.Foreground = Brush(skin.SignalInk);
            Count.Text = (shown.Count + more).ToString(CultureInfo.InvariantCulture);
            var late = shown.Count(IsLate);
            Overdue.Text = late > 0 ? $"{late} overdue" : "";
            Overdue.Foreground = Brush(skin.Critical);
            FoldButton.Foreground = Brush(skin.Muted);
            FoldButton.Tag = folded ? "folded" : null;
            FoldButton.ToolTip = folded ? "Show the list" : "Fold";
            Body.Visibility = folded ? Visibility.Collapsed : Visibility.Visible;

            Rows.Children.Clear();
            foreach (var order in shown) Rows.Children.Add(Row(order, skin));
            More.Text = $"{more} more in SellerDesk";
            More.Foreground = Brush(skin.Muted);
            More.Visibility = more > 0 ? Visibility.Visible : Visibility.Collapsed;
        }

        private FrameworkElement Row(HandoverOrder order, Skin skin)
        {
            var late = IsLate(order);
            var (name, detail) = Split(order.Title);
            var waited = Math.Max(0, (int)((Alarm.Now - order.Delivered) / 60));
            var row = new Grid { Margin = new Thickness(6, 2, 6, 2), Background = Brushes.Transparent };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var face = new Border
            {
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(8, 7, 8, 7),
                Background = late ? Brush(Color.FromArgb(0x26, skin.Critical.R, skin.Critical.G, skin.Critical.B)) : Brushes.Transparent,
                BorderThickness = new Thickness(late ? 1 : 0),
                BorderBrush = Brush(Color.FromArgb(0x66, skin.Critical.R, skin.Critical.G, skin.Critical.B)),
                Child = row,
                ContextMenu = RowMenu(order, skin),
            };

            // The offer's picture, over a tile with the first letter while it loads (or when there is none).
            var tile = new Grid { Width = 40, Height = 40, Cursor = Cursors.Hand, ToolTip = "Open the order on Eldorado" };
            tile.Children.Add(new Border
            {
                CornerRadius = new CornerRadius(8),
                Background = Brush(skin.Quiet),
                Child = new TextBlock
                {
                    Text = name.Length > 0 ? name.Substring(0, 1).ToUpperInvariant() : "?",
                    FontSize = 16, FontWeight = FontWeights.Bold, Foreground = Brush(skin.Muted),
                    HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                },
            });
            var picture = PictureFor(order.Picture);
            if (picture != null)
                tile.Children.Add(new Border { CornerRadius = new CornerRadius(8), Background = new ImageBrush(picture) { Stretch = Stretch.UniformToFill } });
            tile.MouseLeftButtonUp += (_, __) => OpenOrder(order);
            row.Children.Add(tile);

            var words = new StackPanel { Margin = new Thickness(10, 0, 8, 0), VerticalAlignment = VerticalAlignment.Center, ToolTip = order.Title };
            var title = new TextBlock { FontSize = 13, FontWeight = FontWeights.SemiBold, Foreground = Brush(skin.Ink), TextTrimming = TextTrimming.CharacterEllipsis };
            title.Inlines.Add(new System.Windows.Documents.Run(name));
            if (detail.Length > 0) title.Inlines.Add(new System.Windows.Documents.Run("  " + detail) { FontWeight = FontWeights.Normal, Foreground = Brush(skin.Muted) });
            words.Children.Add(title);
            var line = new TextBlock { FontSize = 12, Margin = new Thickness(0, 2, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis };
            line.Inlines.Add(new System.Windows.Documents.Run("×" + order.Quantity) { FontWeight = FontWeights.Bold, Foreground = Brush(skin.Ink) });
            var when = waited < 1 ? "just now" : $"{waited} min ago";
            line.Inlines.Add(new System.Windows.Documents.Run("  ·  " + (late ? $"{when}, overdue" : when))
            {
                Foreground = Brush(late ? skin.Critical : skin.Muted),
                FontWeight = late ? FontWeights.SemiBold : FontWeights.Normal,
            });
            words.Children.Add(line);
            if (order.From.Length > 0)
                words.Children.Add(new TextBlock
                {
                    Text = order.From, FontSize = 12, Margin = new Thickness(0, 2, 0, 0), TextTrimming = TextTrimming.CharacterEllipsis,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = Brush(order.From.StartsWith("Short", StringComparison.Ordinal) ? skin.Critical : skin.Ink),
                });
            Grid.SetColumn(words, 1);
            row.Children.Add(words);

            var tick = TickButton(skin);
            tick.MouseLeftButtonUp += (_, __) => Tick(order, tick);
            Grid.SetColumn(tick, 2);
            row.Children.Add(tick);
            return face;
        }

        /// <summary>A round box; ticked, it fills with the signal colour and shows a check.</summary>
        private static Border TickButton(Skin skin)
        {
            var check = new Path
            {
                Data = Geometry.Parse("M0,5 L4,9 L12,0"),
                Stroke = Brush(skin.SignalInk), StrokeThickness = 2.2,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round,
                HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                Visibility = Visibility.Collapsed,
            };
            var box = new Border
            {
                Width = 30, Height = 30, CornerRadius = new CornerRadius(15), BorderThickness = new Thickness(2),
                BorderBrush = Brush(skin.Muted), Background = Brushes.Transparent, Cursor = Cursors.Hand,
                ToolTip = "Handed over", VerticalAlignment = VerticalAlignment.Center, Child = check,
            };
            box.MouseEnter += (_, __) => { if (check.Visibility != Visibility.Visible) box.BorderBrush = Brush(skin.Signal); };
            box.MouseLeave += (_, __) => { if (check.Visibility != Visibility.Visible) box.BorderBrush = Brush(skin.Muted); };
            return box;
        }

        private static void Check(Border box, bool on)
        {
            var skin = Skin.Current;
            box.Background = on ? Brush(skin.Signal) : Brushes.Transparent;
            box.BorderBrush = Brush(on ? skin.Signal : skin.Muted);
            if (box.Child is Path check) check.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
        }

        /// <summary>
        /// "Wasp Driver x1 | ARC Raiders Materials | Fast Delivery" -> just the item. A request order
        /// ("Custom Request | 100 herbals | PC") shows what the buyer asked for, with the next part in grey.
        /// </summary>
        public static (string Name, string Detail) Split(string title)
        {
            var parts = (title ?? "").Split(new[] { " | " }, StringSplitOptions.RemoveEmptyEntries).Select(p => p.Trim()).ToList();
            if (parts.Count == 0) return ("Order", "");
            if (parts.Count > 1 && parts[0].IndexOf("Request", StringComparison.OrdinalIgnoreCase) >= 0)
                return (parts[1], parts.Count > 2 ? parts[2] : "");
            return (parts[0], "");
        }

        private static ImageSource PictureFor(string file)
        {
            if (string.IsNullOrEmpty(file)) return null;
            if (pictureCache.TryGetValue(file, out var known)) return known;
            try
            {
                var image = new BitmapImage();
                image.BeginInit();
                image.UriSource = new Uri(Pictures + Uri.EscapeDataString(file));
                image.DecodePixelWidth = 80;
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.EndInit();
                pictureCache[file] = image;
                return image;
            }
            catch (Exception error)
            {
                Config.Log("hand-over picture: " + error.Message);
                return pictureCache[file] = null;
            }
        }

        private static SolidColorBrush Brush(Color color)
        {
            var brush = new SolidColorBrush(color);
            brush.Freeze();
            return brush;
        }

        private static string Str(Dictionary<string, object> map, string key) =>
            map.TryGetValue(key, out var value) ? value as string ?? "" : "";

        // ---------- place on screen ----------

        private void Drag(object sender, MouseButtonEventArgs e)
        {
            if (e.OriginalSource is DependencyObject source && IsInside(source, FoldButton)) return;
            try
            {
                DragMove();
            }
            catch (InvalidOperationException)
            {
                return;   // the button was already up
            }
            placed = true;
            Place();
            SavePlace();
        }

        private static bool IsInside(DependencyObject node, DependencyObject parent)
        {
            for (; node != null; node = node is Visual || node is System.Windows.Media.Media3D.Visual3D ? VisualTreeHelper.GetParent(node) : LogicalTreeHelper.GetParent(node))
                if (node == parent) return true;
            return false;
        }

        /// <summary>
        /// Unmoved, it sits in the bottom-right corner above the taskbar and grows upwards. Moved, it stays where it
        /// was put, pushed back inside the screen when it grows past an edge or the screens changed.
        /// </summary>
        private void Place()
        {
            if (!IsVisible) return;
            var area = SystemParameters.WorkArea;
            if (!placed)
            {
                Left = area.Right - ActualWidth;
                Top = area.Bottom - ActualHeight;
                return;
            }
            var screen = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop,
                SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
            Left = Math.Max(screen.Left, Math.Min(Left, screen.Right - ActualWidth));
            Top = Math.Max(screen.Top, Math.Min(Top, screen.Bottom - ActualHeight));
        }

        private void LoadPlace()
        {
            try
            {
                if (!File.Exists(PlacePath)) return;
                var raw = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(PlacePath));
                folded = raw.TryGetValue("folded", out var f) && f is bool fold && fold;
                if (raw.TryGetValue("left", out var l) && raw.TryGetValue("top", out var t) && l != null && t != null)
                {
                    Left = Convert.ToDouble(l, CultureInfo.InvariantCulture);
                    Top = Convert.ToDouble(t, CultureInfo.InvariantCulture);
                    placed = true;
                }
            }
            catch (Exception error)
            {
                Config.Log("widget place: " + error.Message);
            }
        }

        private void SavePlace()
        {
            if (exitWhenEmpty) return;
            try
            {
                Directory.CreateDirectory(Config.Home);
                var values = new Dictionary<string, object> { ["folded"] = folded };
                if (placed)
                {
                    values["left"] = Left;
                    values["top"] = Top;
                }
                Config.WriteWhole(PlacePath, new JavaScriptSerializer().Serialize(values));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                Config.Log("widget place: " + error.Message);
            }
        }

        /// <summary>Lays the card out with a sample list without showing it, for --snapshot.</summary>
        public FrameworkElement Preview(List<HandoverOrder> sample, bool fold = false, HandoverOrder menuOf = null)
        {
            orders = sample;
            folded = fold;
            Paint(Shown());
            var root = (FrameworkElement)Content;
            if (menuOf != null)
            {
                var menu = RowMenu(menuOf, Skin.Current);
                root = menu;
            }
            root.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            root.Arrange(new Rect(root.DesiredSize));
            root.UpdateLayout();
            return root;
        }

        // ---------- window flags ----------

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        private static extern IntPtr GetWindowLong(IntPtr hwnd, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
        private static extern IntPtr SetWindowLong(IntPtr hwnd, int index, IntPtr value);

        /// <summary>Out of Alt+Tab and never takes the keyboard from the game or the chat you are typing in.</summary>
        private void KeepOutOfAltTab()
        {
            const int ExStyle = -20, ToolWindow = 0x80, NoActivate = 0x08000000;
            var hwnd = new WindowInteropHelper(this).Handle;
            var style = GetWindowLong(hwnd, ExStyle).ToInt64();
            SetWindowLong(hwnd, ExStyle, new IntPtr(style | ToolWindow | NoActivate));
        }
    }
}
