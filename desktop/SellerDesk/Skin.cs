using System.Linq;
using System.Windows;
using System.Windows.Media;

namespace SellerDesk
{
    /// <summary>
    /// The chosen theme, for the windows drawn in WPF. The dashboard draws its own in Web\style.css, so a
    /// colour change here usually belongs there too. Each theme is a value set, never a separate window.
    /// </summary>
    public sealed class Skin
    {
        public static readonly Skin Dark = new Skin
        {
            Name = "dark", Label = "Dark",
            IslandTop = Hex("#0C3B42"), IslandBottom = Hex("#184C53"), IslandInk = Hex("#ECF4F3"), IslandMuted = Hex("#A4C5C8"),
            Calm = Hex("#8AE2E7"), Hurry = Hex("#F9C46E"), Critical = Hex("#FFAFC8"), Soft = true,
            Room = Hex("#7A1743"), LateRoom = Hex("#4F0E2B"), RoomEdge = Hex("#062B32"), Beam = Hex("#8AE2E7"), Pulse = Hex("#FFAFC8"),
            ClockTop = Hex("#FFFFFF"), ClockBottom = Hex("#ECF4F3"), ClockGlow = Hex("#FF8FB3"), ClockGlowOpacity = 0.5, ClockHot = Hex("#FFFFFF"),
            RoomInk = Hex("#FFFFFF"), RoomMuted = Hex("#F8DCE6"), Vignette = 0.6, Grain = 0,
            PillFace = Hex("#FFCB3D"), PillInk = Hex("#2B2105"), GhostInk = Hex("#FFFFFF"), GhostFace = Hex("#14FFFFFF"), GhostLine = Hex("#59FFFFFF"),
            Corner = 8, Surface = Hex("#062B32"), SurfaceLine = Hex("#265860"), Field = Hex("#0C3B42"), FieldLine = Hex("#588A91"),
            Ink = Hex("#ECF4F3"), Muted = Hex("#A4C5C8"), Label2 = Hex("#CFE2E4"), Signal = Hex("#0B7A82"), SignalInk = Hex("#FFFFFF"),
            Quiet = Hex("#184C53"), Error = Hex("#FFA984"),
        };

        // The critical room stays pale here, so the dandelion pill and the ink ghost button keep their contrast.
        public static readonly Skin Light = new Skin
        {
            Name = "light", Label = "Light",
            IslandTop = Hex("#FFFFFF"), IslandBottom = Hex("#E6F3F4"), IslandInk = Hex("#0F2B30"), IslandMuted = Hex("#466266"),
            Calm = Hex("#00656F"), Hurry = Hex("#8C5007"), Critical = Hex("#C31F63"), Soft = false,
            Room = Hex("#FFE3EC"), LateRoom = Hex("#FBCFDD"), RoomEdge = Hex("#F2B5C9"), Beam = Hex("#C31F63"), Pulse = Hex("#C31F63"),
            ClockTop = Hex("#C31F63"), ClockBottom = Hex("#C31F63"), ClockGlow = Hex("#C31F63"), ClockGlowOpacity = 0, ClockHot = Hex("#7A1540"),
            RoomInk = Hex("#0F2B30"), RoomMuted = Hex("#6A2A44"), Vignette = 0.1, Grain = 0,
            PillFace = Hex("#FFC62E"), PillInk = Hex("#2B2105"), GhostInk = Hex("#0F2B30"), GhostFace = Hex("#00000000"), GhostLine = Hex("#0F2B30"),
            Corner = 8, Surface = Hex("#E3F2F3"), SurfaceLine = Hex("#D3E3E4"), Field = Hex("#FFFFFF"), FieldLine = Hex("#709498"),
            Ink = Hex("#0F2B30"), Muted = Hex("#466266"), Label2 = Hex("#2B464B"), Signal = Hex("#006871"), SignalInk = Hex("#FFFFFF"),
            Quiet = Hex("#E6F3F4"), Error = Hex("#AD3118"),
        };

        public static readonly Skin[] All = { Dark, Light };

        public static Skin Current { get; private set; } = Dark;

        public string Name, Label;
        public Color IslandTop, IslandBottom, IslandInk, IslandMuted, Calm, Hurry, Critical;
        public Color? Halo;      // the light under the island, when it can't be the stage colour
        public bool Soft;        // false: flat, so no glow on the lamp or the clock
        public Color Room, LateRoom, RoomEdge, Beam, Pulse, ClockTop, ClockBottom, ClockGlow, ClockHot, RoomInk, RoomMuted;
        public double ClockGlowOpacity, Vignette, Grain, Corner;
        public Color PillFace, PillInk, GhostInk, GhostFace, GhostLine;
        public Color Surface, SurfaceLine, Field, FieldLine, Ink, Muted, Label2, Signal, SignalInk, Quiet, Error;

        public Color Accent(Stage stage) => stage == Stage.Calm ? Calm : stage == Stage.Hurry ? Hurry : Critical;

        public Color Lamp(Stage stage) => Halo ?? Accent(stage);

        /// <summary>Picks up a theme changed from the dashboard or Settings since this window last drew.</summary>
        public static void Reload() => Use(Config.Load()?.Theme);

        public static void Use(string name)
        {
            Current = All.FirstOrDefault(s => s.Name == name) ?? Dark;
            var resources = Application.Current?.Resources;
            if (resources == null) return;
            var skin = Current;
            resources["SkinPillFace"] = Brush(skin.PillFace);
            resources["SkinPillInk"] = Brush(skin.PillInk);
            resources["SkinGhostInk"] = Brush(skin.GhostInk);
            resources["SkinGhostFace"] = Brush(skin.GhostFace);
            resources["SkinGhostLine"] = Brush(skin.GhostLine);
            resources["SkinCorner"] = new CornerRadius(skin.Corner);
            resources["SkinSurface"] = Brush(skin.Surface);
            resources["SkinSurfaceLine"] = Brush(skin.SurfaceLine);
            resources["SkinField"] = Brush(skin.Field);
            resources["SkinFieldLine"] = Brush(skin.FieldLine);
            resources["SkinInk"] = Brush(skin.Ink);
            resources["SkinMuted"] = Brush(skin.Muted);
            resources["SkinLabel"] = Brush(skin.Label2);
            resources["SkinSignal"] = Brush(skin.Signal);
            resources["SkinSignalInk"] = Brush(skin.SignalInk);
            resources["SkinQuiet"] = Brush(skin.Quiet);
            resources["SkinError"] = Brush(skin.Error);
        }

        private static Color Hex(string text) => (Color)ColorConverter.ConvertFromString(text);

        private static SolidColorBrush Brush(Color color)
        {
            var brush = new SolidColorBrush(color);
            brush.Freeze();
            return brush;
        }
    }
}
