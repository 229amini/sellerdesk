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
        // "dark" keeps its old name because every saved config says so.
        public static readonly Skin Dark = Night("dark", "Charcoal", ground: "#1C1C1F", sheet: "#28282C", raised: "#35353A", line: "#3F3F45", edge: "#83838C",
            ink: "#F3F2EF", muted: "#B5B4B9", signal: "#4D5562", glow: "#A9CBE6", accent: "#FFB52E", accentInk: "#2A1C02", error: "#FFA08C");
        public static readonly Skin Midnight = Night("midnight", "Midnight", ground: "#10131F", sheet: "#1B2034", raised: "#272E47", line: "#303853", edge: "#707CA3",
            ink: "#EEF1FB", muted: "#A6B0CF", signal: "#3F4C80", glow: "#B9C6FF", accent: "#CDF25A", accentInk: "#1C2503", error: "#FFA08C");
        public static readonly Skin Plum = Night("plum", "Plum", ground: "#1B1520", sheet: "#2A2132", raised: "#3A2F45", line: "#443850", edge: "#8B7A99",
            ink: "#F6F0F7", muted: "#BFB0C8", signal: "#6B4A80", glow: "#E2C1F5", accent: "#FFAB7D", accentInk: "#33160A", error: "#FF9A9A");
        public static readonly Skin Graphite = Night("graphite", "Graphite", ground: "#1B1C20", sheet: "#27282E", raised: "#33343C", line: "#3E4049", edge: "#7E8190",
            ink: "#F1F1F4", muted: "#B1B3BE", signal: "#474A78", glow: "#B7BAFF", accent: "#6266EE", accentInk: "#FFFFFF", error: "#FFA08C");
        public static readonly Skin Petrol = Night("petrol", "Petrol", ground: "#062B32", sheet: "#0C3B42", raised: "#184C53", line: "#265860", edge: "#588A91",
            ink: "#ECF4F3", muted: "#A4C5C8", signal: "#0B7A82", glow: "#8AE2E7", accent: "#FFCB3D", accentInk: "#2B2105", error: "#FFA984");

        // The critical room stays pale here, so the accent pill and the ink ghost button keep their contrast.
        public static readonly Skin Light = new Skin
        {
            Name = "light", Label = "Light",
            IslandTop = Hex("#FFFFFF"), IslandBottom = Hex("#F0EEEA"), IslandInk = Hex("#232220"), IslandMuted = Hex("#5D5A55"),
            Calm = Hex("#285A80"), Hurry = Hex("#855006"), Critical = Hex("#C31F63"), Soft = false,
            Room = Hex("#FFE3EC"), LateRoom = Hex("#FBCFDD"), RoomEdge = Hex("#F2B5C9"), Beam = Hex("#C31F63"), Pulse = Hex("#C31F63"),
            ClockTop = Hex("#C31F63"), ClockBottom = Hex("#C31F63"), ClockGlow = Hex("#C31F63"), ClockGlowOpacity = 0, ClockHot = Hex("#7A1540"),
            RoomInk = Hex("#232220"), RoomMuted = Hex("#6A2A44"), Vignette = 0.1, Grain = 0,
            PillFace = Hex("#FFB52E"), PillInk = Hex("#2A1C02"), GhostInk = Hex("#232220"), GhostFace = Hex("#00000000"), GhostLine = Hex("#232220"),
            Corner = 8, Surface = Hex("#F1F0ED"), SurfaceLine = Hex("#DDDAD3"), Field = Hex("#FFFFFF"), FieldLine = Hex("#85817A"),
            Ink = Hex("#232220"), Muted = Hex("#5D5A55"), Label2 = Hex("#45423D"), Signal = Hex("#3F5A72"), SignalInk = Hex("#FFFFFF"),
            Quiet = Hex("#E6E4DF"), Error = Hex("#AD3118"),
        };

        /// <summary>A dark look from its few own colours. The alarm room is the same in all of them: it must never pass for calm.</summary>
        private static Skin Night(string name, string label, string ground, string sheet, string raised, string line, string edge,
            string ink, string muted, string signal, string glow, string accent, string accentInk, string error) => new Skin
        {
            Name = name, Label = label,
            IslandTop = Hex(sheet), IslandBottom = Hex(raised), IslandInk = Hex(ink), IslandMuted = Hex(muted),
            Calm = Hex(glow), Hurry = Hex("#F9C46E"), Critical = Hex("#FFAFC8"), Soft = true,
            Room = Hex("#7A1743"), LateRoom = Hex("#4F0E2B"), RoomEdge = Hex(ground), Beam = Hex(glow), Pulse = Hex("#FFAFC8"),
            ClockTop = Hex("#FFFFFF"), ClockBottom = Hex(ink), ClockGlow = Hex("#FF8FB3"), ClockGlowOpacity = 0.5, ClockHot = Hex("#FFFFFF"),
            RoomInk = Hex("#FFFFFF"), RoomMuted = Hex("#F8DCE6"), Vignette = 0.6, Grain = 0,
            PillFace = Hex(accent), PillInk = Hex(accentInk), GhostInk = Hex("#FFFFFF"), GhostFace = Hex("#14FFFFFF"), GhostLine = Hex("#59FFFFFF"),
            Corner = 8, Surface = Hex(ground), SurfaceLine = Hex(line), Field = Hex(sheet), FieldLine = Hex(edge),
            Ink = Hex(ink), Muted = Hex(muted), Label2 = Hex(ink), Signal = Hex(signal), SignalInk = Hex("#FFFFFF"),
            Quiet = Hex(raised), Error = Hex(error),
        };

        public static readonly Skin[] All = { Dark, Midnight, Plum, Graphite, Petrol, Light };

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
