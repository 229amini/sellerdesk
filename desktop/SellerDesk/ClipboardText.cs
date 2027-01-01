using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

namespace SellerDesk
{
    /// <summary>
    /// Puts text on the clipboard in one step. WPF's Clipboard does it in two (an object first, then its data), and
    /// a dock or clipboard manager that opens the clipboard in between blocks the second: the window froze for a
    /// second on every copy. Safe to call from any thread.
    /// </summary>
    internal static class ClipboardText
    {
        private const uint UnicodeText = 13;
        private const int Tries = 100, PauseMs = 10;   // another app holds the clipboard for a moment at most

        /// <exception cref="Win32Exception">Another app kept the clipboard open. It is an ExternalException.</exception>
        public static void Set(string text)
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
                var memory = Marshal.StringToHGlobalUni(text ?? "");
                if (SetClipboardData(UnicodeText, memory) != IntPtr.Zero) return;   // Windows owns the memory now
                var error = Marshal.GetLastWin32Error();
                Marshal.FreeHGlobal(memory);
                throw new Win32Exception(error);
            }
            finally
            {
                CloseClipboard();
            }
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr owner);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint format, IntPtr memory);

        [DllImport("user32.dll")]
        private static extern bool CloseClipboard();
    }
}
