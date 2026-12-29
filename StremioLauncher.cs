using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class StremioLauncher
{
    static string _ffmpeg;
    static TcpListener _audioTcp;
    static TcpListener _corsTcp;
    static Process _serverProc;

    // How long a freshly started shell has to stay alive before we believe it
    // is really ours. Below this it forwarded to a peer and exited; the value
    // only has to outlast a pipe connect and write, not any UI work.
    const int SHELL_FORWARD_GRACE_MS = 3000;
    // Longest an audio read may run before its ffmpeg is killed.
    const int AUDIO_EXTRACT_TIMEOUT_MS = 45000;

    // ── Debug console (winexe by default — no terminal popup) ──
    // Compiled with /target:winexe so the launcher runs without a console
    // window. If the user has flipped the "Debug" toggle in settings, a
    // shared flag file exists and we attach a console at startup.
    [DllImport("kernel32.dll")]
    static extern bool AllocConsole();

    static string DebugFlagPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "debug.flag");
    }

    // Sibling of debug.flag. Its presence is the single source of truth for
    // whether the Incognito stack (Prowlarr, FlareSolverr, the addon) is
    // wanted on this machine; StremioLauncherFULL reads it at startup to
    // decide whether to download or start any of them. Absent = off, which
    // is what a fresh install gets.
    static string IncognitoFlagPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "incognito.flag");
    }

    // The Trakt session lives here as well as in the webview's localStorage.
    // localStorage sits in the browser profile (see NeoProfileDir), so anything
    // that resets that profile -- clearing site data, a lost or damaged
    // profile -- silently signs the user out. This copy is a plain file under
    // the launcher's own shared dir, which survives payload version bumps and
    // Stremio reinstalls alike, and is what the UI restores from when
    // localStorage comes up empty.
    //
    // Encrypted with DPAPI under the current user account: a refresh token is
    // a long-lived credential and shouldn't sit in plaintext on disk.
    static string TraktSessionPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "shared", "trakt-session.dat");
    }

    static void TryAttachDebugConsole()
    {
        try
        {
            if (!File.Exists(DebugFlagPath())) return;
            if (!AllocConsole()) return;
            // Console.* caches handles before AllocConsole runs — re-bind to
            // the new console's stdout/stderr or the writes go nowhere.
            var stdout = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true };
            Console.SetOut(stdout);
            var stderr = new StreamWriter(Console.OpenStandardError()) { AutoFlush = true };
            Console.SetError(stderr);
            Console.WriteLine("[DEBUG] Console attached (debug flag is set)");
        }
        catch { /* never block startup on console init */ }
    }

    static int Main(string[] args)
    {
        TryAttachDebugConsole();

        // Kill any previous instances and free ports
        KillExisting();

        // Find Stremio Shell: Stremio Neo's own copy first, then a regular
        // Stremio install.
        string shell = FindShell();
        if (shell == null)
        {
            Console.WriteLine("Stremio not found.");
            ShowError("Stremio Neo couldn't find Stremio.\n\n"
                + "Open Stremio Neo again (StremioNeo.exe) and it will set Stremio up.");
            return 1;
        }

        // The browser profile: Stremio sign-in, Neo's settings, Skip Intro
        // data. KillExisting above has already closed any shell using it.
        string profile = EnsureNeoProfile();
        if (profile == null)
        {
            // The old profile couldn't be moved over this time. Run the regular
            // Stremio with its own profile, exactly as launches did before Neo
            // had one, so nobody is signed out; the move is retried next start.
            string regular = FindRegularShell();
            if (regular != null) shell = regular;
        }

        string stremioDir = Path.GetDirectoryName(shell);
        _ffmpeg = FindFFmpeg(stremioDir);

        // Start CORS proxy FIRST (port 12470) — must bind before streaming server
        // so the streaming server's HTTPS endpoint on 12470 gracefully fails,
        // and all browser requests go through our CORS proxy instead.
        try
        {
            _corsTcp = new TcpListener(IPAddress.Loopback, 12470);
            _corsTcp.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _corsTcp.Start();
            new Thread(CorsAcceptLoop) { IsBackground = true }.Start();
            Console.WriteLine("[OK] CORS proxy on :12470");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] CORS proxy failed to start: " + ex.Message);
        }

        // Start the streaming server (port 11470) — required for everything.
        // Its HTTPS endpoint on 12470 will fail (our CORS proxy is there) — that's fine.
        StartStreamingServer(stremioDir);

        // Downloads (port 12472), which copies torrents from that server.
        StartDownloadEngine(stremioDir);

        // Start audio extraction server (port 12471)
        if (_ffmpeg != null)
        {
            try
            {
                _audioTcp = new TcpListener(IPAddress.Loopback, 12471);
                _audioTcp.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                _audioTcp.Start();
                new Thread(AudioAcceptLoop) { IsBackground = true }.Start();
                Console.WriteLine("[OK] Audio extract server on :12471 (FFmpeg: " + _ffmpeg + ")");
            }
            catch (Exception ex)
            {
                Console.WriteLine("[WARN] Audio server failed to start: " + ex.Message);
            }
        }
        else
        {
            Console.WriteLine("[INFO] FFmpeg not found - subtitle sync will use HLS fallback");
        }

        // (No artificial wait here — shell launch proceeds immediately.
        //  The streaming server's port-readiness check runs on a background
        //  thread inside StartStreamingServer.)

        // Graceful shutdown on Ctrl+C or console close
        Console.CancelKeyPress += delegate { Shutdown(); };
        AppDomain.CurrentDomain.ProcessExit += delegate { Shutdown(); };

        // Launch Stremio Shell with dev tools enabled
        // Pass streamingServerUrl via hash param so SearchParamsHandler configures
        // stremio-core to use our CORS proxy (12470) instead of direct 11470.
        //
        // The ?v= query busts the shell webview's HTTP disk cache for index.html.
        // Without it GitHub Pages' max-age=600 pins a stale bundle for up to 10
        // minutes after every deploy (the service worker often does not control
        // navigations inside the Stremio shell webview).
        const string WEB_UI_CACHE_VERSION = "2026-12-30-enhance";
        string webuiUrl = "https://jeromenicholas07.github.io/stremio-neo/?v="
            + Uri.EscapeDataString(WEB_UI_CACHE_VERSION)
            + "#/?streamingServerUrl=" + Uri.EscapeDataString("http://127.0.0.1:12470/");
        Console.WriteLine("[OK] Launching Stremio...");
        Console.WriteLine("[INFO] URL: " + webuiUrl);
        string shellArgs = "--webui-url=" + webuiUrl + " --development";
        // A stremio:// link Neo was opened with (StremioNeo.exe passes it on).
        // The shell opens it once the interface is up.
        if (args.Length > 0 && args[0].StartsWith("stremio:", StringComparison.OrdinalIgnoreCase)
            && args[0].IndexOf('"') < 0)
        {
            shellArgs += " \"" + args[0] + "\"";
        }
        var shellStart = new ProcessStartInfo(shell, shellArgs)
        {
            UseShellExecute = false,
            WorkingDirectory = stremioDir
        };
        // WebView2 reads this when the app names no profile folder itself,
        // which stremio-shell-ng doesn't.
        if (profile != null) shellStart.EnvironmentVariables["WEBVIEW2_USER_DATA_FOLDER"] = profile;
        Console.WriteLine("[INFO] Shell: " + shell);
        Console.WriteLine("[INFO] Profile: " + (profile ?? "(Stremio's own, next to the shell)"));
        var proc = StartShell(shellStart);

        // A shell that exits straight away hasn't failed -- it found a peer on
        // the single-instance pipe, handed our arguments over and quit, leaving
        // the stock UI on screen. That peer can appear after KillStremioShell()
        // has already run (a Stremio installer relaunching itself is the usual
        // cause), so clear it out and take the instance for ourselves. Once.
        if (HandedOver(proc))
        {
            Console.WriteLine("[WARN] Shell exited after "
                + (SHELL_FORWARD_GRACE_MS / 1000.0) + "s or less (code " + proc.ExitCode
                + ") - another Stremio instance took our arguments. Retrying...");
            KillStremioShell();
            // That ends Stremio's server too, which runs under the same name.
            StartStreamingServer(stremioDir);
            proc = StartShell(shellStart);
        }

        // Maximize window + apply dark title bar once the main window appears.
        new Thread(() => ApplyWindowStyling(proc)) { IsBackground = true }.Start();
        new Thread(() => EndIfClosedUnloaded(proc)) { IsBackground = true }.Start();

        proc.WaitForExit();
        Console.WriteLine("[INFO] Stremio exited with code " + proc.ExitCode);

        FinishDownloadsInTray();

        Shutdown();
        return 0;
    }

    // ── Filtered server logging ──────────────────────────────
    //
    // Stremio's streaming server probes ffmpeg's available formats, codecs,
    // encoders and decoders at startup, dumping hundreds of lines that look
    // like `Stream #0:0`, `[mov,mp4,m4a @ 0x...]`, `D.V... vp9 ...`. None of
    // it's actionable; we drop those and let everything else through.
    // Genuine errors / warnings ALWAYS pass.
    static void WriteServerLine(string line)
    {
        if (string.IsNullOrWhiteSpace(line)) return;
        string t = line.TrimStart();

        // Always show errors, warnings, and "cannot/failed" diagnostics.
        if (HasAny(line, new[] { "error", "exception", "failed", "fatal", "warn", "cannot", "unable", "denied", "refused" }))
        {
            ConsoleColor prev = Console.ForegroundColor;
            try
            {
                Console.ForegroundColor = HasAny(line, new[] { "error", "exception", "fatal", "failed" })
                    ? ConsoleColor.Red : ConsoleColor.Yellow;
                Console.WriteLine("[server] " + line);
            }
            finally { Console.ForegroundColor = prev; }
            return;
        }

        // Drop ffmpeg probe banners + per-format / per-codec diagnostic lines.
        if (t.StartsWith("ffmpeg version") || t.StartsWith("built with") ||
            t.StartsWith("configuration:") || t.StartsWith("lib") ||
            t.StartsWith("Input #") || t.StartsWith("Output #") ||
            t.StartsWith("Stream #") || t.StartsWith("Stream mapping") ||
            t.StartsWith("Press [q]") || t.StartsWith("size=") ||
            t.StartsWith("frame=") || t.StartsWith("video:") || t.StartsWith("audio:")) return;
        // Per-format diagnostic prefix: `[mov,mp4,m4a @ 0x...]` / `[aac @ 0x...]`
        if (t.Length > 1 && t[0] == '[' && t.IndexOf("@ 0x") > 0) return;
        // Codec capability rows: ` D.V... vp9   On2 VP9 ...`
        if (t.Length > 7 && (t.StartsWith("D.") || t.StartsWith(".V")
            || t.StartsWith(".A") || t.StartsWith("..S") || t.StartsWith("D.V")
            || t.StartsWith(".EV") || t.StartsWith(".EA"))) return;

        Console.WriteLine("[server] " + line);
    }

    static bool HasAny(string s, string[] keywords)
    {
        if (string.IsNullOrEmpty(s)) return false;
        for (int i = 0; i < keywords.Length; i++)
        {
            if (s.IndexOf(keywords[i], StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        return false;
    }

    static int _shutdown = 0;
    static void Shutdown()
    {
        if (Interlocked.Exchange(ref _shutdown, 1) == 1) return;
        Console.WriteLine("Shutting down...");
        try { if (_audioTcp != null) _audioTcp.Stop(); } catch { }
        try { if (_corsTcp != null) _corsTcp.Stop(); } catch { }
        StopDownloadEngine();
        try { if (_serverProc != null && !_serverProc.HasExited) _serverProc.Kill(); } catch { }
    }

    static void StartStreamingServer(string stremioDir)
    {
        // Check if streaming server is already running on 11470
        try
        {
            var test = new TcpClient();
            test.Connect(IPAddress.Loopback, 11470);
            test.Close();
            Console.WriteLine("[OK] Streaming server already running on :11470");
            return;
        }
        catch { /* not running, start it */ }

        string runtime = Path.Combine(stremioDir, "stremio-runtime.exe");
        string serverJs = Path.Combine(stremioDir, "server.js");

        if (!File.Exists(runtime) || !File.Exists(serverJs))
        {
            // Try node from PATH as fallback
            runtime = "node";
            if (!File.Exists(serverJs))
            {
                Console.WriteLine("[WARN] Streaming server not found — streaming will not work");
                return;
            }
        }

        try
        {
            var psi = new ProcessStartInfo(runtime, "\"" + serverJs + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            _serverProc = Process.Start(psi);

            // Log server output in background — filtered to drop FFmpeg
            // codec/encoder probe spam. Genuine errors / warnings still pass.
            new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = _serverProc.StandardOutput.ReadLine()) != null)
                        WriteServerLine(line);
                }
                catch { }
            }) { IsBackground = true }.Start();

            new Thread(() =>
            {
                try
                {
                    string line;
                    while ((line = _serverProc.StandardError.ReadLine()) != null)
                        WriteServerLine(line);
                }
                catch { }
            }) { IsBackground = true }.Start();

            // Background-poll for port readiness instead of blocking the main
            // thread. The shell launches immediately after the server PROCESS
            // spawns; the web UI gracefully retries until 11470 is listening.
            // Saves up to ~10s of perceived startup time on cold starts.
            new Thread(() =>
            {
                for (int i = 0; i < 60; i++)
                {
                    try
                    {
                        var test = new TcpClient();
                        test.Connect(IPAddress.Loopback, 11470);
                        test.Close();
                        Console.WriteLine("[OK] Streaming server listening on :11470");
                        return;
                    }
                    catch { }
                    Thread.Sleep(500);
                }
                Console.WriteLine("[WARN] Streaming server started but port 11470 still not responding after 30s");
            }) { IsBackground = true }.Start();
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Failed to start streaming server: " + ex.Message);
        }
    }

    // ── Window styling (fullscreen + dark title bar) ─────────

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr SendMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("shell32.dll", CharSet = CharSet.Auto)]
    static extern uint ExtractIconEx(string lpszFile, int nIconIndex, IntPtr[] phiconLarge, IntPtr[] phiconSmall, uint nIcons);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern IntPtr LoadLibraryEx(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    static extern IntPtr LoadImage(IntPtr hInst, IntPtr lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);
    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern bool EnumResourceNames(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);
    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);

    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const uint IMAGE_ICON = 1;
    const uint LR_DEFAULTCOLOR = 0x00000000;
    const uint LR_SHARED = 0x00008000;
    const int RT_GROUP_ICON = 14;
    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    const int SW_MAXIMIZE = 3;
    // DWMWA_USE_IMMERSIVE_DARK_MODE: 20 on Win10 20H1+/Win11, 19 on older builds
    const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    const int DWMWA_USE_IMMERSIVE_DARK_MODE_LEGACY = 19;
    const uint WM_SETICON = 0x0080;
    const int ICON_SMALL = 0;
    const int ICON_BIG = 1;
    const int ICON_SMALL2 = 2;

    // Load an icon resource from the running .exe at a specific size.
    // The exe's icon was embedded by csc.exe via /win32icon and contains
    // every size from 16x16 up to 256x256 — we want LoadImage to pick the
    // best frame, not get stuck at ExtractIconEx's hard-coded 32x32.
    static IntPtr LoadHighResIcon(string exePath, int size)
    {
        try
        {
            IntPtr hMod = LoadLibraryEx(exePath, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
            if (hMod == IntPtr.Zero) return IntPtr.Zero;

            // The /win32icon group resource has no fixed name across compilers,
            // so just take whichever icon group is present. (Our exe has one.)
            IntPtr foundName = IntPtr.Zero;
            EnumResNameProc cb = (h, t, name, p) => { foundName = name; return false; };
            EnumResourceNames(hMod, (IntPtr)RT_GROUP_ICON, cb, IntPtr.Zero);
            GC.KeepAlive(cb);

            if (foundName == IntPtr.Zero) return IntPtr.Zero;
            return LoadImage(hMod, foundName, IMAGE_ICON, size, size, LR_DEFAULTCOLOR | LR_SHARED);
        }
        catch
        {
            return IntPtr.Zero;
        }
    }

    // Closing the window only hides it: Stremio's shell leaves it to the page
    // to quit. A page that hasn't loaded can't: Neo would go on unseen until it
    // has (src/App/App.js asks then), or, with no internet, come back seconds
    // later to say that it couldn't.
    const int CLOSED_UNLOADED_MS = 3000;
    static volatile bool _pageLoaded;

    static void EndIfClosedUnloaded(Process proc)
    {
        try
        {
            IntPtr window = IntPtr.Zero;
            var closed = new Stopwatch();
            while (!_pageLoaded && !proc.WaitForExit(500))
            {
                if (window == IntPtr.Zero)
                {
                    proc.Refresh();
                    IntPtr main = proc.MainWindowHandle;
                    if (main != IntPtr.Zero && IsWindowVisible(main)) window = main;
                }
                else if (IsWindowVisible(window)) closed.Reset();
                else if (!closed.IsRunning) closed.Start();
                else if (closed.ElapsedMilliseconds > CLOSED_UNLOADED_MS)
                {
                    Console.WriteLine("[INFO] Closed before the page loaded - quitting");
                    proc.Kill();
                    return;
                }
            }
        }
        catch { }
    }

    static void ApplyWindowStyling(Process proc)
    {
        try
        {
            IntPtr hWnd = IntPtr.Zero;
            // Poll for the main window to appear (shell launches, then creates the window)
            for (int i = 0; i < 100; i++)
            {
                if (proc.HasExited) return;
                try { proc.Refresh(); hWnd = proc.MainWindowHandle; } catch { }
                if (hWnd != IntPtr.Zero && IsWindowVisible(hWnd)) break;
                Thread.Sleep(150);
            }
            if (hWnd == IntPtr.Zero)
            {
                Console.WriteLine("[WindowStyle] Could not locate Stremio window");
                return;
            }

            // Force dark title bar (Win10 20H1+ / Win11)
            int useDark = 1;
            int hr = DwmSetWindowAttribute(hWnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref useDark, sizeof(int));
            if (hr != 0)
                DwmSetWindowAttribute(hWnd, DWMWA_USE_IMMERSIVE_DARK_MODE_LEGACY, ref useDark, sizeof(int));

            // Override the Stremio shell window's icon with the launcher's
            // own embedded icon — title bar, taskbar, and Alt-Tab all pick
            // up WM_SETICON, so the user sees our diamond instead of the
            // default Stremio purple icon.
            //
            // Uses LoadImage at 256/32 px instead of ExtractIconEx (which
            // hard-codes 32/16 — the source of the pixelated taskbar icon
            // on high-DPI Windows 11). LoadImage picks the closest frame
            // from our multi-size .ico, so 256 → 48 downsamples cleanly.
            try
            {
                string exePath = Process.GetCurrentProcess().MainModule.FileName;
                IntPtr large = LoadHighResIcon(exePath, 256);
                IntPtr small = LoadHighResIcon(exePath, 32);
                if (large == IntPtr.Zero || small == IntPtr.Zero)
                {
                    // ExtractIconEx fallback if resource enumeration fails
                    IntPtr[] lg = new IntPtr[1];
                    IntPtr[] sm = new IntPtr[1];
                    if (ExtractIconEx(exePath, 0, lg, sm, 1) > 0)
                    {
                        if (large == IntPtr.Zero) large = lg[0];
                        if (small == IntPtr.Zero) small = sm[0];
                    }
                }
                if (large != IntPtr.Zero) SendMessage(hWnd, WM_SETICON, (IntPtr)ICON_BIG, large);
                if (small != IntPtr.Zero)
                {
                    SendMessage(hWnd, WM_SETICON, (IntPtr)ICON_SMALL, small);
                    SendMessage(hWnd, WM_SETICON, (IntPtr)ICON_SMALL2, small);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("[WindowStyle] Icon override failed: " + ex.Message);
            }

            // Maximize (full-screen window)
            ShowWindow(hWnd, SW_MAXIMIZE);
            SetForegroundWindow(hWnd);
            Console.WriteLine("[WindowStyle] Applied: maximized + dark title bar + custom icon");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WindowStyle] Error: " + ex.Message);
        }
    }

    // ── Taskbar identity ─────────────────────────────────────
    //
    // The window belongs to stremio-shell-ng.exe, so Windows takes that for the
    // app: Neo's pin and its window get separate taskbar buttons, and "Pin to
    // taskbar" on the window pins the bare shell, which opens the stock Stremio.
    // An app ID on the window says which app it is instead. The one used is the
    // ID Windows gives a program that sets none, its path: StremioNeo.exe's
    // shortcuts and pins have it already, so none of them need changing.

    // The shell's window class (the native-windows-gui library's name for it).
    const string SHELL_WINDOW_CLASS = "NativeWindowsGuiWindow";

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey
    {
        public Guid Format;
        public uint Id;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropVariant
    {
        public ushort Type;
        public ushort Reserved1, Reserved2, Reserved3;
        public IntPtr Value;
        public IntPtr Value2;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }

    [DllImport("shell32.dll", PreserveSig = false)]
    static extern void SHGetPropertyStoreForWindow(IntPtr hWnd, ref Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    // Whether a freshly started shell went away because another one took its
    // arguments. That happens before it has a window: with one, it was ours, and
    // the person has closed it again already.
    static bool HandedOver(Process proc)
    {
        var running = Stopwatch.StartNew();
        bool hadWindow = false;
        while (running.ElapsedMilliseconds < SHELL_FORWARD_GRACE_MS)
        {
            if (proc.WaitForExit(50)) return !hadWindow;
            try
            {
                proc.Refresh();
                if (proc.MainWindowHandle != IntPtr.Zero) hadWindow = true;
            }
            catch { }
        }
        return false;
    }

    static Process StartShell(ProcessStartInfo start)
    {
        Process proc = Process.Start(start);
        new Thread(() => ClaimTaskbarButton(proc)) { IsBackground = true }.Start();
        return proc;
    }

    // StremioNeo.exe, wherever the person keeps it: it passes its path on when
    // it starts us.
    static string NeoExe()
    {
        string exe = Environment.GetEnvironmentVariable("STREMIO_NEO_EXE");
        return !string.IsNullOrEmpty(exe) && File.Exists(exe) ? exe : null;
    }

    // Before the window is first shown, if possible: a button that appears as
    // the shell's own jumps to Neo's place on the taskbar a moment later.
    static void ClaimTaskbarButton(Process proc)
    {
        try
        {
            string neo = NeoExe();
            if (neo == null)
            {
                Console.WriteLine("[taskbar] skipped: not started by StremioNeo.exe");
                return;
            }
            uint pid = (uint)proc.Id;
            var claimed = new HashSet<IntPtr>();
            string error = null;
            var waited = Stopwatch.StartNew();
            while (waited.ElapsedMilliseconds < 60000 && !proc.HasExited)
            {
                IntPtr hWnd = IntPtr.Zero;
                while ((hWnd = FindWindowEx(IntPtr.Zero, hWnd, SHELL_WINDOW_CLASS, null)) != IntPtr.Zero)
                {
                    uint owner;
                    GetWindowThreadProcessId(hWnd, out owner);
                    if (owner != pid) continue;
                    if (!claimed.Contains(hWnd))
                    {
                        // Not ready yet, or gone again: the next round retries.
                        try { SetWindowAppId(hWnd, neo); }
                        catch (Exception ex) { error = ex.Message; continue; }
                        claimed.Add(hWnd);
                        Console.WriteLine("[taskbar] the window counts as " + neo);
                    }
                    if (IsWindowVisible(hWnd)) return;
                }
                Thread.Sleep(15);
            }
            if (claimed.Count == 0) Console.WriteLine("[taskbar] WARN: " + (error ?? "Stremio's window never came"));
        }
        catch (Exception ex)
        {
            Console.WriteLine("[taskbar] WARN: " + ex.Message);
        }
    }

    static void SetWindowAppId(IntPtr hWnd, string id)
    {
        const ushort VT_LPWSTR = 31;
        Guid iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        SHGetPropertyStoreForWindow(hWnd, ref iid, out store);
        // PKEY_AppUserModel_ID
        var key = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
        var value = new PropVariant { Type = VT_LPWSTR, Value = Marshal.StringToCoTaskMemUni(id) };
        try
        {
            store.SetValue(ref key, ref value);
            store.Commit();
        }
        finally
        {
            Marshal.FreeCoTaskMem(value.Value);
            Marshal.ReleaseComObject(store);
        }
    }

    // ── Startup cleanup ──────────────────────────────────────

    static void KillExisting()
    {
        int myPid = Process.GetCurrentProcess().Id;
        string myName = Process.GetCurrentProcess().ProcessName;

        // Kill previous launcher instances
        foreach (var p in Process.GetProcessesByName(myName))
        {
            if (p.Id == myPid) continue;
            try
            {
                Console.WriteLine("[CLEANUP] Killing previous launcher (PID " + p.Id + ")");
                p.Kill();
                p.WaitForExit(3000);
            }
            catch { }
        }

        // Kill leftover PowerShell processes from old .bat launcher
        foreach (var p in Process.GetProcessesByName("powershell"))
        {
            try
            {
                string title = p.MainWindowTitle;
                if (title == "StremioProxy" || title == "StremioAudioExtract")
                {
                    Console.WriteLine("[CLEANUP] Killing old PowerShell process: " + title + " (PID " + p.Id + ")");
                    p.Kill();
                    p.WaitForExit(3000);
                }
            }
            catch { }
        }

        // Kill any Stremio shell that is already up.
        //
        // stremio-shell-ng is single-instance: on start it connects to the
        // named pipe of a running peer, forwards its argv there and exit(0)s.
        // A stock instance -- the one a Stremio installer relaunches from its
        // post-install step -- therefore swallows our --webui-url, leaving the
        // official web UI on screen, and our process tree tears itself down
        // because the "shell" we started exited immediately. The custom URL
        // only survives if we are the first instance.
        KillStremioShell();

        // Kill any process holding our ports
        KillByPort(12471);
        KillByPort(12470);
        KillByPort(ENGINE_PORT);

        // If HTTP.sys (PID 4) is still squatting on our ports, restart the HTTP service to release them
        // This requires admin privileges
        if (IsPortHeldBySystem(12470) || IsPortHeldBySystem(12471))
        {
            Console.WriteLine("[CLEANUP] HTTP.sys holding ports - restarting HTTP service (needs admin)...");
            try
            {
                var psi = new ProcessStartInfo("cmd.exe", "/c net stop http /y && net start http")
                {
                    Verb = "runas",
                    UseShellExecute = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                var p = Process.Start(psi);
                p.WaitForExit(15000);
                Thread.Sleep(1000);
            }
            catch (Exception ex)
            {
                Console.WriteLine("[WARN] Could not restart HTTP service: " + ex.Message);
            }
        }
    }

    /// <summary>
    /// Terminate a running Stremio shell and the streaming server it owns, so
    /// our launch becomes the single instance and keeps its own arguments.
    /// The server child goes too: killing only the shell orphans a stock
    /// stremio-runtime.exe on :11470, which StartStreamingServer would then
    /// adopt and Shutdown() would never clean up.
    /// </summary>
    static void KillStremioShell()
    {
        string[] names = { "stremio-shell-ng", "stremio-runtime" };
        foreach (string name in names)
        {
            foreach (var p in Process.GetProcessesByName(name))
            {
                try
                {
                    Console.WriteLine("[CLEANUP] Killing existing " + name + " (PID " + p.Id + ")");
                    p.Kill();
                    p.WaitForExit(5000);
                }
                catch { }
            }
        }

        // The pipe server dies with the process, but not instantly -- give the
        // name a moment to be released so our own launch doesn't connect to a
        // dying instance and forward to it.
        Thread.Sleep(300);
    }

    static bool IsPortHeldBySystem(int port)
    {
        try
        {
            var psi = new ProcessStartInfo("netstat", "-ano")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                CreateNoWindow = true
            };
            var proc = Process.Start(psi);
            string output = proc.StandardOutput.ReadToEnd();
            proc.WaitForExit(5000);

            string search = "127.0.0.1:" + port;
            foreach (string line in output.Split('\n'))
            {
                if (line.IndexOf(search) < 0 || line.IndexOf("LISTENING") < 0) continue;
                string[] parts = line.Trim().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length < 5) continue;
                int pid;
                if (int.TryParse(parts[parts.Length - 1], out pid) && pid == 4)
                    return true;
            }
        }
        catch { }
        return false;
    }

    static void KillByPort(int port)
    {
        try
        {
            var psi = new ProcessStartInfo("netstat", "-ano")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                CreateNoWindow = true
            };
            var proc = Process.Start(psi);
            string output = proc.StandardOutput.ReadToEnd();
            proc.WaitForExit(5000);

            int myPid = Process.GetCurrentProcess().Id;
            string search = "127.0.0.1:" + port;

            foreach (string line in output.Split('\n'))
            {
                if (line.IndexOf(search) < 0 || line.IndexOf("LISTENING") < 0) continue;
                string[] parts = line.Trim().Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                if (parts.Length < 5) continue;
                int pid;
                if (int.TryParse(parts[parts.Length - 1], out pid) && pid != myPid && pid > 4)
                {
                    try
                    {
                        var p = Process.GetProcessById(pid);
                        Console.WriteLine("[CLEANUP] Killing process on port " + port + ": " + p.ProcessName + " (PID " + pid + ")");
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    catch { }
                }
            }
        }
        catch { }
    }

    static void RunCmd(string exe, string args)
    {
        try
        {
            var psi = new ProcessStartInfo(exe, args)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            var p = Process.Start(psi);
            p.StandardOutput.ReadToEnd();
            p.WaitForExit(10000);
        }
        catch { }
    }

    // ── Find Stremio / FFmpeg ────────────────────────────────

    // Stremio Neo's own copy of Stremio, which StremioNeo.exe sets up and
    // updates (EnsurePrivateStremio in StremioLauncherFULL.cs). It only counts
    // once its ready marker is written: a half-finished setup has none.
    static string NeoStremioShell()
    {
        string dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "stremio");
        string exe = Path.Combine(dir, "stremio-shell-ng.exe");
        if (File.Exists(exe) && File.Exists(Path.Combine(dir, ".neo-ready"))) return exe;
        return null;
    }

    static string FindShell()
    {
        return NeoStremioShell() ?? FindRegularShell();
    }

    // A regular Stremio install, as the Stremio installer lays it out.
    static string FindRegularShell()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string progX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

        string[] candidates = {
            Path.Combine(local, "Programs", "Stremio", "stremio-shell-ng.exe"),
            Path.Combine(local, "Programs", "LNV", "Stremio-4", "stremio-shell-ng.exe"),
            Path.Combine(progFiles, "Stremio", "stremio-shell-ng.exe"),
            Path.Combine(progX86, "Stremio", "stremio-shell-ng.exe"),
        };

        foreach (var c in candidates)
            if (File.Exists(c)) return c;
        return null;
    }

    // ── Browser profile ──────────────────────────────────────
    //
    // WebView2 keeps its profile (cookies, localStorage, IndexedDB: the Stremio
    // sign-in, Neo's settings, Skip Intro data) next to the exe unless told
    // otherwise, in <exe>.WebView2. Neo gives the shell a profile of its own
    // under the shared dir instead, so it stays put whichever copy of Stremio
    // runs, and survives Neo's copy being replaced and the regular Stremio
    // being uninstalled (whose uninstaller offers to delete its folder).

    static string NeoProfileDir()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "shared", "webview-profile");
    }

    // Folders in a WebView2 profile that only hold caches. They are most of
    // its size (gigabytes after a while) and are rebuilt on demand, so the
    // one-time move leaves them behind.
    static readonly string[] ProfileCacheDirs = {
        "Cache", "Code Cache", "GPUCache", "Service Worker", "DawnCache",
        "DawnWebGPUCache", "DawnGraphiteCache", "GraphiteDawnCache", "GrShaderCache",
        "GPUPersistentCache", "ShaderCache", "Crashpad", "component_crx_cache",
        "extensions_crx_cache"
    };

    // Returns the profile folder to hand the shell, or null when the old
    // profile exists but couldn't be copied this time.
    static string EnsureNeoProfile()
    {
        string profile = NeoProfileDir();
        if (Directory.Exists(profile)) return profile;

        // First start with a profile of our own: bring over the one the
        // regular Stremio has been using, so nobody is signed out or loses
        // their settings. The original is left as it was.
        string regular = FindRegularShell();
        string old = regular != null ? regular + ".WebView2" : null;
        string tmp = profile + ".tmp";
        try
        {
            if (old == null || !Directory.Exists(old))
            {
                Directory.CreateDirectory(profile);
                return profile;
            }
            if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
            CopyProfile(old, tmp);
            Directory.Move(tmp, profile);
            Console.WriteLine("[OK] Browser profile copied from " + old + " to " + profile);
            return profile;
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Browser profile not moved yet (" + ex.Message + ")");
            try { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); } catch { }
            return null;
        }
    }

    static void CopyProfile(string src, string dst)
    {
        Directory.CreateDirectory(dst);
        foreach (string file in Directory.GetFiles(src))
        {
            CopyFileRetrying(file, Path.Combine(dst, Path.GetFileName(file)));
        }
        foreach (string sub in Directory.GetDirectories(src))
        {
            string name = Path.GetFileName(sub);
            if (Array.IndexOf(ProfileCacheDirs, name) >= 0) continue;
            CopyProfile(sub, Path.Combine(dst, name));
        }
    }

    // A shell killed a moment ago can leave its WebView2 processes holding
    // profile files for a second or two.
    static void CopyFileRetrying(string src, string dst)
    {
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                File.Copy(src, dst, true);
                return;
            }
            catch (IOException)
            {
                if (attempt >= 5) throw;
                Thread.Sleep(1000);
            }
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);

    // The launcher has no console, so anything the user must see goes in a
    // message box.
    static void ShowError(string text)
    {
        try { MessageBoxW(IntPtr.Zero, text, "Stremio Neo", 0x10 /* MB_ICONERROR */); } catch { }
    }

    static string FindFFmpeg(string stremioDir)
    {
        string inStremio = Path.Combine(stremioDir, "ffmpeg.exe");
        if (File.Exists(inStremio)) return inStremio;

        string inRuntime = Path.Combine(stremioDir, "stremio-runtime", "ffmpeg.exe");
        if (File.Exists(inRuntime)) return inRuntime;

        try
        {
            var psi = new ProcessStartInfo("ffmpeg", "-version")
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            var p = Process.Start(psi);
            p.StandardOutput.ReadToEnd();
            p.WaitForExit(5000);
            if (p.ExitCode == 0) return "ffmpeg";
        }
        catch { }

        return null;
    }

    // ── Minimal HTTP helpers (no HttpListener/HTTP.sys) ──────

    static string ReadHttpRequest(Stream s, out string method, out string path, out string queryString, out Dictionary<string, string> headers)
    {
        // Read until \r\n\r\n
        var buf = new List<byte>();
        int prev3 = 0, prev2 = 0, prev1 = 0;
        while (true)
        {
            int b = s.ReadByte();
            if (b < 0) break;
            buf.Add((byte)b);
            if (prev2 == '\r' && prev1 == '\n' && b == '\n' && prev3 == '\r') break; // ..but we check prev char
            // Simpler: check for \r\n\r\n at end
            if (buf.Count >= 4)
            {
                int l = buf.Count;
                if (buf[l - 4] == '\r' && buf[l - 3] == '\n' && buf[l - 2] == '\r' && buf[l - 1] == '\n') break;
            }
            prev3 = prev2; prev2 = prev1; prev1 = b;
        }

        string raw = Encoding.ASCII.GetString(buf.ToArray());
        string[] lines = raw.Split(new string[] { "\r\n" }, StringSplitOptions.None);

        method = "GET"; path = "/"; queryString = "";
        headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        if (lines.Length > 0)
        {
            string[] reqParts = lines[0].Split(' ');
            if (reqParts.Length >= 2)
            {
                method = reqParts[0];
                string fullPath = reqParts[1];
                int qIdx = fullPath.IndexOf('?');
                if (qIdx >= 0)
                {
                    path = fullPath.Substring(0, qIdx);
                    queryString = fullPath.Substring(qIdx + 1);
                }
                else
                {
                    path = fullPath;
                }
            }
        }

        for (int i = 1; i < lines.Length; i++)
        {
            int colon = lines[i].IndexOf(':');
            if (colon > 0)
            {
                string key = lines[i].Substring(0, colon).Trim();
                string val = lines[i].Substring(colon + 1).Trim();
                headers[key] = val;
            }
        }

        return raw;
    }

    static string GetQueryParam(string queryString, string name)
    {
        if (string.IsNullOrEmpty(queryString)) return null;
        foreach (string part in queryString.Split('&'))
        {
            int eq = part.IndexOf('=');
            if (eq < 0) continue;
            string key = Uri.UnescapeDataString(part.Substring(0, eq));
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                return Uri.UnescapeDataString(part.Substring(eq + 1));
        }
        return null;
    }

    // The ffmpeg sidecar's query values, checked once before any endpoint
    // builds a command line from them (see HandleAudioRequest).
    static bool SafeFfmpegParams(string qs)
    {
        string mediaURL = GetQueryParam(qs, "mediaURL");
        if (mediaURL != null)
        {
            if (!(mediaURL.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || mediaURL.StartsWith("https://", StringComparison.OrdinalIgnoreCase))) return false;
            if (!SafeFfmpegText(mediaURL)) return false;
        }
        string headers = GetQueryParam(qs, "headers");
        if (headers != null && (headers.IndexOf('"') >= 0 || headers.IndexOf('\\') >= 0)) return false;
        // Which audio track: a plain number.
        string audio = GetQueryParam(qs, "audio");
        if (audio != null && !Regex.IsMatch(audio, "^[0-9]{1,3}\\z")) return false;
        foreach (string name in new[] { "start", "duration", "fps", "width", "height" })
        {
            string value = GetQueryParam(qs, name);
            double number;
            if (value != null && !double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out number)) return false;
        }
        return true;
    }

    static bool SafeFfmpegText(string value)
    {
        foreach (char c in value)
            if (c == '"' || c == '\\' || char.IsControl(c)) return false;
        return true;
    }

    // ── Internal launcher control endpoints ──────────────────
    // The listener only binds to 127.0.0.1, but any website open in any
    // browser on this machine can send requests there, and these endpoints
    // hand out the Trakt session. So only Neo's own pages get an answer.
    static readonly string[] LauncherOrigins =
    {
        "https://jeromenicholas07.github.io",
        // The dev server (webpack.config.js, devServer).
        "http://localhost:8080",
        "http://127.0.0.1:8080",
    };

    // A page that points its own domain at 127.0.0.1 (DNS rebinding) is
    // same-origin with this server, but still sends its own name as the Host.
    static readonly string[] LauncherHosts = { "127.0.0.1:12470", "localhost:12470" };

    // The origin to answer, or null to refuse the request.
    // No Origin header is refused too: Neo's calls are all cross-origin
    // fetch(), which always sends one, while an <img> or a link on any page
    // sends a GET without it.
    static string AllowedLauncherOrigin(Dictionary<string, string> reqHeaders)
    {
        string host, origin;
        if (!reqHeaders.TryGetValue("Host", out host)
            || Array.IndexOf(LauncherHosts, host.ToLowerInvariant()) < 0) return null;
        if (!reqHeaders.TryGetValue("Origin", out origin)
            || Array.IndexOf(LauncherOrigins, origin) < 0) return null;
        return origin;
    }

    // Programs that fetch a URL for whoever asks, with whatever headers they
    // ask for. The streaming server's /proxy/ is open to every website, so a
    // page could have it call us with Neo's Origin and pass the answer back;
    // ffmpeg takes headers the same way. No header can tell those requests
    // apart, only the process at the other end of the connection.
    static readonly string[] RelayProcesses = { "stremio-runtime", "node", "ffmpeg", "ffprobe" };

    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool sort, int family, int tableClass, uint reserved);

    // True when the request came through one of RelayProcesses, and also when
    // the process can't be found: better a refused toggle than a leaked login.
    static bool IsRelayed(TcpClient client)
    {
        try
        {
            int pid = PeerProcessId((IPEndPoint)client.Client.RemoteEndPoint, (IPEndPoint)client.Client.LocalEndPoint);
            if (pid <= 0) return true;
            using (var peer = Process.GetProcessById(pid))
                return Array.IndexOf(RelayProcesses, peer.ProcessName.ToLowerInvariant()) >= 0;
        }
        catch { return true; }
    }

    // 403 with no CORS headers. Closing while a request body is still unread
    // resets the connection and can lose the reply, so read the body off first
    // (a bounded amount: nothing here needs more than a taste snapshot).
    static void RefuseRequest(TcpClient client, Stream stream)
    {
        WriteResponse(stream, 403, "text/plain", Encoding.UTF8.GetBytes("Forbidden"), false);
        client.Client.Shutdown(SocketShutdown.Send);
        stream.ReadTimeout = 2000;
        byte[] buf = new byte[65536];
        int n, left = 2 * ClaudeTasteMaxBytes;
        while (left > 0 && (n = stream.Read(buf, 0, buf.Length)) > 0) left -= n;
    }

    // The process holding the other end of a loopback connection, or -1.
    static int PeerProcessId(IPEndPoint peer, IPEndPoint own)
    {
        const int AF_INET = 2, TCP_TABLE_OWNER_PID_ALL = 5, ROW_BYTES = 24;
        const uint ERROR_INSUFFICIENT_BUFFER = 122;
        int size = 0;
        uint result = GetExtendedTcpTable(IntPtr.Zero, ref size, false, AF_INET, TCP_TABLE_OWNER_PID_ALL, 0);
        // The table can grow between the call that sizes it and the one that
        // fills it.
        for (int attempt = 0; attempt < 5 && result == ERROR_INSUFFICIENT_BUFFER; attempt++)
        {
            size += 16 * ROW_BYTES;
            IntPtr table = Marshal.AllocHGlobal(size);
            try
            {
                result = GetExtendedTcpTable(table, ref size, false, AF_INET, TCP_TABLE_OWNER_PID_ALL, 0);
                if (result != 0) continue;
                // A row count, then rows of: state, local address, local port,
                // remote address, remote port, process id.
                int count = Marshal.ReadInt32(table);
                for (int i = 0; i < count; i++)
                {
                    int row = 4 + i * ROW_BYTES;
                    if (IsEndPoint(table, row + 4, peer) && IsEndPoint(table, row + 12, own))
                        return Marshal.ReadInt32(table, row + 20);
                }
            }
            finally { Marshal.FreeHGlobal(table); }
        }
        return -1;
    }

    // An address and a port as the table stores them, both in network order.
    static bool IsEndPoint(IntPtr table, int offset, IPEndPoint endPoint)
    {
        int port = (Marshal.ReadByte(table, offset + 4) << 8) | Marshal.ReadByte(table, offset + 5);
        return port == endPoint.Port
            && Marshal.ReadInt32(table, offset) == BitConverter.ToInt32(endPoint.Address.GetAddressBytes(), 0);
    }

    // GET  /_launcher/debug      → {"enabled": <bool>}
    // POST /_launcher/debug      body: {"enabled": <bool>}
    //   ↳ debug.flag — whether the launchers attach a console window
    //     (AllocConsole) at startup.
    // GET  /_launcher/incognito  → {"enabled": <bool>}
    // POST /_launcher/incognito  body: {"enabled": <bool>}
    //   ↳ incognito.flag — whether StremioLauncherFULL fetches and starts the
    //     Incognito stack at all. Off on a fresh install.
    // Both write/remove a flag file under %LOCALAPPDATA%\StremioLauncherFULL    // and both take effect on the next Stremio start, not the current one —
    // the launchers only read them during startup.
    // GET reports whether a flag file exists; POST creates or deletes it.
    // Both toggles are the same three lines of state, so they share one
    // handler and differ only in which path they point at.
    static void HandleFlagEndpoint(Stream stream, string method, Dictionary<string, string> reqHeaders, string origin, string flagPath)
    {
        if (method == "GET")
        {
            bool current = File.Exists(flagPath);
            WriteResponse(stream, 200, "application/json",
                Encoding.UTF8.GetBytes("{\"enabled\":" + (current ? "true" : "false") + "}"), origin);
            return;
        }
        if (method == "POST")
        {
            string body = ReadRequestBody(stream, reqHeaders);
            bool enabled = body != null && body.IndexOf("\"enabled\"", StringComparison.Ordinal) >= 0
                && body.IndexOf("true", StringComparison.Ordinal) >= 0;
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(flagPath));
                if (enabled) File.WriteAllText(flagPath, "1");
                else if (File.Exists(flagPath)) File.Delete(flagPath);
                WriteResponse(stream, 200, "application/json",
                    Encoding.UTF8.GetBytes("{\"ok\":true,\"enabled\":" + (enabled ? "true" : "false") + "}"), origin);
            }
            catch (Exception ex)
            {
                WriteResponse(stream, 500, "application/json",
                    Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"" + ex.Message.Replace("\"", "\\\"") + "\"}"), origin);
            }
            return;
        }
        WriteResponse(stream, 405, "text/plain", Encoding.UTF8.GetBytes("Method Not Allowed"), origin);
    }

    // GET    -> the stored session JSON, or {} when there is nothing saved.
    // POST    -> encrypt and store the body verbatim (the UI decides its shape).
    // DELETE  -> forget it, on an explicit disconnect.
    // "Claude recommended" row. Two plain-JSON files in the shared dir, the
    // hand-off between the web UI and a weekly Claude run on this machine:
    //   claude-recommended.json  written by Claude, served to the UI (GET)
    //   claude-taste.json        written by the UI (POST), read by Claude
    // The recommendations file doubles as the opt-in: until something has
    // created it, the UI gets "{}" and shows no row, and taste snapshots are
    // refused, so nothing is written for users who don't run Claude.
    // Unencrypted on purpose -- titles only, and Claude has to read/write them.
    static string ClaudeRecsPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "shared", "claude-recommended.json");
    }

    static string ClaudeTastePath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "shared", "claude-taste.json");
    }

    const int ClaudeTasteMaxBytes = 2 * 1024 * 1024;

    static void HandleClaudeRecs(Stream stream, string method, string origin)
    {
        if (method != "GET")
        {
            WriteResponse(stream, 405, "text/plain", Encoding.UTF8.GetBytes("Method Not Allowed"), origin);
            return;
        }
        string json = "{}";
        try
        {
            string recsPath = ClaudeRecsPath();
            if (File.Exists(recsPath))
            {
                string text = File.ReadAllText(recsPath, Encoding.UTF8).Trim();
                if (text.StartsWith("{")) json = text;
            }
        }
        catch { json = "{}"; }
        WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes(json), origin);
    }

    static void HandleClaudeTaste(Stream stream, string method, Dictionary<string, string> reqHeaders, string origin)
    {
        if (method != "POST")
        {
            WriteResponse(stream, 405, "text/plain", Encoding.UTF8.GetBytes("Method Not Allowed"), origin);
            return;
        }
        string clStr;
        int len = 0;
        if (reqHeaders.TryGetValue("Content-Length", out clStr)) int.TryParse(clStr, out len);
        if (len <= 0 || len > ClaudeTasteMaxBytes || !File.Exists(ClaudeRecsPath()))
        {
            // Not opted in (or nothing usable sent): accept and discard.
            WriteResponse(stream, 200, "application/json",
                Encoding.UTF8.GetBytes("{\"ok\":false}"), origin);
            return;
        }
        string body = ReadRequestBody(stream, reqHeaders);
        try
        {
            string tastePath = ClaudeTastePath();
            string tmp = tastePath + ".tmp";
            File.WriteAllText(tmp, body, new UTF8Encoding(false));
            if (File.Exists(tastePath)) File.Delete(tastePath);
            File.Move(tmp, tastePath);
            WriteResponse(stream, 200, "application/json",
                Encoding.UTF8.GetBytes("{\"ok\":true}"), origin);
        }
        catch
        {
            WriteResponse(stream, 500, "application/json",
                Encoding.UTF8.GetBytes("{\"ok\":false}"), origin);
        }
    }

    static void HandleTraktSession(Stream stream, string method, Dictionary<string, string> reqHeaders, string origin)
    {
        string sessionPath = TraktSessionPath();

        if (method == "GET")
        {
            string json = "{}";
            try
            {
                if (File.Exists(sessionPath))
                {
                    byte[] plain = ProtectedData.Unprotect(
                        File.ReadAllBytes(sessionPath), null, DataProtectionScope.CurrentUser);
                    json = Encoding.UTF8.GetString(plain);
                }
            }
            catch
            {
                // Unreadable or written by another user account. Treat as absent
                // rather than failing -- the UI just falls back to localStorage.
                json = "{}";
            }
            WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes(json), origin);
            return;
        }

        if (method == "POST")
        {
            string body = ReadRequestBody(stream, reqHeaders);
            if (string.IsNullOrEmpty(body))
            {
                WriteResponse(stream, 400, "application/json",
                    Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"empty body\"}"), origin);
                return;
            }
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(sessionPath));
                byte[] cipher = ProtectedData.Protect(
                    Encoding.UTF8.GetBytes(body), null, DataProtectionScope.CurrentUser);
                File.WriteAllBytes(sessionPath, cipher);
                WriteResponse(stream, 200, "application/json",
                    Encoding.UTF8.GetBytes("{\"ok\":true}"), origin);
            }
            catch (Exception ex)
            {
                WriteResponse(stream, 500, "application/json",
                    Encoding.UTF8.GetBytes("{\"ok\":false,\"error\":\"" + ex.Message.Replace("\"", "\\\"") + "\"}"), origin);
            }
            return;
        }

        if (method == "DELETE")
        {
            try { if (File.Exists(sessionPath)) File.Delete(sessionPath); }
            catch { /* best effort */ }
            WriteResponse(stream, 200, "application/json",
                Encoding.UTF8.GetBytes("{\"ok\":true}"), origin);
            return;
        }

        WriteResponse(stream, 405, "text/plain", Encoding.UTF8.GetBytes("Method Not Allowed"), origin);
    }

    static void HandleLauncherControl(Stream stream, string method, string path, string qs, Dictionary<string, string> reqHeaders, string origin)
    {
        // GET /_launcher/probe-size?u=<url>&h=<key:val>&h=...
        //   → {"size": <bytes or -1>, "contentType": "<ct>", "fileName": "<name>"}
        // Server-side size probe for the auto-pick copyright preflight. The
        // browser cannot size these streams itself: the streaming-server /proxy
        // is origin-locked to the `d` param and 500s when a Torrentio
        // /resolve/... URL 302-redirects to real-debrid.com. Here we fetch the
        // URL directly, following the resolve→RD→CDN redirects hop by hop, and
        // read the total from a ranged request (or measure a capped body for
        // chunked responses). fileName is the last path segment the redirects
        // ended on. size = -1 means "unknown" (caller plays).
        if (path == "/_launcher/probe-size")
        {
            if (method != "GET")
            {
                WriteResponse(stream, 405, "text/plain", Encoding.UTF8.GetBytes("Method Not Allowed"), origin);
                return;
            }
            string target = GetQueryParam(qs, "u");
            if (string.IsNullOrEmpty(target))
            {
                WriteResponse(stream, 400, "application/json", Encoding.UTF8.GetBytes("{\"size\":-1}"), origin);
                return;
            }
            long size = -1;
            string ctype = "";
            string fileName = "";
            try { size = ProbeRemoteSize(target, GetQueryParams(qs, "h"), out ctype, out fileName); }
            catch { size = -1; ctype = ""; fileName = ""; }
            WriteResponse(stream, 200, "application/json",
                Encoding.UTF8.GetBytes("{\"size\":" + size + ",\"contentType\":\"" + JsonEscape(ctype) +
                    "\",\"fileName\":\"" + JsonEscape(fileName) + "\"}"), origin);
            return;
        }
        if (path == "/_launcher/debug")
        {
            HandleFlagEndpoint(stream, method, reqHeaders, origin, DebugFlagPath());
            return;
        }
        if (path == "/_launcher/incognito")
        {
            HandleFlagEndpoint(stream, method, reqHeaders, origin, IncognitoFlagPath());
            return;
        }
        if (path == "/_launcher/trakt-session")
        {
            HandleTraktSession(stream, method, reqHeaders, origin);
            return;
        }
        if (path == "/_launcher/claude-recs")
        {
            HandleClaudeRecs(stream, method, origin);
            return;
        }
        if (path == "/_launcher/claude-taste")
        {
            HandleClaudeTaste(stream, method, reqHeaders, origin);
            return;
        }
        if (path.StartsWith("/_launcher/downloads/", StringComparison.Ordinal))
        {
            HandleDownloads(stream, method, path, reqHeaders, origin);
            return;
        }
        WriteResponse(stream, 404, "text/plain", Encoding.UTF8.GetBytes("Not Found"), origin);
    }

    // All values for a repeated query param (e.g. h=a:1&h=b:2 → ["a:1","b:2"]).
    static List<string> GetQueryParams(string queryString, string name)
    {
        var list = new List<string>();
        if (string.IsNullOrEmpty(queryString)) return list;
        foreach (string part in queryString.Split('&'))
        {
            int eq = part.IndexOf('=');
            if (eq < 0) continue;
            string key = Uri.UnescapeDataString(part.Substring(0, eq));
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
                list.Add(Uri.UnescapeDataString(part.Substring(eq + 1)));
        }
        return list;
    }

    static void SetProbeHeader(HttpWebRequest wr, string k, string v)
    {
        try
        {
            switch (k.ToLowerInvariant())
            {
                case "user-agent": wr.UserAgent = v; break;
                case "accept": wr.Accept = v; break;
                case "referer": wr.Referer = v; break;
                case "host": wr.Host = v; break;
                case "content-type": wr.ContentType = v; break;
                case "range": break; // the probe sets its own Range; a caller's must not replace it
                default: wr.Headers[k] = v; break;
            }
        }
        catch { /* restricted/invalid header — skip */ }
    }

    // GET the URL following redirects and return the total byte size, or -1 on
    // any error so the caller fails open (plays).
    //
    // Every hop prefers IPv4 (see PreferIPv4). Where DNS64 hands out a
    // synthesized AAAA (64:ff9b::/96) for an IPv4-only host but the NAT64 path
    // behind it is dead, HttpWebRequest - which has no Happy Eyeballs - dials
    // the IPv6 address first and never gets past it. Real-Debrid's download
    // hosts are IPv4-only, so every clean stream used to spend the whole 15 s
    // there and come back unknown, while the stubs (served over working IPv6)
    // answered at once. Redirects are followed by hand because the bind
    // delegate belongs to one host's ServicePoint: AllowAutoRedirect would dial
    // the redirect target without it.
    //
    // Each request carries its own `Range: bytes=0-1`, so the answer is a
    // 2-byte 206 with the total in Content-Range. A server that ignores the
    // Range answers 200 with the full Content-Length, and a chunked 200 with no
    // length still has its body measured up to a ~4 MB cap.
    //
    // fileName is the last path segment of the URL the redirects ended on.
    // Torrentio answers a dead stream by redirecting to one of its own error
    // clips (torrentio.strem.fun/videos/failed_infringement_v3.mp4,
    // downloading_v3.mp4, ...) whose name says why, which the size cannot.
    static long ProbeRemoteSize(string url, List<string> headers, out string contentType, out string fileName)
    {
        contentType = "";
        fileName = "";
        const int budgetMs = 15000;
        const int maxRedirects = 5;
        Uri current;
        try { current = new Uri(url); }
        catch { return -1; }
        Stopwatch elapsed = Stopwatch.StartNew();

        for (int hop = 0; hop <= maxRedirects; hop++)
        {
            // One 15 s budget for the whole chain, so a redirect cannot stretch
            // the probe past what the caller is prepared to wait.
            int remainingMs = budgetMs - (int)elapsed.ElapsedMilliseconds;
            if (remainingMs <= 0) return -1;

            HttpWebRequest wr;
            try { wr = (HttpWebRequest)WebRequest.Create(current); }
            catch { return -1; }
            wr.Method = "GET";
            wr.AllowAutoRedirect = false;
            wr.AddRange(0, 1);
            wr.Timeout = remainingMs;
            wr.ReadWriteTimeout = remainingMs;
            wr.ServicePoint.Expect100Continue = false;
            wr.ServicePoint.BindIPEndPointDelegate = PreferIPv4;
            try { wr.UserAgent = "Stremio"; } catch { }
            if (headers != null)
            {
                foreach (string h in headers)
                {
                    if (string.IsNullOrEmpty(h)) continue;
                    int c = h.IndexOf(':');
                    if (c <= 0) continue;
                    SetProbeHeader(wr, h.Substring(0, c).Trim(), h.Substring(c + 1).Trim());
                }
            }

            HttpWebResponse resp;
            try { resp = (HttpWebResponse)wr.GetResponse(); }
            catch (WebException wex)
            {
                // An error response can still carry a usable Content-Length.
                var er = wex.Response as HttpWebResponse;
                if (er == null) return -1;
                using (er)
                {
                    contentType = er.ContentType ?? "";
                    fileName = ProbeFileName(er.ResponseUri);
                    return er.ContentLength >= 0 ? er.ContentLength : -1;
                }
            }
            catch { return -1; }

            using (resp)
            {
                int status = (int)resp.StatusCode;
                string location = resp.Headers["Location"];
                if (status >= 300 && status < 400 && !string.IsNullOrEmpty(location))
                {
                    try { current = new Uri(current, location); }
                    catch { return -1; }
                    continue;
                }

                contentType = resp.ContentType ?? "";
                fileName = ProbeFileName(resp.ResponseUri);

                // 206: Content-Length is only the 2-byte slice. The file size is
                // the total in Content-Range - never fall through to measuring the
                // body, which would report the slice as a 2-byte "file" and block it.
                if (resp.StatusCode == HttpStatusCode.PartialContent) return ParseContentRangeTotal(resp.Headers["Content-Range"]);

                if (resp.ContentLength >= 0) return resp.ContentLength;

                // Chunked / no length: measure the body, bounded.
                try
                {
                    using (var s = resp.GetResponseStream())
                    {
                        byte[] buf = new byte[65536];
                        long total = 0;
                        long cap = 4L * 1024 * 1024;
                        int n;
                        while ((n = s.Read(buf, 0, buf.Length)) > 0)
                        {
                            total += n;
                            if (total > cap) return cap + 1;
                        }
                        return total;
                    }
                }
                catch { return -1; }
            }
        }
        return -1; // too many redirects
    }

    // "bytes 0-1/420617259" -> 420617259; -1 when absent or the total is "*".
    static long ParseContentRangeTotal(string contentRange)
    {
        if (string.IsNullOrEmpty(contentRange)) return -1;
        int slash = contentRange.LastIndexOf('/');
        if (slash < 0) return -1;
        long total;
        return long.TryParse(contentRange.Substring(slash + 1).Trim(), out total) && total >= 0 ? total : -1;
    }

    // Last path segment of a URL, percent-decoded; "" when there is none.
    static string ProbeFileName(Uri uri)
    {
        if (uri == null) return "";
        try
        {
            string path = uri.AbsolutePath;
            return Uri.UnescapeDataString(path.Substring(path.LastIndexOf('/') + 1));
        }
        catch { return ""; }
    }

    // Bind delegate for every hop of the probe: fail an IPv6 endpoint outright
    // when the host also has an IPv4 address, so the connect loop moves straight
    // on to IPv4 instead of waiting out a dead NAT64 path. IPv6-only hosts are
    // dialled as usual.
    static IPEndPoint PreferIPv4(ServicePoint servicePoint, IPEndPoint remote, int retryCount)
    {
        if (remote.AddressFamily == AddressFamily.InterNetworkV6 && HostHasIPv4(servicePoint.Address.DnsSafeHost))
        {
            throw new SocketException((int)SocketError.AddressFamilyNotSupported);
        }
        return null; // no local binding: connect as usual
    }

    static bool HostHasIPv4(string host)
    {
        try
        {
            foreach (IPAddress a in Dns.GetHostAddresses(host))
            {
                if (a.AddressFamily == AddressFamily.InterNetwork) return true;
            }
        }
        catch { }
        return false;
    }

    // JSON string body for a value that came off the network: backslash,
    // quote and control characters escaped.
    static string JsonEscape(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length);
        foreach (char ch in s)
        {
            if (ch == '\\') sb.Append("\\\\");
            else if (ch == '"') sb.Append("\\\"");
            else if (ch < ' ') sb.Append("\\u").Append(((int)ch).ToString("x4"));
            else sb.Append(ch);
        }
        return sb.ToString();
    }

    static string ReadRequestBody(Stream stream, Dictionary<string, string> reqHeaders)
    {
        string clStr;
        int len = 0;
        if (reqHeaders.TryGetValue("Content-Length", out clStr))
            int.TryParse(clStr, out len);
        if (len <= 0) return string.Empty;
        byte[] buf = new byte[len];
        int read = 0;
        while (read < len)
        {
            int n = stream.Read(buf, read, len - read);
            if (n <= 0) break;
            read += n;
        }
        return Encoding.UTF8.GetString(buf, 0, read);
    }

    static void WriteResponse(Stream s, int statusCode, string contentType, byte[] body, bool cors)
    {
        WriteResponse(s, statusCode, contentType, body, cors ? "*" : null);
    }

    // corsOrigin: the one origin allowed to read this, "*" for any, null for none.
    static void WriteResponse(Stream s, int statusCode, string contentType, byte[] body, string corsOrigin)
    {
        string statusText = statusCode == 200 ? "OK" : statusCode == 204 ? "No Content" :
            statusCode == 400 ? "Bad Request" : statusCode == 403 ? "Forbidden" : statusCode == 404 ? "Not Found" :
            statusCode == 500 ? "Internal Server Error" : statusCode == 504 ? "Gateway Timeout" : "Error";

        var sb = new StringBuilder();
        sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", statusCode, statusText);
        if (corsOrigin != null)
        {
            sb.AppendFormat("Access-Control-Allow-Origin: {0}\r\n", corsOrigin);
            if (corsOrigin != "*") sb.Append("Vary: Origin\r\n");
            sb.Append("Access-Control-Allow-Methods: GET, HEAD, POST, DELETE, OPTIONS\r\n");
            sb.Append("Access-Control-Allow-Headers: *\r\n");
            // Required when the web UI (GitHub Pages, a public origin) fetches
            // this loopback proxy — Chrome's Private Network Access blocks
            // https://public → http://127.0.0.1 without this on the preflight.
            sb.Append("Access-Control-Allow-Private-Network: true\r\n");
        }
        if (contentType != null)
            sb.AppendFormat("Content-Type: {0}\r\n", contentType);
        if (body != null)
            sb.AppendFormat("Content-Length: {0}\r\n", body.Length);
        sb.Append("Connection: close\r\n");
        sb.Append("\r\n");

        byte[] header = Encoding.ASCII.GetBytes(sb.ToString());
        s.Write(header, 0, header.Length);
        if (body != null && body.Length > 0)
            s.Write(body, 0, body.Length);
    }

    // ── Audio Extraction Server ──────────────────────────────

    static void AudioAcceptLoop()
    {
        while (true)
        {
            TcpClient client;
            try { client = _audioTcp.AcceptTcpClient(); }
            catch (Exception ex)
            {
                Console.WriteLine("[Audio] Accept loop ended: " + ex.Message);
                break;
            }
            var c = client;
            ThreadPool.QueueUserWorkItem(_ => HandleAudioRequest(c));
        }
    }

    static void HandleAudioRequest(TcpClient client)
    {
        try
        {
            using (client)
            using (var stream = client.GetStream())
            {
                stream.ReadTimeout = 10000;
                string method, path, qs;
                Dictionary<string, string> headers;
                ReadHttpRequest(stream, out method, out path, out qs, out headers);

                if (method == "OPTIONS")
                {
                    WriteResponse(stream, 204, null, null, true);
                    return;
                }

                if (path == "/health")
                {
                    string json = "{\"status\":\"ok\",\"ffmpeg\":\"" + _ffmpeg.Replace("\\", "\\\\") + "\"}";
                    WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes(json), true);
                    return;
                }

                // Every endpoint below splices these into ffmpeg's command line.
                // Any page can reach this port, so nothing may carry a quote or a
                // backslash out of its argument, and only web media is read.
                if (!SafeFfmpegParams(qs))
                {
                    WriteResponse(stream, 400, "text/plain", Encoding.UTF8.GetBytes("Bad parameters"), true);
                    return;
                }

                if (path == "/media-info")
                {
                    HandleMediaInfo(stream, qs);
                    return;
                }

                if (path == "/scene-cuts")
                {
                    HandleSceneCuts(stream, qs);
                    return;
                }

                if (path == "/frames")
                {
                    HandleFrames(stream, qs);
                    return;
                }

                if (path != "/audio-extract")
                {
                    WriteResponse(stream, 404, "text/plain", Encoding.UTF8.GetBytes("Not found"), true);
                    return;
                }

                string mediaURL = GetQueryParam(qs, "mediaURL");
                string start = GetQueryParam(qs, "start") ?? "0";
                string duration = GetQueryParam(qs, "duration") ?? "5";

                if (string.IsNullOrEmpty(mediaURL))
                {
                    WriteResponse(stream, 400, "text/plain", Encoding.UTF8.GetBytes("Missing mediaURL"), true);
                    return;
                }

                // Build FFmpeg arguments — URL is always quoted.
                // -seekable 1 + -ss before -i: fast seek via HTTP range requests.
                // -reconnect flags: retry on transient 5xx or dropped connections.
                // -analyzeduration/probesize: don't read huge amounts before seeking.
                // -map: the audio track asked for. Left to itself ffmpeg takes the
                // one with most channels, in a file with dubs often another
                // language than the one playing.
                string audioTrack = GetQueryParam(qs, "audio");
                string map = string.IsNullOrEmpty(audioTrack) ? "" : "-map 0:a:" + audioTrack + " ";
                string ffArgs = string.Format(
                    "-seekable 1 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 5 -rw_timeout 15000000 " +
                    "-analyzeduration 2000000 -probesize 1000000 " +
                    "-ss {0} -i \"{1}\" -t {2} {3}-vn -ac 1 -ar 16000 -f f32le -y pipe:1",
                    start, mediaURL, duration, map);

                string customHeaders = GetQueryParam(qs, "headers");
                if (!string.IsNullOrEmpty(customHeaders))
                    ffArgs = string.Format("-headers \"{0}\r\n\" {1}", customHeaders, ffArgs);

                // Per-request start/done lines are noisy on a 4K terminal. We
                // log failures only — successes pass silently and the audio
                // bytes themselves are the success signal.

                var psi = new ProcessStartInfo(_ffmpeg, ffArgs)
                {
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };

                using (var proc = Process.Start(psi))
                {
                StringBuilder stderrBuf = new StringBuilder();
                proc.ErrorDataReceived += (s, e) => { if (e.Data != null) stderrBuf.AppendLine(e.Data); };
                proc.BeginErrorReadLine();

                // A stalled stream leaves ffmpeg waiting on the network with
                // stdout open, and CopyTo would wait with it: the thread and
                // the process were held for good. Kill it on a deadline
                // instead (the web side gives up at 60 s).
                bool timedOut = false;
                var ms = new MemoryStream();
                using (new Timer(_ =>
                {
                    timedOut = true;
                    try { if (!proc.HasExited) proc.Kill(); } catch { }
                }, null, AUDIO_EXTRACT_TIMEOUT_MS, Timeout.Infinite))
                {
                    proc.StandardOutput.BaseStream.CopyTo(ms);
                    if (!proc.WaitForExit(5000))
                    {
                        timedOut = true;
                        try { proc.Kill(); } catch { }
                    }
                }

                if (timedOut)
                {
                    WriteResponse(stream, 504, "text/plain", Encoding.UTF8.GetBytes("FFmpeg timed out"), true);
                    return;
                }

                if (proc.ExitCode != 0)
                {
                    string stderr = stderrBuf.ToString();
                    string tail = stderr.Length > 300 ? stderr.Substring(stderr.Length - 300) : stderr;
                    LogError("[Extract] FAILED (exit code " + proc.ExitCode + ") @ " + start + "s — " + tail);
                    WriteResponse(stream, 500, "text/plain",
                        Encoding.UTF8.GetBytes("FFmpeg error (code " + proc.ExitCode + "): " + tail), true);
                    return;
                }

                byte[] pcm = ms.ToArray();
                if (pcm.Length == 0)
                {
                    string stderr = stderrBuf.ToString();
                    string tail = stderr.Length > 400 ? stderr.Substring(stderr.Length - 400) : stderr;
                    LogError("[Extract] FAILED (0 bytes) @ " + start + "s — " + tail);
                    WriteResponse(stream, 500, "text/plain",
                        Encoding.UTF8.GetBytes("FFmpeg returned 0 bytes. stderr: " + tail), true);
                    return;
                }
                WriteResponse(stream, 200, "application/octet-stream", pcm, true);
                }
            }
        }
        catch (Exception ex)
        {
            LogError("[Extract] Error: " + ex.Message);
        }
    }

    // GET /frames?mediaURL=<url>&start=<s>&duration=<s>[&width=<px>&height=<px>&fps=<n>][&headers=<raw headers>]
    //   -> raw 8-bit grey frames, width x height (default 160x90), fps per
    //      second (default 2), back to back
    //
    // Frames from the end of an episode, for Skip Intro to find the credits:
    // small ones for the dark-frame test, up to 640x360 for the text detector.
    // Decoding runs on the GPU's video engine (NVDEC) where it can, which mpv
    // playing on the same card does not notice; a 10-bit file downloads its
    // frames as p010, and anything NVDEC cannot take is decoded in software
    // on two threads at below normal priority.
    const int FRAMES_MAX_SECONDS = 360;
    // 0 = not tried yet, 1 = works, -1 = could not start: not tried again.
    static int _framesCuda = 0;
    // Files found to be 10-bit, read through cuda10 straight away next time
    // (a refused first try costs a debrid connection, seconds).
    static readonly Dictionary<string, bool> _framesTenBit = new Dictionary<string, bool>();

    static string FramesArgs(string mode, double start, string mediaURL, double duration, int width, int height, double fps)
    {
        string input = string.Format(CultureInfo.InvariantCulture,
            "-seekable 1 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 3 -rw_timeout 8000000 " +
            "-ss {0:0.###} -i \"{1}\" -t {2:0.###} -an -sn -dn ", start, mediaURL, duration);
        string rate = fps.ToString("0.###", CultureInfo.InvariantCulture);
        if (mode == "cuda" || mode == "cuda10")
        {
            return string.Format(CultureInfo.InvariantCulture,
                "-hide_banner -nostats -loglevel error -hwaccel cuda -hwaccel_output_format cuda {0}" +
                "-vf \"fps={1},scale_cuda={2}:{3},hwdownload,format={4},format=gray\" -f rawvideo -pix_fmt gray pipe:1",
                input, rate, width, height, mode == "cuda10" ? "p010le" : "nv12");
        }
        return string.Format(CultureInfo.InvariantCulture,
            "-hide_banner -nostats -loglevel error -threads 2 -skip_loop_filter all {0}" +
            "-vf \"fps={1},scale={2}:{3}:flags=area,format=gray\" -filter_threads 1 -f rawvideo -pix_fmt gray pipe:1",
            input, rate, width, height);
    }

    // One ffmpeg run: the frames, or null with ffmpeg's complaint in `error`.
    static byte[] RunFrames(string ffArgs, int timeoutMs, out bool timedOut, out string error)
    {
        var psi = new ProcessStartInfo(_ffmpeg, ffArgs)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true
        };
        var errors = new StringBuilder();
        bool killed = false;
        var ms = new MemoryStream();
        using (var proc = Process.Start(psi))
        {
            try { proc.PriorityClass = ProcessPriorityClass.BelowNormal; } catch { }
            proc.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (errors) { if (errors.Length < 2000) errors.AppendLine(e.Data); } };
            proc.BeginErrorReadLine();
            using (new Timer(_ =>
            {
                killed = true;
                try { if (!proc.HasExited) proc.Kill(); } catch { }
            }, null, timeoutMs, Timeout.Infinite))
            {
                proc.StandardOutput.BaseStream.CopyTo(ms);
                if (!proc.WaitForExit(5000))
                {
                    killed = true;
                    try { proc.Kill(); } catch { }
                }
            }
        }
        timedOut = killed;
        lock (errors) error = errors.ToString();
        return ms.Length > 0 ? ms.ToArray() : null;
    }

    static void HandleFrames(Stream stream, string qs)
    {
        string mediaURL = GetQueryParam(qs, "mediaURL");
        double start, duration, fps;
        int width, height;
        if (string.IsNullOrEmpty(mediaURL)
            || !double.TryParse(GetQueryParam(qs, "start") ?? "0", NumberStyles.Float, CultureInfo.InvariantCulture, out start)
            || !double.TryParse(GetQueryParam(qs, "duration") ?? "60", NumberStyles.Float, CultureInfo.InvariantCulture, out duration)
            || !double.TryParse(GetQueryParam(qs, "fps") ?? "2", NumberStyles.Float, CultureInfo.InvariantCulture, out fps)
            || !int.TryParse(GetQueryParam(qs, "width") ?? "160", NumberStyles.Integer, CultureInfo.InvariantCulture, out width)
            || !int.TryParse(GetQueryParam(qs, "height") ?? "90", NumberStyles.Integer, CultureInfo.InvariantCulture, out height))
        {
            WriteResponse(stream, 400, "text/plain", Encoding.UTF8.GetBytes("Missing or bad parameters"), true);
            return;
        }
        start = Math.Max(0, start);
        duration = Math.Min(FRAMES_MAX_SECONDS, Math.Max(1, duration));
        fps = Math.Min(4, Math.Max(0.25, fps));
        // Even sizes: the GPU scaler and nv12 both need them.
        width = Math.Min(640, Math.Max(32, width)) & ~1;
        height = Math.Min(360, Math.Max(18, height)) & ~1;
        // A read grows with its length: 30 s for the connection and the seek,
        // then a third of a second per second of video.
        int timeoutMs = 30000 + (int)(duration * 330);
        string customHeaders = GetQueryParam(qs, "headers");

        var modes = new List<string>();
        bool tenBit;
        lock (_framesTenBit) tenBit = _framesTenBit.ContainsKey(mediaURL);
        if (_framesCuda >= 0) { if (!tenBit) modes.Add("cuda"); modes.Add("cuda10"); }
        modes.Add("software");
        for (int i = 0; i < modes.Count; i++)
        {
            string mode = modes[i];
            string ffArgs = FramesArgs(mode, start, mediaURL, duration, width, height, fps);
            if (!string.IsNullOrEmpty(customHeaders))
                ffArgs = string.Format("-headers \"{0}\r\n\" {1}", customHeaders, ffArgs);
            bool timedOut;
            string error;
            byte[] frames = RunFrames(ffArgs, timeoutMs, out timedOut, out error);
            if (timedOut)
            {
                WriteResponse(stream, 504, "text/plain", Encoding.UTF8.GetBytes("FFmpeg timed out"), true);
                return;
            }
            if (frames != null)
            {
                if (mode != "software") _framesCuda = 1;
                WriteResponse(stream, 200, "application/octet-stream", frames, true);
                return;
            }
            if (mode == "software") break;
            LogError("[Frames] " + mode + " decode failed, trying the next one: " + FirstLine(error));
            // nv12 refused on download is a 10-bit file: cuda10 is next.
            if (mode == "cuda" && error.IndexOf("hwframe download", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                lock (_framesTenBit)
                {
                    if (_framesTenBit.Count > 64) _framesTenBit.Clear();
                    _framesTenBit[mediaURL] = true;
                }
                continue;
            }
            if (mode == "cuda")
            {
                if (_framesCuda == 0 && GpuSetupError(error)) _framesCuda = -1;
                modes.Remove("cuda10");
                // The host, not the decoder: another decoder would only fail too.
                if (StreamError(error)) break;
            }
        }
        WriteResponse(stream, 502, "text/plain", Encoding.UTF8.GetBytes("Could not read the video"), true);
    }

    static bool GpuSetupError(string error)
    {
        return Regex.IsMatch(error, @"(cuda|cuvid|nvdec|hwaccel|Device creation failed|No device available)", RegexOptions.IgnoreCase);
    }

    static bool StreamError(string error)
    {
        return Regex.IsMatch(error, @"(HTTP error|Server returned|Connection refused|Connection timed out|Invalid data found|No such file)", RegexOptions.IgnoreCase);
    }

    static string FirstLine(string text)
    {
        int nl = text.IndexOf('\n');
        return (nl >= 0 ? text.Substring(0, nl) : text).Trim();
    }

    // GET /scene-cuts?mediaURL=<url>&start=<s>&duration=<s>[&headers=<raw headers>]
    //   -> {"cuts": [<seconds>], "blacks": [[<start>, <end>]]}
    //
    // Hard cuts and black stretches in a few seconds of video, so Skip Intro
    // can land on the first frame of the episode rather than near it. Times
    // are absolute: ffmpeg prints them from the seek point.
    static readonly Regex ScenePts = new Regex(@"pts_time:([\d.]+)", RegexOptions.Compiled);
    static readonly Regex SceneBlack = new Regex(@"black_start:([\d.]+) black_end:([\d.]+)", RegexOptions.Compiled);
    static readonly Regex SceneLuma = new Regex(@"lavfi\.signalstats\.YAVG=([\d.]+)", RegexOptions.Compiled);

    static void HandleSceneCuts(Stream stream, string qs)
    {
        string mediaURL = GetQueryParam(qs, "mediaURL");
        double start, duration;
        if (string.IsNullOrEmpty(mediaURL)
            || !double.TryParse(GetQueryParam(qs, "start") ?? "0", NumberStyles.Float, CultureInfo.InvariantCulture, out start)
            || !double.TryParse(GetQueryParam(qs, "duration") ?? "6", NumberStyles.Float, CultureInfo.InvariantCulture, out duration))
        {
            WriteResponse(stream, 400, "text/plain", Encoding.UTF8.GetBytes("Missing or bad parameters"), true);
            return;
        }
        start = Math.Max(0, start);
        duration = Math.Min(15, Math.Max(1, duration));

        string ffArgs = string.Format(CultureInfo.InvariantCulture,
            // A debrid host can stall mid-read: give up on a silent connection
            // after 8 s and reconnect, rather than hang until the time limit.
            "-hide_banner -nostats -seekable 1 -reconnect 1 -reconnect_streamed 1 -reconnect_delay_max 3 " +
            "-rw_timeout 8000000 -ss {0:0.###} -i \"{1}\" -t {2:0.###} -an -sn " +
            "-vf \"scale=320:-2,signalstats,metadata=print:key=lavfi.signalstats.YAVG," +
            "blackdetect=d=0.04:pix_th=0.10,select='gt(scene,0.25)',showinfo\" -f null -",
            start, mediaURL, duration);
        string customHeaders = GetQueryParam(qs, "headers");
        if (!string.IsNullOrEmpty(customHeaders))
            ffArgs = string.Format("-headers \"{0}\r\n\" {1}", customHeaders, ffArgs);

        var psi = new ProcessStartInfo(_ffmpeg, ffArgs)
        {
            UseShellExecute = false,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
            CreateNoWindow = true
        };
        using (var proc = Process.Start(psi))
        {
            StringBuilder stderrBuf = new StringBuilder();
            proc.ErrorDataReceived += (s, e) => { if (e.Data != null) lock (stderrBuf) stderrBuf.AppendLine(e.Data); };
            proc.BeginErrorReadLine();
            if (!proc.WaitForExit(30000))
            {
                try { proc.Kill(); } catch { }
                WriteResponse(stream, 504, "text/plain", Encoding.UTF8.GetBytes("FFmpeg timed out (30s)"), true);
                return;
            }
            proc.WaitForExit();
            if (proc.ExitCode != 0)
            {
                WriteResponse(stream, 502, "text/plain", Encoding.UTF8.GetBytes("Could not read the video"), true);
                return;
            }
            string stderr;
            lock (stderrBuf) stderr = stderrBuf.ToString();
            var inv = CultureInfo.InvariantCulture;
            var cuts = new StringBuilder();
            var blacks = new StringBuilder();
            var luma = new StringBuilder();
            double frameAt = -1;
            foreach (string line in stderr.Split('\n'))
            {
                Match pts = ScenePts.Match(line);
                if (line.Contains("Parsed_showinfo") && pts.Success)
                    cuts.Append(cuts.Length > 0 ? "," : "").Append((start + double.Parse(pts.Groups[1].Value, inv)).ToString("0.###", inv));
                if (line.Contains("Parsed_metadata"))
                {
                    if (pts.Success) frameAt = start + double.Parse(pts.Groups[1].Value, inv);
                    Match y = SceneLuma.Match(line);
                    if (y.Success && frameAt >= 0)
                        luma.Append(luma.Length > 0 ? "," : "").Append("[").Append(frameAt.ToString("0.###", inv))
                            .Append(",").Append(double.Parse(y.Groups[1].Value, inv).ToString("0.#", inv)).Append("]");
                }
                Match black = SceneBlack.Match(line);
                if (black.Success)
                {
                    double a = start + double.Parse(black.Groups[1].Value, inv);
                    double b = start + double.Parse(black.Groups[2].Value, inv);
                    blacks.Append(blacks.Length > 0 ? "," : "").Append("[").Append(a.ToString("0.###", inv))
                        .Append(",").Append(b.ToString("0.###", inv)).Append("]");
                }
            }
            var json = new StringBuilder("{\"cuts\":[").Append(cuts).Append("],\"blacks\":[").Append(blacks)
                .Append("],\"luma\":[").Append(luma).Append("]}");
            WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes(json.ToString()), true);
        }
    }

    // GET /media-info?mediaURL=<url>[&headers=<raw headers>]
    //   -> {"duration": <seconds|null>, "chapters": [{"start", "end", "title"}]}
    //
    // Duration and embedded chapter markers of a media file. The shell cannot
    // hand mpv's chapter list to the web UI, so Skip Intro reads them here:
    // ffmpeg given an input and no output prints the container's stream table
    // (chapters included) and exits non-zero, which is the expected outcome.
    static void HandleMediaInfo(Stream stream, string qs)
    {
        string mediaURL = GetQueryParam(qs, "mediaURL");
        if (string.IsNullOrEmpty(mediaURL))
        {
            WriteResponse(stream, 400, "text/plain", Encoding.UTF8.GetBytes("Missing mediaURL"), true);
            return;
        }

        string ffArgs = string.Format("-hide_banner -i \"{0}\"", mediaURL);
        string customHeaders = GetQueryParam(qs, "headers");
        if (!string.IsNullOrEmpty(customHeaders))
            ffArgs = string.Format("-headers \"{0}\r\n\" {1}", customHeaders, ffArgs);

        var psi = new ProcessStartInfo(_ffmpeg, ffArgs)
        {
            UseShellExecute = false,
            RedirectStandardError = true,
            StandardErrorEncoding = Encoding.UTF8,
            CreateNoWindow = true
        };

        var proc = Process.Start(psi);
        StringBuilder stderrBuf = new StringBuilder();
        proc.ErrorDataReceived += (s, e) => { if (e.Data != null) stderrBuf.AppendLine(e.Data); };
        proc.BeginErrorReadLine();

        if (!proc.WaitForExit(15000))
        {
            try { proc.Kill(); } catch { }
            WriteResponse(stream, 504, "text/plain", Encoding.UTF8.GetBytes("FFmpeg timed out (15s)"), true);
            return;
        }
        // The timed overload can return before the last stderr lines arrive.
        proc.WaitForExit();

        string json = BuildMediaInfoJson(stderrBuf.ToString());
        if (json == null)
        {
            WriteResponse(stream, 502, "text/plain", Encoding.UTF8.GetBytes("Could not read media info"), true);
            return;
        }
        WriteResponse(stream, 200, "application/json", Encoding.UTF8.GetBytes(json), true);
    }

    // Turns ffmpeg's input dump into the /media-info JSON. Returns null when
    // the dump describes no media at all (unreachable URL, not a media file).
    static string BuildMediaInfoJson(string dump)
    {
        var inv = CultureInfo.InvariantCulture;
        string duration = "null";
        Match dm = Regex.Match(dump, @"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)");
        if (dm.Success)
        {
            double seconds = int.Parse(dm.Groups[1].Value, inv) * 3600
                + int.Parse(dm.Groups[2].Value, inv) * 60
                + double.Parse(dm.Groups[3].Value, inv);
            duration = seconds.ToString("0.###", inv);
        }
        if (!dm.Success && dump.IndexOf("Stream #", StringComparison.Ordinal) < 0) return null;

        var sb = new StringBuilder();
        sb.Append("{\"duration\":").Append(duration).Append(",\"chapters\":[");
        string[] lines = dump.Split('\n');
        bool first = true;
        for (int i = 0; i < lines.Length; i++)
        {
            Match cm = Regex.Match(lines[i], @"Chapter #\d+:\d+: start (-?[\d.]+), end (-?[\d.]+)");
            if (!cm.Success) continue;
            // The chapter's own metadata follows, up to the next chapter or
            // the first stream.
            string title = null;
            for (int j = i + 1; j < lines.Length; j++)
            {
                string t = lines[j].Trim();
                if (t.StartsWith("Chapter #") || t.StartsWith("Stream #")) break;
                Match tm = Regex.Match(t, @"^title\s*:\s*(.*)$");
                if (tm.Success) { title = tm.Groups[1].Value.Trim(); break; }
            }
            if (!first) sb.Append(',');
            first = false;
            sb.Append("{\"start\":").Append(double.Parse(cm.Groups[1].Value, inv).ToString("0.###", inv))
              .Append(",\"end\":").Append(double.Parse(cm.Groups[2].Value, inv).ToString("0.###", inv))
              .Append(",\"title\":");
            if (title == null) sb.Append("null");
            else sb.Append('"').Append(JsonEscape(title)).Append('"');
            sb.Append('}');
        }
        sb.Append("]}");
        return sb.ToString();
    }

    // Red-coloured error line. Shared by extract + (could-be-shared by other
    // callers if we want to swap their plain Console.WriteLine for this).
    static void LogError(string line)
    {
        ConsoleColor prev = Console.ForegroundColor;
        try { Console.ForegroundColor = ConsoleColor.Red; Console.WriteLine(line); }
        finally { Console.ForegroundColor = prev; }
    }

    // ── Downloads ────────────────────────────────────────────
    //
    // The engine (downloads/*.js, embedded in this exe) runs under Stremio's
    // own runtime on :12472 and does the copying. Neo's page reaches it only
    // through /_launcher/downloads/*, where HandleCorsRequest has already
    // checked who is asking; the secret, new at every start, keeps everyone
    // else out of the engine's controls. It ends when its standard input
    // closes, so it can't outlive this process however that ends.

    const int ENGINE_PORT = 12472;
    static Process _engineProc;
    static string _engineSecret;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetDiskFreeSpaceEx(string directory, out ulong freeForUser, out ulong total, out ulong free);

    static string DownloadsDataDir()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "shared", "downloads");
    }

    // Not under "shared": it is 15 GB, and can be fetched again.
    static string AiDir()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "ai");
    }

    // The Videos folder, unless OneDrive has taken it over: it would upload
    // every download, and can leave a file "online-only", so gone on a flight.
    static string DefaultDownloadsDir()
    {
        string videos = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos);
        foreach (string name in new[] { "OneDrive", "OneDriveConsumer", "OneDriveCommercial" })
        {
            string root = Environment.GetEnvironmentVariable(name);
            if (!string.IsNullOrEmpty(root)
                && (videos + "\\").StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) videos = "";
        }
        if (videos == "") videos = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Videos");
        return Path.Combine(videos, "Stremio Neo");
    }

    static void StartDownloadEngine(string stremioDir)
    {
        string runtime = Path.Combine(stremioDir, "stremio-runtime.exe");
        if (!File.Exists(runtime))
        {
            Console.WriteLine("[WARN] Downloads are off: no stremio-runtime.exe in " + stremioDir);
            return;
        }
        string script;
        try { script = ExtractEngine(); }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Downloads are off: " + ex.Message);
            return;
        }
        byte[] random = new byte[32];
        using (var rng = new RNGCryptoServiceProvider()) rng.GetBytes(random);
        _engineSecret = BitConverter.ToString(random).Replace("-", "").ToLowerInvariant();
        new Thread(() => RunDownloadEngine(runtime, script, stremioDir)) { IsBackground = true }.Start();
    }

    // Written out at every start, so an updated launcher brings its own engine.
    static string ExtractEngine()
    {
        string dir = Path.Combine(DownloadsDataDir(), "engine");
        Directory.CreateDirectory(dir);
        var assembly = System.Reflection.Assembly.GetExecutingAssembly();
        const string prefix = "downloads.";
        // All that downloads/launcher.rsp put in; "ai/worker.py" goes in a folder.
        foreach (string resourceName in assembly.GetManifestResourceNames())
        {
            if (!resourceName.StartsWith(prefix, StringComparison.Ordinal)) continue;
            string target = Path.Combine(dir, resourceName.Substring(prefix.Length).Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            using (var resource = assembly.GetManifestResourceStream(resourceName))
            using (var file = File.Create(target)) resource.CopyTo(file);
        }
        string script = Path.Combine(dir, "server.js");
        if (assembly.GetManifestResourceInfo(prefix + "server.js") == null) throw new InvalidOperationException("this build has no download engine");
        return script;
    }

    // Keeps the engine running: KillStremioShell can take it down with the
    // rest of Stremio's processes, and a crash should only cost a few seconds.
    static void RunDownloadEngine(string runtime, string script, string stremioDir)
    {
        int quickExits = 0;
        while (_shutdown == 0 && quickExits < 6)
        {
            var ran = Stopwatch.StartNew();
            try
            {
                var psi = new ProcessStartInfo(runtime, "\"" + script + "\"")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = new UTF8Encoding(false),
                    StandardErrorEncoding = new UTF8Encoding(false)
                };
                psi.EnvironmentVariables["NEO_SECRET"] = _engineSecret;
                psi.EnvironmentVariables["NEO_DATA_DIR"] = DownloadsDataDir();
                psi.EnvironmentVariables["NEO_DOWNLOADS_DIR"] = DefaultDownloadsDir();
                // Remaster (downloads/remaster.js): where its AI goes, and ffmpeg.
                psi.EnvironmentVariables["NEO_AI_DIR"] = AiDir();
                psi.EnvironmentVariables["NEO_TOOLS_DIR"] = stremioDir;
                var proc = Process.Start(psi);
                _engineProc = proc;
                new Thread(() =>
                {
                    try
                    {
                        string error;
                        while ((error = proc.StandardError.ReadLine()) != null) Console.WriteLine("[downloads] " + error);
                    }
                    catch { }
                }) { IsBackground = true }.Start();
                string line;
                while ((line = proc.StandardOutput.ReadLine()) != null)
                {
                    if (line.StartsWith("@free ", StringComparison.Ordinal)) AnswerFreeSpace(proc, line);
                    else if (line.StartsWith("@awake ", StringComparison.Ordinal)) KeepAwake(line == "@awake 1");
                    else Console.WriteLine("[downloads] " + line);
                }
                proc.WaitForExit();
            }
            catch (Exception ex)
            {
                Console.WriteLine("[WARN] Download engine: " + ex.Message);
            }
            KeepAwake(false);
            if (_shutdown != 0) return;
            quickExits = ran.ElapsedMilliseconds > 60000 ? 1 : quickExits + 1;
            Thread.Sleep(1500 * quickExits);
        }
        if (_shutdown == 0) Console.WriteLine("[WARN] Downloads are off: the engine keeps stopping");
    }

    [DllImport("kernel32.dll")]
    static extern uint SetThreadExecutionState(uint flags);

    // "@awake 1": the engine has hours of work (a remaster), and Windows must
    // not put the PC to sleep over it. The screen may go off. It holds for the
    // thread that asks, so always the same one does.
    static void KeepAwake(bool on)
    {
        const uint continuous = 0x80000000, system = 0x00000001;
        SetThreadExecutionState(on ? continuous | system : continuous);
    }

    // "@free <number> <folder>" -> "<number> <bytes, or -1>". The runtime
    // Stremio ships can't look this up itself.
    static void AnswerFreeSpace(Process proc, string line)
    {
        string[] parts = line.Split(new[] { ' ' }, 3);
        if (parts.Length < 3) return;
        long bytes = -1;
        try
        {
            string dir = parts[2];
            while (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) dir = Path.GetDirectoryName(dir);
            ulong freeForUser, total, free;
            if (!string.IsNullOrEmpty(dir) && GetDiskFreeSpaceEx(dir, out freeForUser, out total, out free))
                bytes = (long)Math.Min(freeForUser, (ulong)long.MaxValue);
        }
        catch { }
        proc.StandardInput.WriteLine(parts[1] + " " + bytes);
        proc.StandardInput.Flush();
    }

    static void StopDownloadEngine()
    {
        var proc = _engineProc;
        if (proc == null) return;
        try
        {
            if (proc.HasExited) return;
            // Lets it save where it got to.
            proc.StandardInput.Close();
            if (!proc.WaitForExit(4000)) proc.Kill();
        }
        catch { }
    }

    // Asks the engine. Returns its status, or 503 when it isn't up.
    static int CallEngine(string method, string pathAndQuery, string body, out string json)
    {
        json = "{\"error\":\"starting\"}";
        if (_engineSecret == null) { json = "{\"error\":\"unavailable\"}"; return 503; }
        try
        {
            var wr = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + ENGINE_PORT + "/api/" + pathAndQuery);
            wr.Method = method;
            wr.Proxy = null;
            wr.Timeout = 240000;
            wr.ServicePoint.Expect100Continue = false;
            wr.ServicePoint.ConnectionLimit = 20;
            wr.Headers["X-Neo-Secret"] = _engineSecret;
            if (method == "POST")
            {
                byte[] bytes = Encoding.UTF8.GetBytes(body ?? "");
                wr.ContentType = "application/json";
                wr.ContentLength = bytes.Length;
                using (var rs = wr.GetRequestStream()) rs.Write(bytes, 0, bytes.Length);
            }
            HttpWebResponse resp;
            try { resp = (HttpWebResponse)wr.GetResponse(); }
            catch (WebException wex)
            {
                resp = wex.Response as HttpWebResponse;
                if (resp == null) return 503;
            }
            using (resp)
            using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                json = reader.ReadToEnd();
                return (int)resp.StatusCode;
            }
        }
        catch { return 503; }
    }

    // /_launcher/downloads/<rest> -> the engine's /api/<rest>.
    static void HandleDownloads(Stream stream, string method, string path, Dictionary<string, string> reqHeaders, string origin)
    {
        const int maxBody = 8 * 1024 * 1024;
        string rest = path.Substring("/_launcher/downloads/".Length);
        string json;
        int status;
        string length;
        int bodyLength;
        if (method != "GET" && method != "POST" && method != "DELETE") { status = 405; json = "{\"error\":\"bad-request\"}"; }
        else if (reqHeaders.TryGetValue("Content-Length", out length) && (!int.TryParse(length, out bodyLength) || bodyLength > maxBody)) { status = 400; json = "{\"error\":\"too-big\"}"; }
        else
        {
            string body = method == "POST" ? ReadRequestBody(stream, reqHeaders) : null;
            if (rest == "choose-folder" && method == "POST")
            {
                string folder = ChooseFolder();
                if (folder == null) { status = 200; json = "{\"cancelled\":true}"; }
                else status = CallEngine("POST", "settings", "{\"folder\":\"" + JsonEscape(folder) + "\"}", out json);
            }
            else status = CallEngine(method, rest, body, out json);
        }
        WriteResponse(stream, status, "application/json", Encoding.UTF8.GetBytes(json), origin);
    }

    class WindowHandle : System.Windows.Forms.IWin32Window
    {
        readonly IntPtr _handle;
        public WindowHandle(IntPtr handle) { _handle = handle; }
        public IntPtr Handle { get { return _handle; } }
    }

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    static int _choosing = 0;

    // Windows' own folder picker, over the Stremio window. null when cancelled
    // or already open.
    static string ChooseFolder()
    {
        if (Interlocked.Exchange(ref _choosing, 1) == 1) return null;
        string chosen = null;
        try
        {
            IntPtr owner = GetForegroundWindow();
            var thread = new Thread(() =>
            {
                using (var dialog = new System.Windows.Forms.FolderBrowserDialog())
                {
                    dialog.Description = "Where should Stremio Neo save downloads?";
                    dialog.ShowNewFolderButton = true;
                    if (dialog.ShowDialog(new WindowHandle(owner)) == System.Windows.Forms.DialogResult.OK) chosen = dialog.SelectedPath;
                }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
        }
        catch (Exception ex) { Console.WriteLine("[WARN] Folder picker: " + ex.Message); }
        finally { Interlocked.Exchange(ref _choosing, 0); }
        return string.IsNullOrEmpty(chosen) ? null : chosen;
    }

    // ── Carrying on after the window closes ──────────────────

    // What the engine can still finish without the page. false when there is
    // nothing, or the person hasn't asked for it to carry on.
    static bool DownloadsLeft(out int active, out int percent)
    {
        active = 0;
        percent = 0;
        _trayText = null;
        string json;
        if (CallEngine("GET", "summary", null, out json) != 200) return false;
        Match count = Regex.Match(json, "\"active\":(\\d+)");
        Match done = Regex.Match(json, "\"percent\":(\\d+)");
        if (!count.Success || !Regex.IsMatch(json, "\"keepRunning\":true")) return false;
        active = int.Parse(count.Groups[1].Value);
        if (done.Success) percent = int.Parse(done.Groups[1].Value);
        Match text = Regex.Match(json, "\"text\":\"([\\w ,%.]{1,50})\"");
        if (text.Success) _trayText = "Stremio Neo: " + text.Groups[1].Value;
        return active > 0;
    }

    // What the engine wants said instead: a remaster takes hours and is no download.
    static string _trayText;

    static string TrayText(int active, int percent)
    {
        if (_trayText != null) return _trayText;
        return "Stremio Neo: " + active + (active == 1 ? " download" : " downloads") + " left, " + percent + "%";
    }

    // An icon by the clock until the queue is empty or the person quits.
    // Opening Neo again ends this process (KillExisting) and takes over.
    static void FinishDownloadsInTray()
    {
        int active, percent;
        if (!DownloadsLeft(out active, out percent)) return;
        var thread = new Thread(() =>
        {
            using (var icon = new System.Windows.Forms.NotifyIcon())
            using (var menu = new System.Windows.Forms.ContextMenuStrip())
            using (var timer = new System.Windows.Forms.Timer())
            {
                string neo = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "StremioLauncherFULL", "StremioNeo.exe");
                Action openNeo = () =>
                {
                    try { if (File.Exists(neo)) Process.Start(neo); }
                    catch (Exception ex) { Console.WriteLine("[WARN] Could not open Neo: " + ex.Message); }
                };
                menu.Items.Add("Open Stremio Neo", null, delegate { openNeo(); });
                menu.Items.Add("Stop and quit", null, delegate { System.Windows.Forms.Application.ExitThread(); });
                try { icon.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Process.GetCurrentProcess().MainModule.FileName); }
                catch { icon.Icon = System.Drawing.SystemIcons.Application; }
                icon.ContextMenuStrip = menu;
                icon.Text = TrayText(active, percent);
                icon.DoubleClick += delegate { openNeo(); };
                icon.Visible = true;
                icon.ShowBalloonTip(5000, _trayText != null ? "Still enhancing" : "Still downloading", TrayText(active, percent), System.Windows.Forms.ToolTipIcon.None);
                int misses = 0;
                timer.Interval = 5000;
                timer.Tick += delegate
                {
                    int left, done;
                    if (DownloadsLeft(out left, out done))
                    {
                        misses = 0;
                        icon.Text = TrayText(left, done);
                    }
                    // Twice, in case the engine was only just restarting.
                    else if (++misses >= 2) System.Windows.Forms.Application.ExitThread();
                };
                timer.Start();
                System.Windows.Forms.Application.Run();
                icon.Visible = false;
            }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
    }

    // ── CORS Proxy ───────────────────────────────────────────

    static void CorsAcceptLoop()
    {
        while (true)
        {
            TcpClient client;
            try { client = _corsTcp.AcceptTcpClient(); }
            catch (Exception ex)
            {
                Console.WriteLine("[CORS] Accept loop ended: " + ex.Message);
                break;
            }
            var c = client;
            ThreadPool.QueueUserWorkItem(_ => HandleCorsRequest(c));
        }
    }

    static void HandleCorsRequest(TcpClient client)
    {
        try
        {
            using (client)
            using (var stream = client.GetStream())
            {
                stream.ReadTimeout = 10000;
                string method, path, qs;
                Dictionary<string, string> reqHeaders;
                ReadHttpRequest(stream, out method, out path, out qs, out reqHeaders);

                // Internal launcher control endpoints — handled here instead
                // of being proxied to the streaming server, and only for
                // Neo's own pages, preflights included.
                if (path.StartsWith("/_launcher/", StringComparison.Ordinal))
                {
                    string origin = AllowedLauncherOrigin(reqHeaders);
                    if (origin == null || IsRelayed(client))
                        RefuseRequest(client, stream);
                    else if (method == "OPTIONS")
                        WriteResponse(stream, 204, null, null, origin);
                    else
                    {
                        _pageLoaded = true;
                        HandleLauncherControl(stream, method, path, qs, reqHeaders, origin);
                    }
                    return;
                }

                if (method == "OPTIONS")
                {
                    WriteResponse(stream, 204, null, null, true);
                    return;
                }

                string pathAndQuery = string.IsNullOrEmpty(qs) ? path : path + "?" + qs;
                string targetUrl = "http://127.0.0.1:11470" + pathAndQuery;

                var wr = (HttpWebRequest)WebRequest.Create(targetUrl);
                wr.Method = method;
                wr.Timeout = 120000;
                wr.ServicePoint.Expect100Continue = false;

                string ct;
                if (reqHeaders.TryGetValue("Content-Type", out ct))
                    wr.ContentType = ct;

                // Forward the Range request header. HttpWebRequest treats Range
                // as a restricted header (setting it via Headers[] throws), so
                // parse "bytes=A-B" and use AddRange. Without this the upstream
                // answers 200 + full size instead of 206 + Content-Range, which
                // breaks auto-pick copyright preflight (it can't see the tiny
                // stub size) and degrades player seeking.
                string rangeHeader;
                if (reqHeaders.TryGetValue("Range", out rangeHeader) && !string.IsNullOrEmpty(rangeHeader))
                {
                    try
                    {
                        string spec = rangeHeader.Trim();
                        if (spec.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
                            spec = spec.Substring(6);
                        string firstRange = spec.Split(',')[0].Trim();
                        int dash = firstRange.IndexOf('-');
                        if (dash >= 0)
                        {
                            string fromStr = firstRange.Substring(0, dash).Trim();
                            string toStr = firstRange.Substring(dash + 1).Trim();
                            long from, to;
                            if (fromStr.Length > 0 && toStr.Length > 0
                                && long.TryParse(fromStr, out from) && long.TryParse(toStr, out to))
                                wr.AddRange(from, to);
                            else if (fromStr.Length > 0 && long.TryParse(fromStr, out from))
                                wr.AddRange(from);
                            else if (toStr.Length > 0 && long.TryParse(toStr, out to))
                                wr.AddRange("bytes", -to);
                        }
                    }
                    catch { /* unparseable Range → proceed without it */ }
                }

                if (method != "GET" && method != "HEAD")
                {
                    string clStr;
                    int contentLen = 0;
                    if (reqHeaders.TryGetValue("Content-Length", out clStr))
                        int.TryParse(clStr, out contentLen);

                    if (contentLen > 0)
                    {
                        byte[] body = new byte[contentLen];
                        int read = 0;
                        while (read < contentLen)
                        {
                            int n = stream.Read(body, read, contentLen - read);
                            if (n <= 0) break;
                            read += n;
                        }
                        using (var rs = wr.GetRequestStream())
                            rs.Write(body, 0, read);
                    }
                }

                HttpWebResponse upstream;
                try
                {
                    upstream = (HttpWebResponse)wr.GetResponse();
                }
                catch (WebException wex)
                {
                    upstream = wex.Response as HttpWebResponse;
                    if (upstream == null)
                    {
                        WriteResponse(stream, 502, "text/plain", Encoding.UTF8.GetBytes("Bad Gateway"), true);
                        return;
                    }
                }

                using (upstream)
                {
                    // Build response with CORS headers
                    var sb = new StringBuilder();
                    sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", (int)upstream.StatusCode, upstream.StatusDescription);
                    sb.Append("Access-Control-Allow-Origin: *\r\n");
                    // Expose range headers so cross-origin fetch() (the web UI on
                    // GitHub Pages talking to this loopback proxy) can actually
                    // read them. Content-Length is CORS-safelisted, but
                    // Content-Range / Accept-Ranges are not without this.
                    sb.Append("Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, Content-Type\r\n");
                    // PNA: allow public-origin web UI to reach this loopback proxy.
                    sb.Append("Access-Control-Allow-Private-Network: true\r\n");
                    if (upstream.ContentType != null)
                        sb.AppendFormat("Content-Type: {0}\r\n", upstream.ContentType);
                    if (upstream.ContentLength >= 0)
                        sb.AppendFormat("Content-Length: {0}\r\n", upstream.ContentLength);
                    // Forward range headers so partial-content responses (206)
                    // carry the total size and seeking works through the proxy.
                    string upstreamContentRange = upstream.Headers["Content-Range"];
                    if (!string.IsNullOrEmpty(upstreamContentRange))
                        sb.AppendFormat("Content-Range: {0}\r\n", upstreamContentRange);
                    string upstreamAcceptRanges = upstream.Headers["Accept-Ranges"];
                    if (!string.IsNullOrEmpty(upstreamAcceptRanges))
                        sb.AppendFormat("Accept-Ranges: {0}\r\n", upstreamAcceptRanges);
                    sb.Append("Connection: close\r\n");
                    sb.Append("\r\n");

                    byte[] header = Encoding.ASCII.GetBytes(sb.ToString());
                    stream.Write(header, 0, header.Length);

                    using (var us = upstream.GetResponseStream())
                    {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = us.Read(buf, 0, buf.Length)) > 0)
                            stream.Write(buf, 0, n);
                    }
                }
            }
        }
        catch { }
    }
}
