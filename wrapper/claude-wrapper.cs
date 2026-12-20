// Switcher for Claude Code: the pin wrapper for Windows.
//
// Claude Code starts each chat through `claudeCode.claudeProcessWrapper` when
// that setting is on, as
//     claude-wrapper.exe <real claude> <claude's arguments...>
// The switcher turns it on while something is pinned or the list has a live
// line (chats that follow the live account in pockets). This finds the
// chat's id in the arguments (--resume=<id> or --session-id=<id>, or the
// two-part forms) and the folder it starts in, and looks both up in the pins
// file named by CLAUDESWITCHER_PINS:
//     pass<TAB>account<TAB>expiresAtMs<TAB>file
//     login<TAB>account<TAB>expiresAtMs<TAB>dir
//     live<TAB>account
//     chat<TAB>id<TAB>account        folder<TAB>folder<TAB>account
// The chat's own pin wins, then the deepest pinned folder. A pinned chat is
// started on that account's pinning login: CLAUDE_SECURESTORAGE_CONFIG_DIR
// points at <pins folder>\pinning\<account>, which moves only where Claude
// Code keeps its login (settings, skills and history stay in ~/.claude).
// The login must last at least another hour, or the chat could stop mid-way;
// otherwise, and for every chat that isn't pinned, it starts exactly as
// Claude Code asked (the active account). CLAUDE_CONFIG_DIR is never touched.
//
// Pockets (first choice): when the account has a pass (its login without the
// refresh token, pinning\.passes\<account>.json, written by the switcher) that
// lasts another 15 minutes, the chat gets a pocket of its own,
// pinning\.pockets\<pid>, holding a copy of the pass as .credentials.json,
// and its record pinning\.pockets\<pid>.json ({"v":1,"account":...}), and
// starts with CLAUDE_SECURESTORAGE_CONFIG_DIR at the pocket. The switcher
// moves the chat by writing another account's pass into the pocket, and keeps
// it signed in by writing each new pass. The pocket and its record are removed
// when the chat ends (only under pinning\.pockets), unless a sign-in inside the
// chat left a full login there (a refresh token): the switcher copies that out
// and removes the pocket itself. If anything about the
// pocket fails, or there is no usable pass, the chat starts the older way
// below (a seat, else the account's folder), and without a pinning login
// either, as Claude Code asked.
//
// Following pockets: a chat no pin names, when the list has a live line (the
// active account) and that account's own pass lasts another 15 minutes, gets a
// pocket the same way, with "follow":true in its record and its note: the
// switcher writes the live account's pass into it at each switch. No seat, no
// pinning folder and no settings file for such a chat: if the pocket fails, it
// starts as Claude Code asked. Never when the environment already chooses a
// login (CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_SECURESTORAGE_CONFIG_DIR or
// CLAUDE_CONFIG_DIR set and not empty): then it starts as asked too.
//
// Typed in a terminal (VS Code's terminals run `claude` through this), claude
// writes to the console itself, so it sees a terminal; Ctrl+C is left to it.
//
// While a pinned chat runs, pinning\.inuse\<pid>.json says so, so the switcher
// knows which logins are in use; it's deleted when the chat ends.
//
// Seats: the chat is started through a seat of its own, pinning\.seats\<pid>,
// a junction to the account's folder, and the marker names it ("seat"). The
// switcher moves the running chat to another account by pointing the seat at
// that account's folder (Claude Code reads its login again when it changes).
// The seat is removed, as a link only, when the chat ends. If anything about
// the seat fails, the chat starts on the account's folder itself, as before.
//
// `claude-wrapper.exe --switcher-seat-point <seat> <account folder>` points an
// existing seat at another account's folder in place (one call that replaces
// the junction's target, so the seat never stops existing; removing and making
// it again would leave a moment in which a chat reads "Not logged in"). Only a
// junction in pinning\.seats, and only at a folder in that same pinning folder.
//
// The real claude reads the chat's input directly (it inherits this process's
// input), and its output is passed through byte for byte. It's placed in a
// job object that dies with this process, so stopping a chat never leaves its
// claude running.
//
// `claude-wrapper.exe --switcher-selftest` prints "claudeswitcher-wrapper ok
// <version>" and starts nothing.
//
// Build (from PowerShell, not Git Bash):
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /optimize /target:exe /out:claude-wrapper.exe claude-wrapper.cs
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Wrapper {
  const string Version = "1.11.2";
  static readonly Regex Id = new Regex("^[A-Za-z0-9-]{8,64}$");
  // The same names the switcher allows (lib/store.js validName).
  static readonly Regex Account = new Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$");
  static readonly Regex Digits = new Regex("^[0-9]{1,16}$");
  // Start on the active account when the pinning login ends within this.
  const long MarginMs = 60L * 60 * 1000;
  // A pass is used only while it lasts this much longer.
  const long PassMarginMs = 15L * 60 * 1000;

  // Quote one argument the way the C runtime reads a command line back.
  static string Quote(string s) {
    if (s.Length > 0 && s.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return s;
    var b = new StringBuilder("\"");
    int slashes = 0;
    foreach (char c in s) {
      if (c == '\\') { slashes++; continue; }
      if (c == '"') { b.Append('\\', slashes * 2 + 1); b.Append('"'); slashes = 0; continue; }
      b.Append('\\', slashes); slashes = 0; b.Append(c);
    }
    b.Append('\\', slashes * 2); b.Append('"');
    return b.ToString();
  }

  static string SessionId(string[] a) {
    string sid = null;
    for (int i = 1; i < a.Length; i++) {
      if ((a[i] == "--resume" || a[i] == "--session-id") && i + 1 < a.Length) sid = a[i + 1];
      else if (a[i].StartsWith("--resume=")) sid = a[i].Substring(9);
      else if (a[i].StartsWith("--session-id=")) sid = a[i].Substring(13);
    }
    return sid != null && Id.IsMatch(sid) ? sid : null;
  }

  static bool HasSettings(string[] a) {
    for (int i = 1; i < a.Length; i++) if (a[i] == "--settings" || a[i].StartsWith("--settings=")) return true;
    return false;
  }

  static string Norm(string p) {
    if (string.IsNullOrEmpty(p)) return "";
    return p.Replace('/', '\\').TrimEnd('\\').ToLowerInvariant();
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern uint GetFullPathName(string name, uint len, StringBuilder buf, IntPtr filePart);

  // A path made whole as Windows makes it (. and .., / for \), its names kept as written. This build's
  // Path.GetFullPath and Path.GetDirectoryName also write out 8.3 short names (C:\Users\JOHNSM~1 becomes
  // C:\Users\John Smith), so a Switcher folder named by its short name was read here under another name than the one
  // the switcher writes in pins.tsv and reads in the in-use notes and the seats.
  static string Whole(string p) {
    var b = new StringBuilder(1024);
    uint n = GetFullPathName(p, (uint)b.Capacity, b, IntPtr.Zero);
    if (n >= b.Capacity) { b = new StringBuilder((int)n + 1); n = GetFullPathName(p, (uint)b.Capacity, b, IntPtr.Zero); }
    if (n == 0 || n >= b.Capacity) throw new IOException("can't read the path " + p);
    return b.ToString();
  }

  // The folder a path is in, its names as written (Path.GetDirectoryName without the short names written out), or
  // null for a drive's or a share's root.
  static string Parent(string p) {
    string t = Whole(p).TrimEnd('\\');
    int i = t.LastIndexOf('\\');
    if (i <= 0) return null;
    string d = t.Substring(0, i);
    if (d.Length == 2 && d[1] == ':') return d + "\\";
    if (d.StartsWith(@"\\") && d.IndexOf('\\', 2) < 0) return null;
    return d;
  }

  // Whether two paths name one folder: as written, or with their short names written out on both sides.
  static bool Same(string a, string b) {
    if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
    if (Norm(a) == Norm(b)) return true;
    try { return Norm(Path.GetFullPath(a)) == Norm(Path.GetFullPath(b)); } catch { return false; }
  }

  static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

  class Pinning { public string Name, Dir, Root, PassFile; public bool Follow; }

  // Whether the environment already chooses a login: then no chat gets a following pocket.
  static bool EnvChooses() {
    foreach (var k in new[] { "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CLAUDE_CONFIG_DIR" })
      if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable(k))) return true;
    return false;
  }

  // The pinning login this chat should start on (or, with Follow, the live account's pass for a following pocket), or
  // null for the active account as Claude Code asked.
  static Pinning Find(string sid, string cwd) {
    string pins = Environment.GetEnvironmentVariable("CLAUDESWITCHER_PINS");
    if (string.IsNullOrEmpty(pins) || !File.Exists(pins)) return null;
    try {
      string root = Parent(pins);
      string[] lines = File.ReadAllLines(pins);
      string chatHit = null, folderHit = null, liveHit = null;
      int folderLen = -1;
      string c = Norm(cwd);
      // The switcher keys a folder pin by its real path (links, subst and mapped drives resolved): the folder is
      // compared both as Claude Code started in it and resolved.
      string cr = Norm(RealPath(cwd));
      foreach (var line in lines) {
        var p = line.Split('\t');
        if (p.Length == 2 && p[0] == "live" && liveHit == null) liveHit = p[1];
        if (p.Length != 3) continue;
        if (p[0] == "chat" && sid != null && p[1] == sid) chatHit = p[2];
        if (p[0] == "folder") {
          string f = Norm(p[1]);
          bool under = (c == f || c.StartsWith(f + "\\")) || (cr.Length > 0 && (cr == f || cr.StartsWith(f + "\\")));
          if (f.Length > 0 && under && f.Length > folderLen) { folderHit = p[2]; folderLen = f.Length; }
        }
      }
      string account = chatHit ?? folderHit;
      // No pin names it: a following pocket on the live account, unless the environment chooses a login.
      bool follow = account == null && liveHit != null && !EnvChooses();
      if (follow) account = liveHit;
      if (account == null || !Account.IsMatch(account)) return null;
      string pinning = Path.Combine(root, "pinning");
      string expected = Path.Combine(pinning, account);
      string expectedPass = Path.Combine(Path.Combine(pinning, ".passes"), account + ".json");
      var r = new Pinning();
      r.Name = account; r.Root = root; r.Follow = follow;
      foreach (var line in lines) {
        var p = line.Split('\t');
        if (p.Length != 4 || p[1] != account) continue;
        long expiresAt;
        if (!Digits.IsMatch(p[2]) || !long.TryParse(p[2], out expiresAt)) continue;
        // Only the account's own pass file, or its own folder, in the switcher's pinning folder.
        if (p[0] == "pass" && r.PassFile == null && expiresAt > NowMs() + PassMarginMs && p[3].Length > 0 && Norm(p[3]) == Norm(expectedPass)) r.PassFile = p[3];
        if (p[0] == "login" && !follow && r.Dir == null && expiresAt > NowMs() + MarginMs && p[3].Length > 0 && Norm(p[3]) == Norm(expected)) r.Dir = p[3];
      }
      return r.PassFile != null || r.Dir != null ? r : null;
    } catch { return null; }
  }

  static string Json(string s) {
    if (s == null) return "null";
    var b = new StringBuilder("\"");
    foreach (char ch in s) {
      if (ch == '"') b.Append("\\\"");
      else if (ch == '\\') b.Append("\\\\");
      else if (ch < 0x20) b.Append("\\u").Append(((int)ch).ToString("x4"));
      else b.Append(ch);
    }
    return b.Append('"').ToString();
  }

  // Says "this pid is a chat on <account>'s pinning login". Best effort: a
  // chat must never fail to start because of it.
  static string WriteMarker(Pinning pin, string sid, string cwd, string seat, string pocket) {
    try {
      string dir = Path.Combine(Path.Combine(pin.Root, "pinning"), ".inuse");
      Directory.CreateDirectory(dir);
      int pid = Process.GetCurrentProcess().Id;
      string file = Path.Combine(dir, pid + ".json");
      string tmp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
      string json = "{\"v\":1,\"name\":" + Json(pin.Name) + ",\"pid\":" + pid + ",\"sessionId\":" + Json(sid) +
        ",\"cwd\":" + Json(cwd) + ",\"startedAt\":" + NowMs() + (seat != null ? ",\"seat\":" + Json(seat) : "") +
        (pocket != null ? ",\"pocket\":" + Json(pocket) : "") + (pin.Follow ? ",\"follow\":true" : "") + "}\n";
      File.WriteAllText(tmp, json, new UTF8Encoding(false));
      if (File.Exists(file)) File.Delete(file);
      File.Move(tmp, file);
      return file;
    } catch { return null; }
  }

  // The account's own Remote Control and Artifacts choices, when it has a
  // settings file that looks like a JSON object. Never when Claude Code
  // already passes --settings: a second one would replace its own.
  static string SettingsFile(Pinning pin, string[] a) {
    try {
      if (HasSettings(a)) return null;
      string f = Path.Combine(Path.Combine(pin.Root, "pinning"), pin.Name + ".settings.json");
      if (!File.Exists(f) || new FileInfo(f).Length > 65536) return null;
      string t = File.ReadAllText(f).Trim().TrimStart('\uFEFF').Trim();
      return t.StartsWith("{") && t.EndsWith("}") ? f : null;
    } catch { return null; }
  }

  static void Pump(Stream from, Stream to) {
    var buf = new byte[65536];
    try {
      int n;
      while ((n = from.Read(buf, 0, buf.Length)) > 0) { to.Write(buf, 0, n); to.Flush(); }
    } catch { }
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass, SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IoCounters { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public BasicLimits Basic;
    public IoCounters Io;
    public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr h, out uint mode);

  // Whether a standard handle (-11 output, -12 error) is a console: claude typed in a terminal.
  static bool IsConsole(int which) {
    try { uint mode; IntPtr h = GetStdHandle(which); return h != IntPtr.Zero && h != new IntPtr(-1) && GetConsoleMode(h, out mode); } catch { return false; }
  }
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int cls, ref ExtendedLimits info, int len);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

  // The claude this starts dies when this process does, however it ends.
  static void TieToThis(Process child) {
    try {
      IntPtr job = CreateJobObject(IntPtr.Zero, null);
      if (job == IntPtr.Zero) return;
      var info = new ExtendedLimits();
      info.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      if (SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(ExtendedLimits))))
        AssignProcessToJobObject(job, child.Handle);
    } catch { }
  }

  static void Remove(string file) {
    if (file == null) return;
    try { File.Delete(file); } catch { }
  }

  // ---------------------------------------------------------------- pockets

  static void WriteAtomic(string file, string text) {
    string tmp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
    File.WriteAllText(tmp, text, new UTF8Encoding(false));
    for (int i = 0; ; i++) {
      try { if (File.Exists(file)) File.Delete(file); File.Move(tmp, file); return; }
      catch (IOException) { if (i >= 40) { try { File.Delete(tmp); } catch { } throw; } Thread.Sleep(25); }
      catch (UnauthorizedAccessException) { if (i >= 40) { try { File.Delete(tmp); } catch { } throw; } Thread.Sleep(25); }
    }
  }

  // Whether a pocket holds a full login (a sign-in inside its chat left a refresh token there) or MCP servers' sign-ins
  // (an mcpOAuth section): never removed here, the switcher copies them out first (the MCP ones into the shared login)
  // and removes the pocket itself once its chat has ended. One that can't be read counts.
  static bool HoldsLogin(string pocket) {
    try {
      string f = Path.Combine(pocket, ".credentials.json");
      if (!File.Exists(f)) return false;
      string t = File.ReadAllText(f);
      return t.IndexOf("refreshToken") >= 0 || t.IndexOf("mcpOAuth") >= 0;
    } catch { return Directory.Exists(pocket); }
  }

  // Remove a pocket and its record, unless it holds a full login (HoldsLogin): then both are left for the switcher.
  static void RemovePocketUnlessLogin(string pocket) {
    if (pocket == null || HoldsLogin(pocket)) return;
    RemovePocket(pocket);
  }

  // Remove a pocket and its record: only a folder named by digits in pinning\.pockets; a link is removed as a link.
  static void RemovePocket(string pocket) {
    if (pocket == null) return;
    try {
      string dir = Path.GetDirectoryName(pocket);
      if (!Path.GetFileName(dir).Equals(".pockets", StringComparison.OrdinalIgnoreCase) || !Digits.IsMatch(Path.GetFileName(pocket))) return;
      if (IsLink(pocket)) Directory.Delete(pocket, false);
      else if (Directory.Exists(pocket)) Directory.Delete(pocket, true);
    } catch { }
    try { File.Delete(pocket + ".json"); } catch { }
  }

  // The chat's pocket with a copy of the account's pass, and its record, or null.
  static string MakePocket(Pinning pin) {
    string pocket = null;
    try {
      if (pin.PassFile == null || !File.Exists(pin.PassFile) || new FileInfo(pin.PassFile).Length > 65536) return null;
      string pass = File.ReadAllText(pin.PassFile);
      // A pass, never a full login: nothing with a refresh token goes into a pocket.
      string t = pass.Trim();
      if (!t.StartsWith("{") || !t.EndsWith("}") || t.IndexOf("\"accessToken\"") < 0 || t.IndexOf("refreshToken") >= 0) return null;
      string dir = Path.Combine(Path.Combine(pin.Root, "pinning"), ".pockets");
      Directory.CreateDirectory(dir);
      pocket = Path.Combine(dir, Process.GetCurrentProcess().Id.ToString());
      // Left by an earlier chat whose process had this pid. One holding a full login stays for the switcher to copy out
      // (this chat gets no pocket then).
      if (Directory.Exists(pocket) || File.Exists(pocket)) RemovePocketUnlessLogin(pocket);
      if (Directory.Exists(pocket) || File.Exists(pocket)) { pocket = null; return null; }
      Directory.CreateDirectory(pocket);
      WriteAtomic(Path.Combine(pocket, ".credentials.json"), pass);
      WriteAtomic(pocket + ".json", "{\"v\":1,\"account\":" + Json(pin.Name) + ",\"at\":" + NowMs() + (pin.Follow ? ",\"follow\":true" : "") + "}\n");
      return pocket;
    } catch {
      RemovePocket(pocket);
      return null;
    }
  }

  // ------------------------------------------------------------------ seats

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(IntPtr h, uint code, byte[] inBuf, int inLen, IntPtr outBuf, int outLen, out int returned, IntPtr overlapped);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern uint GetFinalPathNameByHandle(IntPtr h, StringBuilder buf, uint len, uint flags);

  // A folder's real path, as Node's fs.realpathSync.native gives it (the switcher's pin key): junctions, symbolic
  // links, subst and mapped drives resolved, without the \\?\ prefix (\\?\UNC\ back to \\). "" when it can't be read.
  static string RealPath(string dir) {
    if (string.IsNullOrEmpty(dir)) return "";
    IntPtr h = CreateFile(dir, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);   // any access, share all, OPEN_EXISTING, BACKUP_SEMANTICS
    if (h == new IntPtr(-1)) return "";
    try {
      var b = new StringBuilder(1024);
      uint n = GetFinalPathNameByHandle(h, b, (uint)b.Capacity, 0);
      if (n == 0) return "";
      if (n >= b.Capacity) { b = new StringBuilder((int)n + 1); n = GetFinalPathNameByHandle(h, b, (uint)b.Capacity, 0); if (n == 0 || n >= b.Capacity) return ""; }
      string s = b.ToString();
      if (s.StartsWith(@"\\?\UNC\")) return @"\\" + s.Substring(8);
      if (s.StartsWith(@"\\?\")) return s.Substring(4);
      return s;
    } catch { return ""; } finally { CloseHandle(h); }
  }

  // Whether a path is a junction (or another folder link), not a folder.
  static bool IsLink(string p) {
    try {
      var a = File.GetAttributes(p);
      return (a & FileAttributes.ReparsePoint) != 0 && (a & FileAttributes.Directory) != 0;
    } catch { return false; }
  }

  // Point a junction (or an empty folder) at a folder: FSCTL_SET_REPARSE_POINT
  // replaces an existing junction's target in place. Throws when it couldn't.
  static void PointJunction(string seat, string target) {
    string full = Whole(target).TrimEnd('\\') + "\\";
    byte[] sub = Encoding.Unicode.GetBytes("\\??\\" + full);
    byte[] print = Encoding.Unicode.GetBytes(full);
    int pathLen = sub.Length + 2 + print.Length + 2;
    byte[] buf = new byte[16 + pathLen];
    BitConverter.GetBytes(0xA0000003u).CopyTo(buf, 0);            // IO_REPARSE_TAG_MOUNT_POINT
    BitConverter.GetBytes((ushort)(8 + pathLen)).CopyTo(buf, 4);
    BitConverter.GetBytes((ushort)0).CopyTo(buf, 8);               // substitute name at 0
    BitConverter.GetBytes((ushort)sub.Length).CopyTo(buf, 10);
    BitConverter.GetBytes((ushort)(sub.Length + 2)).CopyTo(buf, 12);
    BitConverter.GetBytes((ushort)print.Length).CopyTo(buf, 14);
    sub.CopyTo(buf, 16);
    print.CopyTo(buf, 16 + sub.Length + 2);
    // GENERIC_WRITE, share all, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT
    IntPtr h = CreateFile(seat, 0x40000000, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero);
    if (h == new IntPtr(-1)) throw new IOException("can't open the seat (" + Marshal.GetLastWin32Error() + ")");
    int returned;
    bool ok = DeviceIoControl(h, 0x000900A4, buf, buf.Length, IntPtr.Zero, 0, out returned, IntPtr.Zero);
    int err = Marshal.GetLastWin32Error();
    CloseHandle(h);
    if (!ok) throw new IOException("can't point the seat (" + err + ")");
  }

  // Where a junction points now (FSCTL_GET_REPARSE_POINT), or null.
  static string ReadJunction(string p) {
    // FILE_READ_ATTRIBUTES, share all, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT
    IntPtr h = CreateFile(p, 0x80, 7, IntPtr.Zero, 3, 0x02000000 | 0x00200000, IntPtr.Zero);
    if (h == new IntPtr(-1)) return null;
    try {
      IntPtr buf = Marshal.AllocHGlobal(16384);
      try {
        int got;
        if (!DeviceIoControl(h, 0x000900A8, null, 0, buf, 16384, out got, IntPtr.Zero) || got < 16) return null;
        byte[] b = new byte[got];
        Marshal.Copy(buf, b, 0, got);
        if (BitConverter.ToUInt32(b, 0) != 0xA0000003u) return null;   // not a junction
        int off = BitConverter.ToUInt16(b, 8), len = BitConverter.ToUInt16(b, 10);
        if (16 + off + len > got) return null;
        string t = Encoding.Unicode.GetString(b, 16 + off, len);
        if (t.StartsWith("\\??\\")) t = t.Substring(4);
        return t.TrimEnd('\\');
      } finally { Marshal.FreeHGlobal(buf); }
    } finally { CloseHandle(h); }
  }

  // Remove a seat as a link only (never what it points at).
  static void RemoveSeat(string seat) {
    if (seat == null) return;
    try { if (IsLink(seat)) Directory.Delete(seat, false); } catch { }
  }

  // The chat's seat, pointing at the account's folder, or null (then the chat
  // starts on the folder itself).
  static string MakeSeat(Pinning pin) {
    string seat = null;
    try {
      if (!Directory.Exists(pin.Dir) || IsLink(pin.Dir)) return null;
      string dir = Path.Combine(Path.Combine(pin.Root, "pinning"), ".seats");
      Directory.CreateDirectory(dir);
      seat = Path.Combine(dir, Process.GetCurrentProcess().Id.ToString());
      // Left by an earlier chat whose process had this pid: a link is removed, anything else is left alone.
      if (Directory.Exists(seat) || File.Exists(seat)) {
        if (!IsLink(seat)) return null;
        Directory.Delete(seat, false);
      }
      Directory.CreateDirectory(seat);
      try { PointJunction(seat, pin.Dir); } catch { try { Directory.Delete(seat, false); } catch { } return null; }
      // The seat must lead to the account's login: the same file seen through both.
      if (!IsLink(seat) || File.Exists(Path.Combine(seat, ".credentials.json")) != File.Exists(Path.Combine(pin.Dir, ".credentials.json"))) {
        RemoveSeat(seat);
        return null;
      }
      return seat;
    } catch {
      RemoveSeat(seat);
      return null;
    }
  }

  // --switcher-seat-point <seat> <account folder>
  static int PointSeat(string[] a) {
    try {
      if (a.Length != 3) throw new ArgumentException("needs a seat and a folder");
      // Kept as the switcher wrote them (no short names written out), so the seat points at the folder by the name
      // the switcher reads it back by.
      string seat = Whole(a[1]).TrimEnd('\\');
      string target = Whole(a[2]).TrimEnd('\\');
      string seats = Parent(seat);
      string pinning = seats == null ? null : Parent(seats);
      if (seats == null || !Path.GetFileName(seats).Equals(".seats", StringComparison.OrdinalIgnoreCase) || !Digits.IsMatch(Path.GetFileName(seat)))
        throw new ArgumentException("not a seat");
      // Only a .seats folder inside the Switcher's own folder named pinning.
      if (pinning == null || !Path.GetFileName(pinning).Equals("pinning", StringComparison.OrdinalIgnoreCase))
        throw new ArgumentException("the seats are not in a pinning folder");
      if (!IsLink(seat)) throw new ArgumentException("the seat is not a junction");
      // And only a seat that already points at an account folder in that same pinning folder.
      string now = ReadJunction(seat);
      if (now == null || !Same(Parent(now), pinning) || !Account.IsMatch(Path.GetFileName(now)) ||
          !Directory.Exists(now) || IsLink(now))
        throw new ArgumentException("the seat does not point at an account folder beside it");
      if (!Same(Parent(target), pinning) || !Account.IsMatch(Path.GetFileName(target)))
        throw new ArgumentException("not an account folder beside the seats");
      if (!Directory.Exists(target) || IsLink(target)) throw new ArgumentException("no such account folder");
      PointJunction(seat, target);
      return 0;
    } catch (Exception e) {
      Console.Error.WriteLine("claude-wrapper: " + e.Message);
      return 1;
    }
  }

  static int Main(string[] a) {
    if (a.Length == 0) { Console.Error.WriteLine("claude-wrapper: no program to run"); return 2; }
    if (a[0] == "--switcher-selftest") { Console.Out.Write("claudeswitcher-wrapper ok " + Version + "\n"); Console.Out.Flush(); return 0; }
    if (a[0] == "--switcher-seat-point") return PointSeat(a);
    string sid = SessionId(a);
    string cwd = Environment.CurrentDirectory;
    Pinning pin = Find(sid, cwd);

    var psi = new ProcessStartInfo(a[0]);
    var rest = new StringBuilder();
    for (int i = 1; i < a.Length; i++) rest.Append(i > 1 ? " " : "").Append(Quote(a[i]));
    string asAsked = rest.ToString();
    string settings = pin != null && !pin.Follow ? SettingsFile(pin, a) : null;
    if (settings != null) rest.Append(rest.Length > 0 ? " " : "").Append("--settings ").Append(Quote(settings));
    psi.Arguments = rest.ToString();
    psi.UseShellExecute = false;
    // Input is inherited, not relayed: .NET's input writer would put a
    // byte-order mark in front of it whenever the console encoding has one.
    psi.RedirectStandardInput = false;
    // In a terminal, claude writes to the console itself (it must see one); else its output is passed through.
    bool console = IsConsole(-11);
    psi.RedirectStandardOutput = !console;
    psi.RedirectStandardError = !console || !IsConsole(-12);
    psi.CreateNoWindow = !console;
    // Ctrl+C belongs to claude: this process only waits for it. Ctrl+Break can't be cancelled (trying throws, and
    // this process would crash): it ends this process and, with it, claude.
    if (console) Console.CancelKeyPress += (s, e) => { if (e.SpecialKey == ConsoleSpecialKey.ControlC) e.Cancel = true; };
    string marker = null;
    string seat = null;
    string pocket = null;
    if (pin != null) {
      pocket = MakePocket(pin);
      if (pocket == null && pin.Dir != null) seat = MakeSeat(pin);
      string storage = pocket ?? seat ?? pin.Dir;
      if (storage != null) {
        psi.EnvironmentVariables["CLAUDE_SECURESTORAGE_CONFIG_DIR"] = storage;
        // A token in the environment would win over the chat's own login.
        psi.EnvironmentVariables.Remove("CLAUDE_CODE_OAUTH_TOKEN");
        marker = WriteMarker(pin, sid, cwd, seat, pocket);
      } else {
        // No pocket and no pinning login: as Claude Code asked.
        psi.Arguments = asAsked;
      }
    }

    Process child;
    try { child = Process.Start(psi); }
    catch (Exception e) { Remove(marker); RemoveSeat(seat); RemovePocket(pocket); Console.Error.WriteLine("claude-wrapper: couldn't start " + a[0] + ": " + e.Message); return 1; }
    TieToThis(child);
    Thread tout = null, terr = null;
    if (psi.RedirectStandardOutput) { tout = new Thread(() => Pump(child.StandardOutput.BaseStream, Console.OpenStandardOutput())); tout.Start(); }
    if (psi.RedirectStandardError) { terr = new Thread(() => Pump(child.StandardError.BaseStream, Console.OpenStandardError())); terr.Start(); }
    child.WaitForExit();
    if (tout != null) tout.Join();
    if (terr != null) terr.Join();
    Remove(marker);
    RemoveSeat(seat);
    // A sign-in inside the chat (/login) left its login in the pocket: left for the switcher, which copies it out
    // before it removes the pocket of a chat that has ended.
    RemovePocketUnlessLogin(pocket);
    return child.ExitCode;
  }
}
