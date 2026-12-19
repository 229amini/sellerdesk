using System;
using System.Security.Cryptography;
using System.Text;

namespace SellerDesk
{
    /// <summary>
    /// The password lock. The seller secret and the server token are sealed with a key made from your password,
    /// so until the password is typed in Settings this process can't read them and the dashboard loads nothing.
    /// The key lives in this process's memory only: closing the app, or the dashboard's idle lock, forgets it.
    /// Sealed text is AES-256-CBC with an HMAC-SHA256 over it, wrapped in Windows' own encryption for this user.
    /// </summary>
    public static class Vault
    {
        private const int Rounds = 200000;
        private static readonly byte[] CheckLabel = Encoding.UTF8.GetBytes("sellerdesk password check");
        private static byte[] cipherKey, macKey;
        private static string openCheck;   // which password the key belongs to, so a password changed elsewhere reads as locked
        private static readonly object gate = new object();

        public static bool IsOpen
        {
            get { lock (gate) return cipherKey != null; }
        }

        /// <summary>Open, and with the key of the password whose check value this is.</summary>
        public static bool IsOpenFor(string check)
        {
            lock (gate) return cipherKey != null && openCheck == check;
        }

        /// <summary>A new salt and check value for this password; the vault is open with it afterwards.</summary>
        public static (string Salt, string Check) Create(string password)
        {
            var salt = new byte[16];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(salt);
            var (cipher, mac) = Derive(password, salt);
            var check = Convert.ToBase64String(Check(mac));
            Keep(cipher, mac, check);
            return (Convert.ToBase64String(salt), check);
        }

        /// <summary>Opens the vault when the password fits. Takes a fraction of a second on purpose.</summary>
        public static bool Unlock(string password, string salt, string check)
        {
            byte[] saltBytes, expected;
            try
            {
                saltBytes = Convert.FromBase64String(salt);
                expected = Convert.FromBase64String(check);
            }
            catch (FormatException)
            {
                return false;
            }
            var (cipher, mac) = Derive(password, saltBytes);
            if (!Same(Check(mac), expected)) return false;
            Keep(cipher, mac, check);
            return true;
        }

        public static void Close()
        {
            lock (gate)
            {
                if (cipherKey != null) Array.Clear(cipherKey, 0, cipherKey.Length);
                if (macKey != null) Array.Clear(macKey, 0, macKey.Length);
                cipherKey = macKey = null;
                openCheck = null;
            }
        }

        public static string Seal(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            byte[] cipher, mac;
            lock (gate)
            {
                if (cipherKey == null) throw new InvalidOperationException("The vault is locked.");
                cipher = (byte[])cipherKey.Clone();
                mac = (byte[])macKey.Clone();
            }
            using (var aes = Aes.Create())
            {
                aes.Key = cipher;
                aes.GenerateIV();
                byte[] body;
                using (var encryptor = aes.CreateEncryptor()) body = Transform(encryptor, Encoding.UTF8.GetBytes(text));
                var sealedBytes = Join(aes.IV, body);
                using (var hmac = new HMACSHA256(mac)) sealedBytes = Join(sealedBytes, hmac.ComputeHash(sealedBytes));
                return Convert.ToBase64String(ProtectedData.Protect(sealedBytes, null, DataProtectionScope.CurrentUser));
            }
        }

        /// <summary>The text, or empty while locked or when the sealed copy doesn't fit this password.</summary>
        public static string Open(string sealedText)
        {
            if (string.IsNullOrEmpty(sealedText)) return "";
            byte[] cipher, mac;
            lock (gate)
            {
                if (cipherKey == null) return "";
                cipher = (byte[])cipherKey.Clone();
                mac = (byte[])macKey.Clone();
            }
            try
            {
                var all = ProtectedData.Unprotect(Convert.FromBase64String(sealedText), null, DataProtectionScope.CurrentUser);
                if (all.Length < 16 + 16 + 32) return "";
                var signed = new byte[all.Length - 32];
                var tag = new byte[32];
                Buffer.BlockCopy(all, 0, signed, 0, signed.Length);
                Buffer.BlockCopy(all, signed.Length, tag, 0, 32);
                using (var hmac = new HMACSHA256(mac)) if (!Same(hmac.ComputeHash(signed), tag)) return "";
                using (var aes = Aes.Create())
                {
                    aes.Key = cipher;
                    var iv = new byte[16];
                    Buffer.BlockCopy(signed, 0, iv, 0, 16);
                    aes.IV = iv;
                    var body = new byte[signed.Length - 16];
                    Buffer.BlockCopy(signed, 16, body, 0, body.Length);
                    using (var decryptor = aes.CreateDecryptor()) return Encoding.UTF8.GetString(Transform(decryptor, body));
                }
            }
            catch (Exception error) when (error is CryptographicException || error is FormatException)
            {
                return "";
            }
        }

        private static (byte[] Cipher, byte[] Mac) Derive(string password, byte[] salt)
        {
            using (var kdf = new Rfc2898DeriveBytes(Encoding.UTF8.GetBytes(password ?? ""), salt, Rounds, HashAlgorithmName.SHA256))
                return (kdf.GetBytes(32), kdf.GetBytes(32));
        }

        private static byte[] Check(byte[] mac)
        {
            using (var hmac = new HMACSHA256(mac)) return hmac.ComputeHash(CheckLabel);
        }

        private static void Keep(byte[] cipher, byte[] mac, string check)
        {
            lock (gate)
            {
                Close();
                cipherKey = cipher;
                macKey = mac;
                openCheck = check;
            }
        }

        private static byte[] Transform(ICryptoTransform transform, byte[] input) =>
            transform.TransformFinalBlock(input, 0, input.Length);

        private static byte[] Join(byte[] a, byte[] b)
        {
            var all = new byte[a.Length + b.Length];
            Buffer.BlockCopy(a, 0, all, 0, a.Length);
            Buffer.BlockCopy(b, 0, all, a.Length, b.Length);
            return all;
        }

        private static bool Same(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            var diff = 0;
            for (var i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }
    }
}
