using System;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace SellerDesk
{
    /// <summary>
    /// Puts text or a picture on the clipboard in one step. WPF's Clipboard does it in two (an object first, then its data), and
    /// a dock or clipboard manager that opens the clipboard in between blocks the second: the window froze for a
    /// second on every copy. Safe to call from any thread.
    /// </summary>
    internal static class DirectClipboard
    {
        private const uint UnicodeText = 13, Dib = 8;
        private const int Tries = 100, PauseMs = 10;   // another app holds the clipboard for a moment at most

        /// <exception cref="Win32Exception">Another app kept the clipboard open. It is an ExternalException.</exception>
        public static void SetText(string text) => Write((UnicodeText, Encoding.Unicode.GetBytes((text ?? "") + "\0")));

        /// <summary>A PNG as it is, for apps that take one, and as a plain bitmap for the rest.</summary>
        /// <exception cref="Win32Exception">Another app kept the clipboard open. It is an ExternalException.</exception>
        public static void SetPicture(byte[] png)
        {
            const int fileHeader = 14;   // a .bmp file without this header is what the clipboard calls a DIB
            using (var source = new MemoryStream(png))
            using (var bmp = new MemoryStream())
            {
                var frame = BitmapFrame.Create(source, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                var encoder = new BmpBitmapEncoder();
                encoder.Frames.Add(BitmapFrame.Create(new FormatConvertedBitmap(frame, PixelFormats.Bgr24, null, 0)));
                encoder.Save(bmp);
                Write((Dib, bmp.ToArray().Skip(fileHeader).ToArray()), (RegisterClipboardFormat("PNG"), png));
            }
        }

        private static void Write(params (uint Format, byte[] Data)[] items)
        {
            for (var left = Tries; !OpenClipboard(IntPtr.Zero); left--)
            {
                var error = Marshal.GetLastWin32Error();
                if (left <= 1) throw new Win32Exception(error);
                Thread.Sleep(PauseMs);
            }
            try
            {
                if (!EmptyClipboard()) throw new Win32Exception(Marshal.GetLastWin32Error());
                foreach (var (format, data) in items) Put(format, data);
            }
            finally
            {
                CloseClipboard();
            }
        }

        private static void Put(uint format, byte[] data)
        {
            var memory = Marshal.AllocHGlobal(data.Length);
            Marshal.Copy(data, 0, memory, data.Length);
            if (SetClipboardData(format, memory) != IntPtr.Zero) return;   // Windows owns the memory now
            var error = Marshal.GetLastWin32Error();
            Marshal.FreeHGlobal(memory);
            throw new Win32Exception(error);
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr owner);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint format, IntPtr memory);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern uint RegisterClipboardFormat(string name);

        [DllImport("user32.dll")]
        private static extern bool CloseClipboard();
    }
}
