// StremioLauncherFULL — lightweight bootstrapper + launcher.
//
// A small exe (~30 KB) that on first run downloads Prowlarr, portable Node,
// and the incognito addon from known URLs, extracts them to
// %LOCALAPPDATA%\StremioLauncherFULL\<version>\, then starts all services.
// Subsequent runs skip downloads and go straight to launching.
//
// It also keeps Stremio Neo's own copy of the official Stremio app in
// %LOCALAPPDATA%\StremioLauncherFULL\stremio\ (see EnsurePrivateStremio), so
// nobody has to install Stremio separately.
//
// Deployable via GitHub Pages alongside the web UI. No CI required — compile
// locally with:
//   csc.exe /target:winexe /out:StremioLauncherFULL.exe ^
//           /r:System.IO.Compression.dll ^
//           /r:System.IO.Compression.FileSystem.dll ^
//           StremioLauncherFULL.cs
//
// Ports (all loopback):
//   7000  — adult addon          9696  — Prowlarr       8191  — FlareSolverr
//   11470 — streaming server     12470 — CORS proxy     12471 — audio extract
using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class StremioLauncherFULL
{
    // ── Version & download URLs ──────────────────────────────
    // Bump PAYLOAD_VERSION whenever you update these URLs so users re-download.
    // NOTE: Prowlarr config (indexers, API keys, app profiles) lives in the
    // SHARED dir, NOT under this version. Bumping the version does NOT cost
    // the user their Prowlarr setup — see `sharedProwlarrData` below.
    const string PAYLOAD_VERSION = "1.6.1";

    // The launcher checks https://.../StremioLauncherFULL.version on every
    // start. If the remote string differs from this constant, it self-replaces
    // with the freshly-downloaded exe and relaunches. Bump this whenever you
    // ship a new StremioLauncherFULL.exe — and update the same value in the
    // version file deployed to gh-pages (the deploy script handles this).
    const string LAUNCHER_VERSION = "2026-12-22-downloads-4";

    // Bump BASE_LAUNCHER_VERSION whenever StremioLauncher.exe changes. We
    // write this string into <rootDir>\StremioLauncher.version on a fresh
    // install AND on every successful update; on every start, if the value
    // on disk differs we re-download just the base launcher. This is the
    // same pattern as ADDON_VERSION below — small targeted update, no
    // full re-install.
    const string BASE_LAUNCHER_VERSION = "2026-12-22-downloads-4";

    // Bump ADDON_VERSION on every addon code change. The launcher checks
    // <rootDir>\stremio-adult-addon\.addon-version against this on every
    // start; on mismatch it re-downloads/extracts JUST the addon zip
    // (~5MB, a few seconds) instead of forcing a full re-download via
    // PAYLOAD_VERSION bump (~200MB). This is what makes "deploy a new
    // addon" actually take effect on existing installs — the prior
    // launcher only extracted the addon on first run, so users who'd
    // already initialised stayed on stale buggy code forever.
    const string ADDON_VERSION = "2026-11-23-incognito-favcache";

    // Portable Node.js — just need node.exe for the addon
    const string NODE_URL = "https://nodejs.org/dist/v20.18.1/node-v20.18.1-win-x64.zip";
    // Prowlarr (portable, .NET-included build)
    const string PROWLARR_URL = "https://github.com/Prowlarr/Prowlarr/releases/download/v1.28.2.4885/Prowlarr.master.1.28.2.4885.windows-core-x64.zip";
    // FlareSolverr — Cloudflare/DDoS-GUARD bypass proxy. Prowlarr uses this via
    // its Indexer Proxy setting (Settings → Indexers → Indexer Proxies →
    // add FlareSolverr, host http://127.0.0.1:8191/) so indexers behind CF
    // challenges (most adult indexers do) work from a cold start.
    const string FLARESOLVERR_URL = "https://github.com/FlareSolverr/FlareSolverr/releases/download/v3.3.21/flaresolverr_windows_x64.zip";
    // Addon zip hosted on GitHub Pages alongside the web UI
    const string ADDON_URL = "https://jeromenicholas07.github.io/stremio-neo/stremio-adult-addon.zip";
    // Base launcher (also on Pages)
    const string BASE_LAUNCHER_URL = "https://jeromenicholas07.github.io/stremio-neo/StremioLauncher.exe";
    // Self-update endpoints
    const string LAUNCHER_VERSION_URL = "https://jeromenicholas07.github.io/stremio-neo/StremioNeo.version";
    const string LAUNCHER_EXE_URL = "https://jeromenicholas07.github.io/stremio-neo/StremioNeo.exe";

    const int PROWLARR_PORT = 9696;
    const int ADDON_PORT = 7000;
    const int FLARESOLVERR_PORT = 8191;

    // Authenticode subject on every official Stremio binary. We only execute a
    // Stremio installer if it's signed by this publisher — see
    // CheckStremioAppUpdate and InstallStremioFresh.
    const string STREMIO_SIGNER = "Smart Code OOD";
    // Stremio's installer is ~73MB and unpacks a 115MB libmpv; five minutes is
    // slow-disk headroom, not an expected duration.
    const int STREMIO_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

    // Stremio's own update service, the one stremio-shell-ng asks. It names a
    // descriptor that lists the current Windows installer and its sha256.
    const string STREMIO_UPDATE_URL = "https://www.strem.io/updater/check?product=stremio-shell-ng";
    // The only host an installer is fetched from.
    const string STREMIO_DOWNLOAD_HOST = "dl.strem.io";
    // Used when the update service can't be reached.
    const string STREMIO_FALLBACK_SETUP_URL = "https://dl.strem.io/stremio-shell-ng/v5.0.29/StremioSetup-v5.0.29_x64.exe";
    const string STREMIO_FALLBACK_SETUP_SHA256 = "3ab2ca140026cd02b28dce81df1b5cd84d38e688119c4361fa2e2e518ebe13b3";
    // Stremio's installer (Inno Setup, fixed AppId) registers every install
    // under this one key: the "Stremio" entry in Installed apps.
    const string STREMIO_UNINSTALL_KEY = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{DD3870DA-AF3C-4C73-B010-72944AB610C6}_is1";
    // Written last into Neo's Stremio folder; StremioLauncher.cs checks for it.
    const string STREMIO_READY_MARKER = ".neo-ready";

    static Process _prowlarrProc;
    static Process _addonProc;
    static Process _flaresolverrProc;
    static Process _baseProc;

    // Hold the console open on exit so the user can read any output/errors.
    // Double-clicking the exe otherwise closes the window the instant Main
    // returns, which is how most users launch it.
    static int ExitWithPause(int code)
    {
        Console.WriteLine();
        Console.WriteLine("(press any key to close this window)");
        try { Console.ReadKey(true); } catch { /* no console attached */ }
        return code;
    }

    // ── Debug console (winexe by default — no terminal popup) ──
    // Compiled with /target:winexe so the bootstrapper runs without a
    // console window. If the "Debug" toggle is on (flag file present), we
    // attach a console at startup so the user can see service logs.
    [DllImport("kernel32.dll")]
    static extern bool AllocConsole();

    static string DebugFlagPath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL", "debug.flag");
    }

    // The Incognito stack (Prowlarr, FlareSolverr, the Node addon) is opt-in:
    // absent flag file = off, which is what a fresh install gets. The flag is
    // written by the Settings toggle via the base launcher's
    // /_launcher/incognito endpoint. Read once at startup, so flipping the
    // toggle lands on the next launch rather than mid-session.
    static bool IncognitoEnabled()
    {
        try
        {
            return File.Exists(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "StremioLauncherFULL", "incognito.flag"));
        }
        catch { return false; }
    }

    static void TryAttachDebugConsole()
    {
        try
        {
            if (!File.Exists(DebugFlagPath())) return;
            if (!AllocConsole()) return;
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

        // TLS 1.2 required for GitHub / nodejs.org downloads
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;

        // Started for a stremio:// link (an add-on's Install button, an "open
        // in Stremio" link; see EnsureStremioProtocol). With Neo already
        // open, hand the link to it and stop here; otherwise start Neo as
        // usual and it opens the link once it's up.
        string link = StremioLink(args);
        if (link != null && ForwardToRunningShell(link)) return 0;

        // Check for self-update FIRST. If a new build is available we
        // download it, swap in over our own exe, and relaunch — by the time
        // we get past this call we're either on the current version or
        // running with the latest one. Failures are non-fatal and silent.
        if (CheckSelfUpdate())
        {
            // Self-update spawned a swap-and-relaunch script and we should exit
            // immediately so the script can replace our exe.
            return 0;
        }

        string appRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "StremioLauncherFULL");

        // Neo's own Stremio: first bring it up to any release the shell staged
        // into %TEMP% on an earlier run, then make sure it exists at all (a
        // failed update leaves no ready marker, so the setup redoes it). Then
        // (re)claim the Start Menu shortcuts. Order matters: Stremio's
        // installer writes "Stremio.lnk" for its own shell, so the shortcut
        // pass has to come after it to undo that in the same launch.
        CheckStremioAppUpdate(appRoot);
        bool ownStremio = EnsurePrivateStremio(appRoot);
        if (!ownStremio && FindRegularStremioDir() == null)
        {
            ShowError("Stremio Neo couldn't finish setting up.\n\n"
                + "Check your internet connection, then open Stremio Neo again.");
            return 1;
        }
        string home = LauncherHome(appRoot);
        EnsureShortcuts(home);
        EnsureStremioProtocol(home, appRoot);
        string rootDir = Path.Combine(appRoot, PAYLOAD_VERSION);
        // Shared state that must survive version bumps. Prowlarr's DB holds
        // the user's configured indexers, API keys, and app-sync profiles —
        // losing it on every upgrade means re-adding ~20 indexers by hand.
        string sharedDir = Path.Combine(appRoot, "shared");
        string sharedProwlarrData = Path.Combine(sharedDir, "prowlarr-data");
        string marker = Path.Combine(rootDir, ".ready");
        // Read once, up front: every decision below about Prowlarr,
        // FlareSolverr, Node and the addon keys off this one value, and it
        // must not change halfway through a launch.
        bool incognito = IncognitoEnabled();

        Console.WriteLine("=== Stremio Neo launcher " + LAUNCHER_VERSION + " (payload " + PAYLOAD_VERSION + ") ===");
        Console.WriteLine("Install root: " + rootDir);
        Console.WriteLine("Shared data:  " + sharedDir);
        Console.WriteLine("Incognito:    " + (incognito ? "on" : "off (default)"));
        Console.WriteLine();

        // Put ourselves + all children into a Win32 Job Object with
        // KILL_ON_JOB_CLOSE so that when THIS process dies — by any means,
        // including the user clicking the X on the console window or
        // taskkill /F — the kernel guarantees every child dies too. This
        // replaces the fragile ProcessExit / CancelKeyPress hooks which
        // silently miss those shutdown paths.
        InitJobObject();

        if (!File.Exists(marker))
        {
            Console.WriteLine("First run — downloading bundled components...");
            Console.WriteLine("(this only happens once, future launches will be instant)");
            Console.WriteLine();
            try
            {
                Directory.CreateDirectory(rootDir);
                DownloadFile("StremioLauncher.exe", BASE_LAUNCHER_URL, Path.Combine(rootDir, "StremioLauncher.exe"));

                // The Incognito payload is ~200MB of Node + Prowlarr +
                // FlareSolverr + addon. With the feature off — the default —
                // none of it is fetched, so a fresh install is a few hundred KB.
                // EnsureIncognitoPayload below fills it in if the user ever
                // turns the toggle on, so .ready no longer implies "everything
                // is present", only "the base install completed".
                if (incognito) DownloadIncognitoPayload(rootDir);

                File.WriteAllText(marker, DateTime.UtcNow.ToString("o"));
                Console.WriteLine();
                Console.WriteLine("[OK] Install complete");
                Console.WriteLine();
            }
            catch (Exception ex)
            {
                Console.WriteLine();
                Console.WriteLine("[FATAL] Download/extraction failed: " + ex.Message);
                Console.WriteLine();
                Console.WriteLine("Check your internet connection and try again.");
                Console.WriteLine("To force re-download, delete: " + rootDir);
                return ExitWithPause(1);
            }
        }

        // An install that was created with Incognito off has no payload on
        // disk. If the toggle has since been turned on, fetch the missing
        // pieces now rather than making the user reinstall.
        if (incognito) EnsureIncognitoPayload(rootDir);

        // Resolve extracted paths.
        // Node zip extracts to node-v20.18.1-win-x64\ — we need to find node.exe
        string nodeExe = FindFile(rootDir, "node", "node.exe");
        // Prowlarr zip may extract to Prowlarr\ subfolder or flat
        string prowlarrExe = FindFile(rootDir, "prowlarr", "Prowlarr.exe");
        string prowlarrDataDir = sharedProwlarrData;
        // FlareSolverr zip extracts to flaresolverr\flaresolverr.exe
        string flaresolverrExe = FindFile(rootDir, "flaresolverr", "flaresolverr.exe");
        string addonEntry = FindFile(rootDir, "stremio-adult-addon", "index.js");
        string baseExe = Path.Combine(rootDir, "StremioLauncher.exe");

        // Free ports FIRST so any Prowlarr from an older launcher releases
        // its DB file before migration tries to copy it. The job object
        // guarantees OUR children die with us, but older pre-job-object
        // launchers (1.5.2 and earlier) could leak orphans. Same story for
        // FlareSolverr — it spawns a persistent Chromium that keeps :8191
        // held long after the parent dies on a crash.
        KillByPort(PROWLARR_PORT);
        KillByPort(ADDON_PORT);
        KillByPort(FLARESOLVERR_PORT);

        // Auto-update the base launcher if its version constant has moved.
        // KillByPort already freed the audio/CORS ports above so any running
        // copy from a previous start has released its file lock.
        EnsureBaseLauncherUpToDate(rootDir);

        // Auto-update just the addon if the deployed version differs from
        // what's on disk. Runs AFTER KillByPort so the addon process can't
        // hold a file lock on its own files mid-replace. This is what makes
        // "deploy a new addon" actually take effect on existing installs;
        // without it, a pre-existing .ready marker means the addon is only
        // ever extracted once.
        if (incognito)
        {
            EnsureAddonUpToDate(rootDir);

            // Re-resolve the addon entry path now in case we just re-extracted
            // (extraction may produce a slightly different layout depending on
            // how the zip is structured).
            addonEntry = FindFile(rootDir, "stremio-adult-addon", "index.js");
        }

        // Prowlarr data: ALWAYS the shared dir, regardless of PAYLOAD_VERSION.
        // If this is a first install on a machine that previously ran an
        // older version, migrate that version's DB over so the user keeps
        // all their indexers and settings. Runs after KillByPort so the
        // source DB isn't locked.
        if (incognito)
        {
            Directory.CreateDirectory(sharedProwlarrData);
            MigrateProwlarrDataIfNeeded(appRoot, sharedProwlarrData);
        }

        Console.CancelKeyPress += delegate { Shutdown(); };
        AppDomain.CurrentDomain.ProcessExit += delegate { Shutdown(); };

        // Background-start every sidecar and launch Stremio immediately. The
        // per-service WaitForPort runs in its own thread purely for logging
        // (so the user sees "Prowlarr ready" when it actually comes up). The
        // addon registers itself with Stremio asynchronously, and Prowlarr's
        // initial indexer health checks only matter once the user actually
        // searches — both can happen comfortably after Stremio is on screen.
        if (!incognito)
        {
            Console.WriteLine("Incognito is off — skipping FlareSolverr, Prowlarr and the addon.");
            Console.WriteLine("(turn it on in Settings → Modern UI if you want them)");
        }
        else
        {
            if (flaresolverrExe != null)
            {
                StartFlareSolverr(flaresolverrExe);
                WaitForPortAsync(FLARESOLVERR_PORT, "FlareSolverr", 40);
            }
            else
            {
                Console.WriteLine("[WARN] flaresolverr.exe not found in " + Path.Combine(rootDir, "flaresolverr"));
            }

            if (prowlarrExe != null)
            {
                StartProwlarr(prowlarrExe, prowlarrDataDir);
                WaitForPortAsync(PROWLARR_PORT, "Prowlarr", 60);
            }
            else
            {
                Console.WriteLine("[WARN] Prowlarr.exe not found in " + Path.Combine(rootDir, "prowlarr"));
            }

            if (addonEntry != null && nodeExe != null)
            {
                StartAddon(nodeExe, addonEntry, prowlarrDataDir);
                WaitForPortAsync(ADDON_PORT, "Incognito addon", 20);
            }
            else
            {
                if (nodeExe == null) Console.WriteLine("[WARN] node.exe not found in " + Path.Combine(rootDir, "node"));
                if (addonEntry == null) Console.WriteLine("[WARN] index.js not found in " + Path.Combine(rootDir, "stremio-adult-addon"));
            }
        }

        // Start base launcher
        if (!File.Exists(baseExe))
        {
            Console.WriteLine("[FATAL] StremioLauncher.exe missing from " + rootDir);
            Shutdown();
            return ExitWithPause(1);
        }

        try
        {
            var psi = new ProcessStartInfo(baseExe, link != null ? "\"" + link + "\"" : "")
            {
                UseShellExecute = false,
                CreateNoWindow = false,
                WorkingDirectory = rootDir
            };
            _baseProc = Process.Start(psi);
            AddToJob(_baseProc);
            Console.WriteLine("[OK] Launched StremioLauncher (PID " + _baseProc.Id + ")");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[FATAL] Failed to start base launcher: " + ex.Message);
            Shutdown();
            return ExitWithPause(1);
        }

        // Second pass over the shortcuts once Stremio is up: at start-up the
        // Start menu may still hold the shortcut it was launched from (see
        // WriteShortcut), and a launcher moving out of Stremio's folder must
        // not leave them pointing at a file a Stremio uninstall deletes.
        string ownExe = null;
        try { ownExe = Process.GetCurrentProcess().MainModule.FileName; } catch { }
        var shortcutPass = new Thread(() =>
        {
            // Never let this throw: an unhandled exception on a thread ends the
            // launcher, and Stremio (in its job object) with it.
            try
            {
                Thread.Sleep(30000);
                if (home != null && ownExe != null && !SamePath(ownExe, home)) RepointShortcuts(ownExe, home);
                EnsureShortcuts(home);
            }
            catch (Exception ex)
            {
                Console.WriteLine("[shortcut] WARN: second pass — " + ex.Message);
            }
        });
        shortcutPass.IsBackground = true;
        shortcutPass.Start();

        _baseProc.WaitForExit();
        Console.WriteLine("Base launcher exited with code " + _baseProc.ExitCode);
        Shutdown();
        // Always pause so users see output when Stremio quits — otherwise
        // double-clickers never get to read why things ended.
        return ExitWithPause(_baseProc.ExitCode);
    }

    // ── Download helpers ─────────────────────────────────────

    static void DownloadFile(string label, string url, string destPath)
    {
        Console.Write("  Downloading " + label + "... ");
        using (var wc = new WebClient())
        {
            wc.DownloadFile(url, destPath);
        }
        long size = new FileInfo(destPath).Length;
        Console.WriteLine("done (" + (size / (1024 * 1024)) + " MB)");
    }

    /// <summary>
    /// Fetch every component the Incognito stack needs. Node is in here rather
    /// than the base install because the addon is the only thing that uses it.
    /// </summary>
    static void DownloadIncognitoPayload(string rootDir)
    {
        DownloadAndExtract("Portable Node.js", NODE_URL, rootDir, "node");
        DownloadAndExtract("Prowlarr", PROWLARR_URL, rootDir, "prowlarr");
        DownloadAndExtract("FlareSolverr", FLARESOLVERR_URL, rootDir, "flaresolverr");
        DownloadAndExtract("Incognito Addon", ADDON_URL, rootDir, "stremio-adult-addon");
        WriteAddonVersionMarker(rootDir);
    }

    /// <summary>
    /// Download the Incognito payload if it isn't already on disk. This is the
    /// path taken when the toggle is switched on against an install that was
    /// created without it. Non-fatal: a failure here leaves Incognito
    /// unavailable for this launch but must not stop Stremio from opening.
    /// </summary>
    static void EnsureIncognitoPayload(string rootDir)
    {
        if (FindFile(rootDir, "node", "node.exe") != null
            && FindFile(rootDir, "prowlarr", "Prowlarr.exe") != null
            && FindFile(rootDir, "flaresolverr", "flaresolverr.exe") != null
            && FindFile(rootDir, "stremio-adult-addon", "index.js") != null)
        {
            return;
        }

        Console.WriteLine("Incognito was turned on — downloading its components...");
        Console.WriteLine("(one-time, a few hundred MB)");
        try
        {
            DownloadIncognitoPayload(rootDir);
            Console.WriteLine("[OK] Incognito components ready");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Incognito download failed (" + ex.Message + ")");
            Console.WriteLine("       Starting without it; it will retry on the next launch.");
        }
    }

    static void DownloadAndExtract(string label, string url, string rootDir, string subDir)
    {
        string destDir = Path.Combine(rootDir, subDir);
        Directory.CreateDirectory(destDir);

        string zipPath = Path.Combine(rootDir, subDir + ".zip");
        Console.Write("  Downloading " + label + "... ");
        using (var wc = new WebClient())
        {
            wc.DownloadFile(url, zipPath);
        }
        long zipSize = new FileInfo(zipPath).Length;
        Console.WriteLine("done (" + (zipSize / (1024 * 1024)) + " MB)");

        Console.Write("  Extracting " + label + "... ");
        ZipFile.ExtractToDirectory(zipPath, destDir);
        Console.WriteLine("done");

        // Clean up the zip
        try { File.Delete(zipPath); } catch { }
    }

    /// <summary>
    /// Re-download and extract just the addon zip if the on-disk version
    /// marker doesn't match ADDON_VERSION. Idempotent — does nothing on
    /// matching version. Failures are logged but non-fatal: the user keeps
    /// running with whatever they had.
    ///
    /// Uses entry-by-entry overwrite extraction so that an antivirus or a
    /// stuck Node child holding a single file doesn't poison the whole
    /// update — files we CAN replace get replaced; ones we can't are
    /// logged but don't abort the rest. The previous wipe-then-extract
    /// approach failed entirely on locked files (extract throws on first
    /// pre-existing entry), leaving the user on a half-updated addon.
    /// </summary>
    static void EnsureAddonUpToDate(string rootDir)
    {
        string addonDir = Path.Combine(rootDir, "stremio-adult-addon");
        string versionFile = Path.Combine(addonDir, ".addon-version");
        string current = "";
        try
        {
            if (File.Exists(versionFile))
            {
                current = File.ReadAllText(versionFile).Trim();
            }
        }
        catch { /* unreadable → treat as outdated */ }

        if (current == ADDON_VERSION)
        {
            Console.WriteLine("[update] addon up to date (" + ADDON_VERSION + ")");
            return;
        }

        Console.WriteLine("[update] addon version mismatch — disk='" + (current.Length > 0 ? current : "(none)") +
            "', wanted='" + ADDON_VERSION + "'");
        Console.WriteLine("[update] downloading fresh addon zip...");

        string zipPath = Path.Combine(rootDir, "stremio-adult-addon.update.zip");
        try
        {
            using (var wc = new WebClient())
            {
                // Bypass any stale CDN cache.
                wc.Headers["Cache-Control"] = "no-cache";
                wc.Headers["Pragma"] = "no-cache";
                wc.DownloadFile(ADDON_URL + "?v=" + Uri.EscapeDataString(ADDON_VERSION), zipPath);
            }
            long size = new FileInfo(zipPath).Length;
            Console.WriteLine("[update] downloaded (" + (size / 1024) + " KB)");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[update] WARN: addon download failed (" + ex.Message + "); keeping existing addon");
            try { File.Delete(zipPath); } catch { }
            return;
        }

        Console.Write("[update] extracting (overwrite mode)... ");
        int extracted = 0, skipped = 0;
        try
        {
            Directory.CreateDirectory(addonDir);
            using (var archive = ZipFile.OpenRead(zipPath))
            {
                foreach (var entry in archive.Entries)
                {
                    string destPath = Path.Combine(rootDir, entry.FullName);

                    // Directory entry
                    if (string.IsNullOrEmpty(entry.Name))
                    {
                        Directory.CreateDirectory(destPath);
                        continue;
                    }

                    string destParent = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(destParent))
                    {
                        Directory.CreateDirectory(destParent);
                    }

                    try
                    {
                        entry.ExtractToFile(destPath, true);
                        extracted++;
                    }
                    catch (Exception ex)
                    {
                        // File locked by AV / running process / read-only.
                        // Skip it and keep going — partial update beats no
                        // update, and most affected files are non-essential
                        // (e.g. a stray .bin shim).
                        skipped++;
                        if (skipped <= 3)
                        {
                            Console.WriteLine();
                            Console.WriteLine("[update]   skip " + entry.FullName + ": " + ex.Message);
                        }
                    }
                }
            }
            Console.WriteLine("done (" + extracted + " files" + (skipped > 0 ? ", " + skipped + " skipped" : "") + ")");
            WriteAddonVersionMarker(rootDir);
            Console.WriteLine("[update] addon updated to " + ADDON_VERSION);
        }
        catch (Exception ex)
        {
            Console.WriteLine();
            Console.WriteLine("[update] WARN: extract failed (" + ex.Message + "); keeping existing addon");
        }
        finally
        {
            try { File.Delete(zipPath); } catch { }
        }
    }

    // ── Self-update (replace our own exe) ────────────────────
    //
    // Strategy: read the remote version string, compare to our compiled-in
    // LAUNCHER_VERSION, and if they differ, download the new exe to a
    // sibling temp file, write a tiny .cmd script that waits for our PID
    // to exit then replaces our exe and relaunches, then exit. The script
    // self-deletes when done.
    //
    // Failures are non-fatal: we just keep running on the current version.
    // Returns true if a self-update is in progress and the caller should
    // exit immediately. Returns false in every other case (no update,
    // already current, or error during update — keep running).
    static bool CheckSelfUpdate()
    {
        try
        {
            string currentExe = null;
            try { currentExe = Process.GetCurrentProcess().MainModule.FileName; } catch { /* */ }
            if (string.IsNullOrEmpty(currentExe) || !File.Exists(currentExe)) return false;
            // Don't try to self-update if we're running from a non-writable
            // location (e.g. mounted ISO) — fall through to normal start.
            try
            {
                using (var fs = File.OpenWrite(currentExe + ".update.test"))
                    fs.WriteByte(0);
                File.Delete(currentExe + ".update.test");
            }
            catch
            {
                Console.WriteLine("[update] self-update skipped — install location is not writable");
                return false;
            }

            // The request's own limit leaves out the name lookup, which can take
            // 15 seconds on Wi-Fi that is connected to nothing, as on a plane.
            string remote = null;
            var asking = new Thread(() => { remote = HttpGetText(LAUNCHER_VERSION_URL, 5000); });
            asking.IsBackground = true;
            asking.Start();
            if (!asking.Join(6000)) return false;
            if (string.IsNullOrWhiteSpace(remote)) return false;
            remote = remote.Trim();
            if (remote == LAUNCHER_VERSION)
            {
                // Up to date — silent.
                return false;
            }

            Console.WriteLine("[update] Stremio Neo update available: "
                + LAUNCHER_VERSION + " -> " + remote);

            string tempExe = currentExe + ".update";
            string script = currentExe + ".update.cmd";
            try { File.Delete(tempExe); } catch { }
            try { File.Delete(script); } catch { }

            Console.Write("[update] downloading new exe... ");
            using (var wc = new WebClient())
            {
                wc.Headers["Cache-Control"] = "no-cache";
                wc.Headers["Pragma"] = "no-cache";
                wc.DownloadFile(LAUNCHER_EXE_URL + "?v=" + Uri.EscapeDataString(remote), tempExe);
            }
            long size = new FileInfo(tempExe).Length;
            // Sanity check — a real launcher exe is ~25KB. Anything under 5KB is
            // almost certainly an HTML 404 page that downloaded successfully.
            if (size < 5000)
            {
                Console.WriteLine("FAILED (only " + size + " bytes — keeping current version)");
                try { File.Delete(tempExe); } catch { }
                return false;
            }
            Console.WriteLine("done (" + (size / 1024) + " KB)");

            // Build the swap script. Uses cmd's built-in tools only — no
            // PowerShell dependency. The /b flag on the start command means
            // "no new console window for the swap script itself", and we
            // use start "" (with empty title) when relaunching so the new
            // exe gets its own console.
            int pid = Process.GetCurrentProcess().Id;
            string scriptText =
                "@echo off\r\n"
                + "rem Wait for parent (PID " + pid + ") to exit, then swap and relaunch.\r\n"
                + ":wait\r\n"
                + "tasklist /FI \"PID eq " + pid + "\" 2>nul | find \"" + pid + "\" >nul\r\n"
                + "if not errorlevel 1 (\r\n"
                + "  ping -n 2 127.0.0.1 >nul\r\n"
                + "  goto wait\r\n"
                + ")\r\n"
                + "rem Replace exe; retry a few times in case AV is scanning.\r\n"
                + "set TRIES=0\r\n"
                + ":swap\r\n"
                + "move /Y \"" + tempExe + "\" \"" + currentExe + "\" >nul 2>&1\r\n"
                + "if errorlevel 1 (\r\n"
                + "  set /A TRIES=%TRIES%+1\r\n"
                + "  if %TRIES% LSS 10 (\r\n"
                + "    ping -n 2 127.0.0.1 >nul\r\n"
                + "    goto swap\r\n"
                + "  )\r\n"
                + "  echo [update] FAILED to replace " + currentExe + "\r\n"
                + "  pause\r\n"
                + "  goto cleanup\r\n"
                + ")\r\n"
                + "start \"\" \"" + currentExe + "\"\r\n"
                + ":cleanup\r\n"
                + "del \"%~f0\"\r\n";
            File.WriteAllText(script, scriptText, Encoding.ASCII);

            var psi = new ProcessStartInfo("cmd.exe", "/c \"" + script + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(currentExe),
            };
            Process.Start(psi);
            Console.WriteLine("[update] relaunching with new version...");
            // Give the helper a moment to actually start its wait loop.
            Thread.Sleep(300);
            return true;
        }
        catch (Exception ex)
        {
            Console.WriteLine("[update] self-update check failed: " + ex.Message);
            return false;
        }
    }

    static string HttpGetText(string url, int timeoutMs)
    {
        try
        {
            var wr = (HttpWebRequest)WebRequest.Create(url);
            wr.Timeout = timeoutMs;
            wr.ReadWriteTimeout = timeoutMs;
            wr.Headers["Cache-Control"] = "no-cache";
            wr.Headers["Pragma"] = "no-cache";
            using (var resp = (HttpWebResponse)wr.GetResponse())
            using (var s = resp.GetResponseStream())
            using (var sr = new StreamReader(s, Encoding.UTF8))
            {
                return sr.ReadToEnd();
            }
        }
        catch { return null; }
    }

    /// <summary>
    /// Re-download just StremioLauncher.exe if the version constant has
    /// moved past whatever's noted on disk. The marker is written next to
    /// the exe so it survives PAYLOAD_VERSION roll-forwards — but on a
    /// fresh PAYLOAD_VERSION, we won't find a marker AND the exe will
    /// have just been downloaded by first-run init, so we just write
    /// the marker without redownloading.
    /// </summary>
    static void EnsureBaseLauncherUpToDate(string rootDir)
    {
        string baseExe = Path.Combine(rootDir, "StremioLauncher.exe");
        string versionFile = Path.Combine(rootDir, "StremioLauncher.version");
        string current = "";
        try { if (File.Exists(versionFile)) current = File.ReadAllText(versionFile).Trim(); }
        catch { /* unreadable → treat as outdated */ }

        if (current == BASE_LAUNCHER_VERSION)
        {
            return; // up to date — silent
        }

        // Fresh install: exe was just downloaded by first-run init. We just
        // need to record the version. (No exe → nothing to update against.)
        if (!File.Exists(baseExe))
        {
            try { File.WriteAllText(versionFile, BASE_LAUNCHER_VERSION); } catch { }
            return;
        }

        Console.WriteLine("[update] base launcher version mismatch — disk='"
            + (current.Length > 0 ? current : "(none)") + "', wanted='" + BASE_LAUNCHER_VERSION + "'");
        Console.Write("[update] downloading new StremioLauncher.exe... ");
        try
        {
            string tempExe = baseExe + ".new";
            using (var wc = new WebClient())
            {
                wc.Headers["Cache-Control"] = "no-cache";
                wc.Headers["Pragma"] = "no-cache";
                wc.DownloadFile(BASE_LAUNCHER_URL + "?v=" + Uri.EscapeDataString(BASE_LAUNCHER_VERSION), tempExe);
            }
            long size = new FileInfo(tempExe).Length;
            if (size < 5000)
            {
                Console.WriteLine("FAILED (only " + size + " bytes — keeping existing exe)");
                try { File.Delete(tempExe); } catch { }
                return;
            }
            // A base launcher still finishing downloads by the clock has its
            // own exe locked. It is about to be replaced anyway (KillExisting).
            foreach (var old in Process.GetProcessesByName("StremioLauncher"))
            {
                try
                {
                    if (!SamePath(old.MainModule.FileName, baseExe)) continue;
                    old.Kill();
                    old.WaitForExit(5000);
                }
                catch { }
            }
            File.Copy(tempExe, baseExe, true);
            try { File.Delete(tempExe); } catch { }
            File.WriteAllText(versionFile, BASE_LAUNCHER_VERSION);
            Console.WriteLine("done (" + (size / 1024) + " KB)");
        }
        catch (Exception ex)
        {
            Console.WriteLine("FAILED (" + ex.Message + " — keeping existing exe)");
        }
    }

    // ── Stremio app update + shortcut ownership ──────────────
    //
    // The stock Stremio shell auto-downloads its next installer into %TEMP%
    // (StremioSetup-v<x.y.z>_x64.exe) and shows the in-app "Install now"
    // banner. Clicking that banner runs the installer interactively, which
    // does two annoying things to this setup:
    //
    //   1. It recreates the Start Menu shortcut pointing at the STOCK
    //      stremio-shell-ng.exe, so the next launch skips this launcher
    //      entirely — no custom web UI, no Prowlarr, no addon.
    //   2. Its post-install step launches vanilla Stremio for that session.
    //
    // Nothing else is at risk: this exe is not tracked in Stremio's
    // unins000.dat (it's an untracked extra file in the app dir), the payload
    // lives under %LOCALAPPDATA%\StremioLauncherFULL, and the custom UI is a
    // remote URL passed as a CLI flag. So we take the update over: install the
    // staged setup ourselves in silent mode (Inno's standard `skipifsilent`
    // flag on [Run] entries means silent mode also skips the vanilla relaunch),
    // then make sure the shortcuts point back here.

    // ── Neo's own Stremio ────────────────────────────────────
    //
    // Stremio Neo runs a private copy of the official Stremio app from
    // %LOCALAPPDATA%\StremioLauncherFULL\stremio, so the regular Stremio can be
    // uninstalled and nobody has to install it first. The copy comes from the
    // regular install when there is one (a plain file copy), otherwise from
    // Stremio's own signed installer, run silently into our folder. Neo's
    // browser profile is moved separately, by StremioLauncher.cs.

    static string PrivateStremioDir(string appRoot)
    {
        return Path.Combine(appRoot, "stremio");
    }

    static bool HasStremioFiles(string dir)
    {
        foreach (string name in new[] { "stremio-shell-ng.exe", "stremio-runtime.exe", "server.js", "libmpv-2.dll" })
        {
            if (!File.Exists(Path.Combine(dir, name))) return false;
        }
        return true;
    }

    static bool PrivateStremioReady(string dir)
    {
        return File.Exists(Path.Combine(dir, STREMIO_READY_MARKER)) && HasStremioFiles(dir);
    }

    /// <summary>A regular Stremio install's folder, or null.</summary>
    static string FindRegularStremioDir()
    {
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string progX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string[] candidates = {
            Path.Combine(local, "Programs", "Stremio"),
            Path.Combine(local, "Programs", "LNV", "Stremio-4"),
            Path.Combine(progFiles, "Stremio"),
            Path.Combine(progX86, "Stremio"),
        };
        foreach (string dir in candidates)
        {
            if (File.Exists(Path.Combine(dir, "stremio-shell-ng.exe"))) return dir;
        }
        return null;
    }

    /// <summary>
    /// Make sure Neo's own Stremio exists. Returns false if it doesn't and
    /// couldn't be set up; the base launcher then falls back to a regular
    /// install, if any.
    /// </summary>
    static bool EnsurePrivateStremio(string appRoot)
    {
        string dir = PrivateStremioDir(appRoot);
        if (PrivateStremioReady(dir)) return true;

        string regular = FindRegularStremioDir();
        Console.WriteLine("[stremio-setup] " + (regular != null ? "copying " + regular : "downloading Stremio")
            + " -> " + dir);
        using (var ui = SetupWindow.Open(regular != null
            ? "Setting up Stremio Neo (first time only)..."
            : "Setting up Stremio Neo. This happens once and takes a minute or two."))
        {
            try
            {
                if (Directory.Exists(dir)) Directory.Delete(dir, true);
                Directory.CreateDirectory(dir);
                if (regular != null) CopyStremioProgram(regular, dir);
                else InstallStremioFresh(dir, ui);
                if (!HasStremioFiles(dir)) throw new Exception("Stremio's files are missing after setup");
                File.WriteAllText(Path.Combine(dir, STREMIO_READY_MARKER), DateTime.UtcNow.ToString("o"));
                Console.WriteLine("[stremio-setup] done");
                return true;
            }
            catch (Exception ex)
            {
                Console.WriteLine("[stremio-setup] FAILED: " + ex.Message);
                return false;
            }
        }
    }

    // Everything Stremio's installer puts in its folder, minus its
    // uninstaller, its browser profile (<exe>.WebView2) and any launcher exe
    // someone saved there. Reading files a running Stremio has open is fine.
    static readonly string[] NotStremioFiles = {
        "StremioCustom.exe", "StremioNeo.exe", "StremioLauncher.exe", "StremioLauncherFULL.exe"
    };

    static void CopyStremioProgram(string src, string dst)
    {
        foreach (string file in Directory.GetFiles(src))
        {
            string name = Path.GetFileName(file);
            if (name.StartsWith("unins", StringComparison.OrdinalIgnoreCase)) continue;
            bool skip = false;
            foreach (string n in NotStremioFiles)
            {
                if (string.Equals(name, n, StringComparison.OrdinalIgnoreCase)) skip = true;
            }
            if (skip) continue;
            File.Copy(file, Path.Combine(dst, name), true);
        }
        foreach (string sub in Directory.GetDirectories(src))
        {
            if (sub.EndsWith(".WebView2", StringComparison.OrdinalIgnoreCase)) continue;
            CopyDirectory(sub, Path.Combine(dst, Path.GetFileName(sub)));
        }
    }

    /// <summary>
    /// Fresh PC: fetch the current official installer from Stremio's servers,
    /// check it (sha256 from Stremio's update service, Authenticode signer)
    /// and run it into Neo's folder. The installer also adds the WebView2
    /// runtime if the PC lacks it.
    /// </summary>
    static void InstallStremioFresh(string dir, SetupWindow ui)
    {
        string url, sha256;
        if (!LatestStremioSetup(out url, out sha256))
        {
            Console.WriteLine("[stremio-setup] update service unreachable, using the pinned installer");
            url = STREMIO_FALLBACK_SETUP_URL;
            sha256 = STREMIO_FALLBACK_SETUP_SHA256;
        }

        // A folder of our own: CheckStremioAppUpdate only looks in %TEMP% itself.
        string work = Path.Combine(Path.GetTempPath(), "StremioNeo-setup");
        if (Directory.Exists(work)) Directory.Delete(work, true);
        Directory.CreateDirectory(work);
        try
        {
            string setup = Path.Combine(work, Path.GetFileName(new Uri(url).AbsolutePath));
            Console.WriteLine("[stremio-setup] downloading " + url);
            DownloadWithProgress(url, setup, ui);
            string actual = Sha256Hex(setup);
            if (!string.Equals(actual, sha256, StringComparison.OrdinalIgnoreCase))
                throw new Exception("installer checksum mismatch (" + actual + ")");
            if (!IsSignedByStremio(setup))
                throw new Exception("installer not signed by " + STREMIO_SIGNER);
            ui.Status("Installing Stremio...");
            RunStremioSetup(setup, dir);
        }
        finally
        {
            try { Directory.Delete(work, true); } catch { }
        }
    }

    /// <summary>The current Windows installer's URL and sha256, per Stremio's update service.</summary>
    static bool LatestStremioSetup(out string url, out string sha256)
    {
        url = null;
        sha256 = null;
        try
        {
            string check = GetTextIPv4(STREMIO_UPDATE_URL);
            Match desc = Regex.Match(check, "\"versionDesc\"\\s*:\\s*\"([^\"]+)\"");
            if (!desc.Success) return false;
            string descriptor = GetTextIPv4(desc.Groups[1].Value);
            foreach (Match item in Regex.Matches(descriptor, "\\{[^{}]*\\}"))
            {
                if (!Regex.IsMatch(item.Value, "\"os\"\\s*:\\s*\"windows\"")) continue;
                Match u = Regex.Match(item.Value, "\"url\"\\s*:\\s*\"(https://[^\"]+)\"");
                Match c = Regex.Match(item.Value, "\"checksum\"\\s*:\\s*\"([0-9a-fA-F]{64})\"");
                if (!u.Success || !c.Success) continue;
                var uri = new Uri(u.Groups[1].Value);
                if (!string.Equals(uri.Host, STREMIO_DOWNLOAD_HOST, StringComparison.OrdinalIgnoreCase)) continue;
                if (!uri.AbsolutePath.EndsWith("_x64.exe", StringComparison.OrdinalIgnoreCase)) continue;
                url = uri.AbsoluteUri;
                sha256 = c.Groups[1].Value;
                return true;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine("[stremio-setup] update service: " + ex.Message);
        }
        return false;
    }

    /// <summary>
    /// Run an official Stremio installer silently into <paramref name="dir"/>.
    ///
    /// Stremio's installer registers every install under one fixed uninstall
    /// key, shared with any regular Stremio on the PC. Left alone, it would
    /// install over the regular Stremio instead (Inno Setup reuses the folder
    /// that key names), and it would list Neo's copy in Installed apps as
    /// "Stremio", where uninstalling it would break Neo. So the key is set
    /// aside for the run and put back exactly as it was, or removed when there
    /// was none.
    /// </summary>
    static void RunStremioSetup(string setup, string dir)
    {
        Dictionary<string, KeyValuePair<object, RegistryValueKind>> saved = ReadUninstallKey();
        DeleteUninstallKey();
        try
        {
            var psi = new ProcessStartInfo(setup,
                "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOCANCEL /SP- /DIR=\"" + dir + "\""
                + " /MERGETASKS=\"!runapp,!desktopicon,!assoctorrent\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true
            };
            var p = Process.Start(psi);
            if (!p.WaitForExit(STREMIO_INSTALL_TIMEOUT_MS))
                throw new Exception("installer still running after " + (STREMIO_INSTALL_TIMEOUT_MS / 1000) + "s");
            if (p.ExitCode != 0)
                throw new Exception("installer exited with code " + p.ExitCode);
        }
        finally
        {
            DeleteUninstallKey();
            if (saved != null) WriteUninstallKey(saved);
        }
        // Its uninstaller has no Installed-apps entry to answer to any more.
        foreach (string f in Directory.GetFiles(dir, "unins*"))
        {
            try { File.Delete(f); } catch { }
        }
    }

    static Dictionary<string, KeyValuePair<object, RegistryValueKind>> ReadUninstallKey()
    {
        using (var k = Registry.CurrentUser.OpenSubKey(STREMIO_UNINSTALL_KEY))
        {
            if (k == null) return null;
            var values = new Dictionary<string, KeyValuePair<object, RegistryValueKind>>();
            foreach (string name in k.GetValueNames())
            {
                values[name] = new KeyValuePair<object, RegistryValueKind>(
                    k.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames),
                    k.GetValueKind(name));
            }
            return values;
        }
    }

    static void DeleteUninstallKey()
    {
        try { Registry.CurrentUser.DeleteSubKeyTree(STREMIO_UNINSTALL_KEY, false); }
        catch (Exception ex) { Console.WriteLine("[stremio-setup] WARN: uninstall key: " + ex.Message); }
    }

    static void WriteUninstallKey(Dictionary<string, KeyValuePair<object, RegistryValueKind>> values)
    {
        try
        {
            using (var k = Registry.CurrentUser.CreateSubKey(STREMIO_UNINSTALL_KEY))
            {
                foreach (var v in values) k.SetValue(v.Key, v.Value.Key, v.Value.Value);
            }
        }
        catch (Exception ex) { Console.WriteLine("[stremio-setup] WARN: couldn't restore uninstall key: " + ex.Message); }
    }

    /// <summary>
    /// Update Neo's Stremio to a release the shell's own updater staged into
    /// %TEMP% (StremioSetup-v*_x64.exe) on an earlier run. A regular Stremio
    /// install is left alone: it updates itself when it runs.
    /// </summary>
    static void CheckStremioAppUpdate(string appRoot)
    {
        try
        {
            string dir = PrivateStremioDir(appRoot);
            if (!PrivateStremioReady(dir)) return;
            Version installed = ParseVersion(FileVersionInfo.GetVersionInfo(
                Path.Combine(dir, "stremio-shell-ng.exe")).ProductVersion);
            if (installed == null) return;

            string setup = null;
            Version staged = null;
            foreach (var candidate in Directory.GetFiles(Path.GetTempPath(), "StremioSetup-v*_x64.exe"))
            {
                Version v = ParseSetupVersion(Path.GetFileName(candidate));
                if (v == null) continue;
                if (staged == null || v > staged) { staged = v; setup = candidate; }
            }

            if (setup == null || staged <= installed) return;

            // We're about to execute a 73MB binary from %TEMP% unattended, and
            // %TEMP% is writable by anything running as this user. Refuse
            // unless it's actually signed by Stremio's publisher.
            if (!IsSignedByStremio(setup))
            {
                Console.WriteLine("[stremio-update] REFUSING " + Path.GetFileName(setup)
                    + " — not signed by " + STREMIO_SIGNER);
                return;
            }

            Console.WriteLine("[stremio-update] " + installed + " -> " + staged + ", installing into " + dir);
            // No marker while files are being replaced: if this fails half-way,
            // EnsurePrivateStremio sets the copy up again from scratch.
            File.Delete(Path.Combine(dir, STREMIO_READY_MARKER));
            using (SetupWindow.Open("Updating Stremio..."))
            {
                RunStremioSetup(setup, dir);
            }
            if (!HasStremioFiles(dir)) throw new Exception("Stremio's files are missing after the update");
            File.WriteAllText(Path.Combine(dir, STREMIO_READY_MARKER), DateTime.UtcNow.ToString("o"));
            Console.WriteLine("[stremio-update] done — now on " + staged);
            try { File.Delete(setup); } catch { /* temp cleanup is best-effort */ }
        }
        catch (Exception ex)
        {
            Console.WriteLine("[stremio-update] failed: " + ex.Message);
        }
    }

    // ── Downloads that prefer IPv4 ───────────────────────────
    //
    // Where DNS64 hands out a synthesized AAAA for a host but the NAT64 path
    // behind it is dead, HttpWebRequest (no Happy Eyeballs) dials the IPv6
    // address first and never gets past it. Every hop fails IPv6 outright when
    // the host also has IPv4; redirects are followed by hand because the bind
    // delegate belongs to one host's ServicePoint.

    static IPEndPoint PreferIPv4(ServicePoint servicePoint, IPEndPoint remote, int retryCount)
    {
        if (remote.AddressFamily == AddressFamily.InterNetworkV6 && HostHasIPv4(servicePoint.Address.DnsSafeHost))
        {
            throw new SocketException((int)SocketError.AddressFamilyNotSupported);
        }
        return null;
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

    static HttpWebResponse OpenIPv4(string url)
    {
        for (int hop = 0; hop < 6; hop++)
        {
            var uri = new Uri(url);
            if (uri.Scheme != Uri.UriSchemeHttps) throw new WebException("refusing non-HTTPS URL " + url);
            var wr = (HttpWebRequest)WebRequest.Create(uri);
            wr.AllowAutoRedirect = false;
            wr.Timeout = 30000;
            wr.ReadWriteTimeout = 60000;
            wr.UserAgent = "StremioNeo";
            wr.ServicePoint.BindIPEndPointDelegate = PreferIPv4;
            var resp = (HttpWebResponse)wr.GetResponse();
            int code = (int)resp.StatusCode;
            string location = resp.Headers["Location"];
            if (code >= 300 && code < 400 && !string.IsNullOrEmpty(location))
            {
                resp.Close();
                url = new Uri(uri, location).AbsoluteUri;
                continue;
            }
            return resp;
        }
        throw new WebException("too many redirects");
    }

    static string GetTextIPv4(string url)
    {
        using (var resp = OpenIPv4(url))
        using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
        {
            return sr.ReadToEnd();
        }
    }

    static void DownloadWithProgress(string url, string dest, SetupWindow ui)
    {
        using (var resp = OpenIPv4(url))
        using (var input = resp.GetResponseStream())
        using (var output = File.Create(dest))
        {
            long total = resp.ContentLength;
            long done = 0;
            long shownMb = -1;
            var buf = new byte[81920];
            int n;
            while ((n = input.Read(buf, 0, buf.Length)) > 0)
            {
                output.Write(buf, 0, n);
                done += n;
                long mb = done >> 20;
                if (mb != shownMb)
                {
                    shownMb = mb;
                    ui.Status(total > 0
                        ? "Downloading Stremio (" + mb + " of " + (total >> 20) + " MB)..."
                        : "Downloading Stremio (" + mb + " MB)...");
                }
            }
            if (total > 0 && done != total) throw new IOException("download cut short");
        }
    }

    static string Sha256Hex(string path)
    {
        using (var sha = SHA256.Create())
        using (var fs = File.OpenRead(path))
        {
            return BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "");
        }
    }

    static void ShowError(string text)
    {
        try
        {
            System.Windows.Forms.MessageBox.Show(text, "Stremio Neo",
                System.Windows.Forms.MessageBoxButtons.OK, System.Windows.Forms.MessageBoxIcon.Error);
        }
        catch { }
    }

    /// <summary>"StremioSetup-v5.0.24_x64.exe" → 5.0.24</summary>
    static Version ParseSetupVersion(string fileName)
    {
        int start = fileName.IndexOf("-v", StringComparison.OrdinalIgnoreCase);
        if (start < 0) return null;
        start += 2;
        int end = fileName.IndexOf('_', start);
        if (end < 0) return null;
        return ParseVersion(fileName.Substring(start, end - start));
    }

    static Version ParseVersion(string s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        Version v;
        return Version.TryParse(s.Trim(), out v) ? v : null;
    }

    /// <summary>
    /// True if the file carries an Authenticode signature whose subject names
    /// Stremio's publisher. This proves who produced the binary; it does not
    /// walk the trust chain or check revocation, which is why we pin the exact
    /// subject string rather than accepting any valid signature.
    /// </summary>
    static bool IsSignedByStremio(string path)
    {
        try
        {
            var cert = X509Certificate.CreateFromSignedFile(path);
            return cert.Subject.IndexOf(STREMIO_SIGNER, StringComparison.OrdinalIgnoreCase) >= 0;
        }
        catch
        {
            // Unsigned files throw here — that's a refusal, not an error.
            return false;
        }
    }

    /// <summary>
    /// Point the Start Menu shortcuts back at this exe. Runs on every start,
    /// so whatever a Stremio installer (or the user) did to them gets undone
    /// on the next launch.
    ///
    /// "Stremio.lnk" is the name the Stremio installer itself owns and will
    /// keep reclaiming; "Stremio Neo.lnk" is a name it never writes, so it
    /// stays correct no matter what and is the safe one to pin.
    /// </summary>
    static void EnsureShortcuts(string exe)
    {
        if (exe == null)
        {
            Console.WriteLine("[shortcut] skipped — can't resolve own path");
            return;
        }

        string programs = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            @"Microsoft\Windows\Start Menu\Programs");

        // The plain "Stremio" entry and our installer-proof alias are both
        // created if missing. The Startup entry is only ever repaired — we
        // don't add the app to autostart on someone's behalf.
        WriteShortcut(Path.Combine(programs, "Stremio.lnk"), exe, false);
        WriteShortcut(Path.Combine(programs, "Stremio Neo.lnk"), exe, false);
        // Pre-rename installs created this alias; "Stremio Neo" replaces it.
        try { File.Delete(Path.Combine(programs, "Stremio Custom.lnk")); } catch { }
        WriteShortcut(Path.Combine(programs, "Startup", "Stremio.lnk"), exe, true);
    }

    /// <summary>
    /// The exe the shortcuts should start: normally this one. A launcher kept
    /// inside the regular Stremio's folder (where the old "Stremio Custom"
    /// setup put it) would go with an uninstall of Stremio, so it is copied to
    /// Neo's own folder and the shortcuts (Start Menu, Startup, Desktop,
    /// taskbar) move to the copy. This start carries on from the old place;
    /// the next one starts from the new.
    /// </summary>
    static string LauncherHome(string appRoot)
    {
        string exe;
        try { exe = Process.GetCurrentProcess().MainModule.FileName; }
        catch { return null; }

        string regular = FindRegularStremioDir();
        if (regular == null || !SamePath(Path.GetDirectoryName(exe), regular)) return exe;

        string home = Path.Combine(appRoot, "StremioNeo.exe");
        try
        {
            Directory.CreateDirectory(appRoot);
            File.Copy(exe, home, true);
            Console.WriteLine("[home] launcher copied out of Stremio's folder to " + home);
        }
        catch (Exception ex)
        {
            // Most likely the copy there is the one running: still the place to point at.
            Console.WriteLine("[home] copy to " + home + " failed: " + ex.Message);
            if (!File.Exists(home)) return exe;
        }
        RepointShortcuts(exe, home);
        return home;
    }

    // ── stremio:// links ─────────────────────────────────────

    /// <summary>The stremio:// link Neo was started with, if any.</summary>
    static string StremioLink(string[] args)
    {
        if (args == null) return null;
        foreach (string a in args)
        {
            if (a != null && a.StartsWith("stremio:", StringComparison.OrdinalIgnoreCase)
                && a.Length < 4096 && a.IndexOf('"') < 0)
                return a;
        }
        return null;
    }

    /// <summary>
    /// If a Stremio shell is running, pass it the link and return true.
    /// stremio-shell-ng keeps one instance per user (a named pipe that doesn't
    /// depend on the exe's path): a second shell started with a link hands it
    /// to the running one and exits.
    /// </summary>
    static bool ForwardToRunningShell(string link)
    {
        try
        {
            if (Process.GetProcessesByName("stremio-shell-ng").Length == 0) return false;
            string appRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "StremioLauncherFULL");
            string dir = PrivateStremioDir(appRoot);
            string shell = PrivateStremioReady(dir) ? Path.Combine(dir, "stremio-shell-ng.exe") : null;
            if (shell == null)
            {
                string regular = FindRegularStremioDir();
                if (regular != null) shell = Path.Combine(regular, "stremio-shell-ng.exe");
            }
            if (shell == null) return false;
            var p = Process.Start(new ProcessStartInfo(shell, "\"" + link + "\"") { UseShellExecute = false });
            p.WaitForExit(15000);
            Console.WriteLine("[link] handed " + link + " to the running Stremio");
            return true;
        }
        catch (Exception ex)
        {
            Console.WriteLine("[link] couldn't forward: " + ex.Message);
            return false;
        }
    }

    /// <summary>
    /// Open stremio:// links with Neo. A working handler that belongs to
    /// someone else (a regular Stremio still installed, whose shell hands
    /// links to a running Neo anyway) is left alone. One that is missing,
    /// points at a file that's gone (a regular Stremio was uninstalled), or
    /// points at Neo's own copy of Stremio (registered by Stremio's installer
    /// on a fresh PC, which would open the stock interface) is set to Neo.
    /// </summary>
    static void EnsureStremioProtocol(string exe, string appRoot)
    {
        if (exe == null) return;
        try
        {
            string current = null;
            using (var cmd = Registry.ClassesRoot.OpenSubKey(@"stremio\shell\open\command"))
            {
                if (cmd != null) current = cmd.GetValue("") as string;
            }
            string currentExe = CommandExe(current);
            string ownShell = Path.Combine(PrivateStremioDir(appRoot), "stremio-shell-ng.exe");
            if (currentExe != null && File.Exists(currentExe) && !SamePath(currentExe, ownShell)) return;

            using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Classes\stremio"))
            {
                k.SetValue("", "URL:Stremio Protocol");
                k.SetValue("URL Protocol", "");
                using (var icon = k.CreateSubKey("DefaultIcon")) icon.SetValue("", exe + ",0");
                using (var c = k.CreateSubKey(@"shell\open\command")) c.SetValue("", "\"" + exe + "\" \"%1\"");
            }
            Console.WriteLine("[link] stremio:// links now open with " + exe);
        }
        catch (Exception ex)
        {
            Console.WriteLine("[link] WARN: " + ex.Message);
        }
    }

    /// <summary>The program a shell\open\command value runs.</summary>
    static string CommandExe(string command)
    {
        if (string.IsNullOrWhiteSpace(command)) return null;
        command = command.Trim();
        if (command.StartsWith("\""))
        {
            int end = command.IndexOf('"', 1);
            return end > 1 ? command.Substring(1, end - 1) : null;
        }
        int space = command.IndexOf(' ');
        return space > 0 ? command.Substring(0, space) : command;
    }

    static bool SamePath(string a, string b)
    {
        try
        {
            return string.Equals(Path.GetFullPath(a).TrimEnd('\\'), Path.GetFullPath(b).TrimEnd('\\'),
                StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    /// <summary>
    /// Desktop and taskbar shortcuts the user made to <paramref name="oldExe"/>
    /// follow it to <paramref name="newExe"/>. The Start Menu ones are
    /// EnsureShortcuts' job.
    /// </summary>
    static void RepointShortcuts(string oldExe, string newExe)
    {
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string[] dirs = {
            Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            Path.Combine(appData, @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
            Path.Combine(appData, @"Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu"),
        };
        foreach (string dir in dirs)
        {
            try
            {
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
                foreach (string lnk in Directory.GetFiles(dir, "*.lnk"))
                {
                    string target = ShortcutTarget(lnk);
                    if (target != null && SamePath(target, oldExe)) WriteShortcut(lnk, newExe, true);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("[shortcut] WARN: " + dir + " — " + ex.Message);
            }
        }
    }

    static string ShortcutTarget(string lnkPath)
    {
        try
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return null;
            object shell = Activator.CreateInstance(shellType);
            object lnk = shellType.InvokeMember("CreateShortcut",
                BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            return lnk.GetType().InvokeMember("TargetPath",
                BindingFlags.GetProperty, null, lnk, null) as string;
        }
        catch { return null; }
    }

    /// <summary>
    /// Create or repoint a .lnk via late-bound WScript.Shell COM. Late binding
    /// keeps this compiling under the bare `csc` invocation in
    /// build-launchers.ps1, which has no COM interop reference.
    /// </summary>
    /// <param name="repairOnly">Leave the shortcut alone if it doesn't exist.</param>
    static void WriteShortcut(string lnkPath, string targetExe, bool repairOnly)
    {
        // Right after a start from the Start menu, Explorer can hold the
        // shortcut open without write sharing, and Save fails. Give it a few
        // seconds before giving up (the next pass or start tries again).
        for (int attempt = 1; ; attempt++)
        {
            Exception error = TryWriteShortcut(lnkPath, targetExe, repairOnly);
            if (error == null) return;
            if (attempt >= 6)
            {
                Console.WriteLine("[shortcut] WARN: " + Path.GetFileName(lnkPath) + " — " + error.Message);
                return;
            }
            Thread.Sleep(500);
        }
    }

    /// <returns>null when done (or nothing to do), else what went wrong.</returns>
    static Exception TryWriteShortcut(string lnkPath, string targetExe, bool repairOnly)
    {
        try
        {
            bool exists = File.Exists(lnkPath);
            if (repairOnly && !exists) return null;

            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null)
            {
                Console.WriteLine("[shortcut] skipped — WScript.Shell unavailable");
                return null;
            }
            object shell = Activator.CreateInstance(shellType);
            object lnk = shellType.InvokeMember("CreateShortcut",
                BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
            Type lnkType = lnk.GetType();

            // Don't rewrite a shortcut that's already correct — keeps normal
            // startups free of disk writes and keeps this log quiet.
            if (exists)
            {
                var current = lnkType.InvokeMember("TargetPath",
                    BindingFlags.GetProperty, null, lnk, null) as string;
                if (string.Equals(current, targetExe, StringComparison.OrdinalIgnoreCase)) return null;
            }

            lnkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk,
                new object[] { targetExe });
            lnkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk,
                new object[] { Path.GetDirectoryName(targetExe) });
            lnkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk,
                new object[] { targetExe + ",0" });
            lnkType.InvokeMember("Description", BindingFlags.SetProperty, null, lnk,
                new object[] { "Stremio Neo" });
            lnkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);

            Console.WriteLine("[shortcut] " + (exists ? "repaired " : "created ")
                + Path.GetFileName(lnkPath) + " -> " + Path.GetFileName(targetExe));
            return null;
        }
        catch (TargetInvocationException ex)
        {
            return ex.InnerException ?? ex;
        }
        catch (Exception ex)
        {
            return ex;
        }
    }

    static void WriteAddonVersionMarker(string rootDir)
    {
        try
        {
            string addonDir = Path.Combine(rootDir, "stremio-adult-addon");
            Directory.CreateDirectory(addonDir);
            File.WriteAllText(Path.Combine(addonDir, ".addon-version"), ADDON_VERSION);
        }
        catch (Exception ex)
        {
            Console.WriteLine("[update] WARN: failed to write addon version marker: " + ex.Message);
        }
    }

    /// <summary>
    /// Find a file by name within a directory tree (zip archives often add
    /// an extra nested folder, e.g. node-v20.18.1-win-x64\node.exe or
    /// Prowlarr\Prowlarr.exe). Returns the first match or null.
    /// </summary>
    static string FindFile(string rootDir, string subDir, string fileName)
    {
        string baseDir = Path.Combine(rootDir, subDir);
        // Check direct
        string direct = Path.Combine(baseDir, fileName);
        if (File.Exists(direct)) return direct;

        // Check one level deep (the common nested-folder case)
        if (Directory.Exists(baseDir))
        {
            foreach (string dir in Directory.GetDirectories(baseDir))
            {
                string nested = Path.Combine(dir, fileName);
                if (File.Exists(nested)) return nested;
            }
        }
        return null;
    }

    // ── Service startup ──────────────────────────────────────

    static void StartProwlarr(string prowlarrExe, string dataDir)
    {
        try
        {
            Directory.CreateDirectory(dataDir);
            var psi = new ProcessStartInfo(prowlarrExe, "-nobrowser -data=\"" + dataDir + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(prowlarrExe)
            };
            _prowlarrProc = Process.Start(psi);
            AddToJob(_prowlarrProc);
            Console.WriteLine("[OK] Started Prowlarr (PID " + _prowlarrProc.Id + ") on :" + PROWLARR_PORT);
            PipeOutput(_prowlarrProc, "prowlarr");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Failed to start Prowlarr: " + ex.Message);
        }
    }

    static void StartFlareSolverr(string flaresolverrExe)
    {
        try
        {
            var psi = new ProcessStartInfo(flaresolverrExe)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(flaresolverrExe)
            };
            // Pin port/host so a stale %PORT% from a previous shell or a
            // different FlareSolverr install can't shift our listener.
            psi.EnvironmentVariables["PORT"] = FLARESOLVERR_PORT.ToString();
            psi.EnvironmentVariables["HOST"] = "127.0.0.1";
            psi.EnvironmentVariables["LOG_LEVEL"] = "info";

            _flaresolverrProc = Process.Start(psi);
            AddToJob(_flaresolverrProc);
            Console.WriteLine("[OK] Started FlareSolverr (PID " + _flaresolverrProc.Id + ") on :" + FLARESOLVERR_PORT);
            PipeOutput(_flaresolverrProc, "flaresolverr");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Failed to start FlareSolverr: " + ex.Message);
        }
    }

    static void StartAddon(string nodeExe, string addonEntry, string prowlarrDataDir)
    {
        try
        {
            var psi = new ProcessStartInfo(nodeExe, "\"" + addonEntry + "\"")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(addonEntry)
            };
            psi.EnvironmentVariables["ADDON_PORT"] = ADDON_PORT.ToString();
            psi.EnvironmentVariables["PROWLARR_URL"] = "http://127.0.0.1:" + PROWLARR_PORT;
            psi.EnvironmentVariables["PROWLARR_DATA_DIR"] = prowlarrDataDir;

            _addonProc = Process.Start(psi);
            AddToJob(_addonProc);
            Console.WriteLine("[OK] Started Incognito addon (PID " + _addonProc.Id + ") on :" + ADDON_PORT);
            PipeOutput(_addonProc, "addon");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Failed to start addon: " + ex.Message);
        }
    }

    static void PipeOutput(Process proc, string tag)
    {
        new Thread(() =>
        {
            try { string l; while ((l = proc.StandardOutput.ReadLine()) != null) WriteFiltered(tag, l, false); }
            catch { }
        }) { IsBackground = true }.Start();
        new Thread(() =>
        {
            try { string l; while ((l = proc.StandardError.ReadLine()) != null) WriteFiltered(tag, l, true); }
            catch { }
        }) { IsBackground = true }.Start();
    }

    /// <summary>
    /// Write a child-process log line with our tag, skipping noise. The goal
    /// isn't to be invisible — errors and warnings always pass through — but
    /// to drop the per-request chatter and codec/encoder probe spam that
    /// makes the terminal unreadable. Errors are colorised so they pop.
    /// </summary>
    static void WriteFiltered(string tag, string line, bool isStderr)
    {
        if (line == null || line.Length == 0) return;
        if (LogNoise.IsNoise(tag, line)) return;
        ConsoleColor? color = LogNoise.ColorFor(line, isStderr);
        if (color.HasValue)
        {
            ConsoleColor prev = Console.ForegroundColor;
            try { Console.ForegroundColor = color.Value; Console.WriteLine("[" + tag + "] " + line); }
            finally { Console.ForegroundColor = prev; }
        }
        else
        {
            Console.WriteLine("[" + tag + "] " + line);
        }
    }

    static void WaitForPort(int port, string name, int maxTries)
    {
        for (int i = 0; i < maxTries; i++)
        {
            try
            {
                using (var t = new TcpClient()) { t.Connect("127.0.0.1", port); }
                Console.WriteLine("[OK] " + name + " listening on :" + port);
                return;
            }
            catch { }
            Thread.Sleep(500);
        }
        Console.WriteLine("[WARN] " + name + " not responding on :" + port + " (timeout)");
    }

    // Same as WaitForPort, but on a background thread so the main flow can
    // launch Stremio without waiting for sidecars to finish booting.
    static void WaitForPortAsync(int port, string name, int maxTries)
    {
        new Thread(() => WaitForPort(port, name, maxTries)) { IsBackground = true }.Start();
    }

    // ── Shutdown ─────────────────────────────────────────────

    static int _shutdown = 0;
    static void Shutdown()
    {
        if (Interlocked.Exchange(ref _shutdown, 1) == 1) return;
        Console.WriteLine("Shutting down...");
        SafeKill(_addonProc, "addon");
        SafeKill(_prowlarrProc, "prowlarr");
        // FlareSolverr forks a Chromium tree; killing the parent relies on
        // the job-object's KILL_ON_JOB_CLOSE to reap every descendent.
        SafeKill(_flaresolverrProc, "flaresolverr");
        SafeKill(_baseProc, "base launcher");
    }

    static void SafeKill(Process p, string tag)
    {
        try
        {
            if (p != null && !p.HasExited)
            {
                p.Kill();
                p.WaitForExit(3000);
                Console.WriteLine("  Killed " + tag);
            }
        }
        catch { }
    }

    // ── Port cleanup ─────────────────────────────────────────

    // ── Win32 Job Object (kernel-guaranteed child cleanup) ──
    //
    // When our process dies by ANY means (normal exit, Ctrl-C, clicking
    // the X on the console window, taskkill /F, a crash, or even the
    // machine powering off), Windows decrements the job's handle count.
    // The last handle is held by THIS process, so it reaches zero, the
    // job closes, and KILL_ON_JOB_CLOSE forcibly terminates every process
    // in the job — no cleanup code required.
    //
    // This replaces relying on ProcessExit / CancelKeyPress hooks, which
    // silently don't fire on window-X-button or taskkill /F.

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int JobObjectExtendedLimitInformation = 9;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbLen);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    static IntPtr _job = IntPtr.Zero;

    static void InitJobObject()
    {
        try
        {
            _job = CreateJobObject(IntPtr.Zero, null);
            if (_job == IntPtr.Zero) return;
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            int size = Marshal.SizeOf(info);
            IntPtr ptr = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(_job, JobObjectExtendedLimitInformation, ptr, (uint)size);
            }
            finally { Marshal.FreeHGlobal(ptr); }
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Failed to create job object, child cleanup may be flaky: " + ex.Message);
        }
    }

    static void AddToJob(Process p)
    {
        if (_job == IntPtr.Zero || p == null) return;
        try { AssignProcessToJobObject(_job, p.Handle); }
        catch (Exception ex) { Console.WriteLine("[WARN] AssignProcessToJobObject failed: " + ex.Message); }
    }

    // ── Prowlarr data migration ─────────────────────────────
    //
    // Older versions stored Prowlarr data under each versioned root
    // (<version>\prowlarr\**\data\prowlarr.db), so bumping the launcher
    // lost every indexer. Now it lives in <appRoot>\shared\prowlarr-data.
    // On first run of a new version, if shared is empty, copy in the
    // newest version's data so the user keeps their setup.
    static void MigrateProwlarrDataIfNeeded(string appRoot, string sharedProwlarrData)
    {
        string dbPath = Path.Combine(sharedProwlarrData, "prowlarr.db");
        if (File.Exists(dbPath)) return; // already populated — nothing to do

        string bestSource = null;
        DateTime bestMtime = DateTime.MinValue;
        try
        {
            foreach (string dir in Directory.GetDirectories(appRoot))
            {
                string name = Path.GetFileName(dir);
                if (name == "shared") continue;
                // Find prowlarr.db anywhere under <version>\prowlarr\
                string prowlarrDir = Path.Combine(dir, "prowlarr");
                if (!Directory.Exists(prowlarrDir)) continue;
                string[] dbs;
                try { dbs = Directory.GetFiles(prowlarrDir, "prowlarr.db", SearchOption.AllDirectories); }
                catch { continue; }
                foreach (string db in dbs)
                {
                    DateTime mt = File.GetLastWriteTimeUtc(db);
                    if (mt > bestMtime) { bestMtime = mt; bestSource = Path.GetDirectoryName(db); }
                }
            }
        }
        catch { /* directory walk failed — no migration is fine */ }

        if (bestSource == null) return;
        Console.WriteLine("[MIGRATE] Copying Prowlarr config from " + bestSource);
        try
        {
            CopyDirectory(bestSource, sharedProwlarrData);
            Console.WriteLine("[OK] Migration complete — your indexers carry over.");
        }
        catch (Exception ex)
        {
            Console.WriteLine("[WARN] Migration failed (" + ex.Message + "). You may need to re-add indexers.");
        }
    }

    static void CopyDirectory(string src, string dst)
    {
        Directory.CreateDirectory(dst);
        foreach (string file in Directory.GetFiles(src))
        {
            File.Copy(file, Path.Combine(dst, Path.GetFileName(file)), true);
        }
        foreach (string sub in Directory.GetDirectories(src))
        {
            string name = Path.GetFileName(sub);
            // Skip log dirs — pure noise, and they can be large.
            if (string.Equals(name, "logs", StringComparison.OrdinalIgnoreCase)) continue;
            if (string.Equals(name, "UpdateLogFiles", StringComparison.OrdinalIgnoreCase)) continue;
            CopyDirectory(sub, Path.Combine(dst, name));
        }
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
                        Console.WriteLine("[CLEANUP] Killing " + p.ProcessName + " on :" + port + " (PID " + pid + ")");
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    catch { }
                }
            }
        }
        catch { }
    }
}

// ════════════════════════════════════════════════════════════════════
//  Log filter — drops codec/encoder probe spam and per-request chatter
//  while always letting genuine errors / warnings through. Keeps the
//  terminal usable without hiding anything that matters when something
//  actually breaks.
// ════════════════════════════════════════════════════════════════════
static class LogNoise
{
    // Always show lines containing any of these (case-insensitive) — even if
    // a downstream rule would otherwise filter them. This is the safety net.
    static readonly string[] AlwaysShowKeywords = {
        "error", "exception", "failed", "fatal", "warn", "cannot",
        "unable", "denied", "refused", "timeout", "crash",
    };

    public static bool IsNoise(string tag, string line)
    {
        if (string.IsNullOrWhiteSpace(line)) return true;
        string trimmed = line.TrimStart();

        // Genuine errors / warnings are NEVER noise.
        if (HasAnyKeyword(line, AlwaysShowKeywords)) return false;

        // ── Streaming server (`server.js`): drop the codec/encoder probe ──
        // The Stremio streaming server probes ffmpeg's available formats,
        // codecs, encoders and decoders at startup, which floods stderr with
        // hundreds of `[mov,mp4,m4a,...]`, `Stream #0:0`, and `D....` lines
        // that don't tell anybody anything useful. We keep the high-level
        // status (listening on port, version banner) and drop the rest.
        if (tag == "server")
        {
            // ffmpeg test/probe banners
            if (trimmed.StartsWith("ffmpeg version")) return true;
            if (trimmed.StartsWith("built with")) return true;
            if (trimmed.StartsWith("configuration:")) return true;
            if (trimmed.StartsWith("lib")) return true;          // libavutil/libavcodec/...
            if (trimmed.StartsWith("Input #")) return true;
            if (trimmed.StartsWith("Output #")) return true;
            if (trimmed.StartsWith("Stream #")) return true;
            if (trimmed.StartsWith("Stream mapping")) return true;
            if (trimmed.StartsWith("Press [q]")) return true;
            if (trimmed.StartsWith("size=") || trimmed.StartsWith("frame=")) return true;
            if (trimmed.StartsWith("video:") || trimmed.StartsWith("audio:")) return true;
            // FFmpeg's per-format diagnostic prefix [mov,mp4,...] / [matroska,...]
            // and per-encoder probes [aac @ 0x...] / [libx264 @ ...]
            if (trimmed.Length > 1 && trimmed[0] == '[' && trimmed.IndexOf("@ 0x") > 0) return true;
            // Probe table rows like " D.V... vp9   On2 VP9 ..."
            if (trimmed.Length > 7 && (trimmed.StartsWith("D.") || trimmed.StartsWith(".V")
                || trimmed.StartsWith(".A") || trimmed.StartsWith("..S") || trimmed.StartsWith("D.V")
                || trimmed.StartsWith(".EV") || trimmed.StartsWith(".EA"))) return true;
            // Standalone progress / tabular noise
            if (trimmed.StartsWith("File '") && trimmed.IndexOf("already exists") < 0) return true;
        }

        // ── FlareSolverr: mute per-request access logs, keep startup/errors ──
        if (tag == "flaresolverr")
        {
            // Successful access log lines start with the timestamp + "GET" / "POST"
            if (trimmed.IndexOf("\"GET ") > 0 && trimmed.IndexOf(" 200 ") > 0) return true;
            if (trimmed.IndexOf("\"POST ") > 0 && trimmed.IndexOf(" 200 ") > 0) return true;
            // The "Incoming request" / "Response in NNNms" pairs that print on
            // every solved challenge — useful when debugging, noise otherwise.
            if (trimmed.IndexOf("Incoming request") >= 0) return true;
            if (trimmed.IndexOf("Response in ") >= 0 && trimmed.IndexOf("ms") > 0) return true;
            // Selenium / Chromium driver chatter
            if (trimmed.StartsWith("DevTools listening")) return true;
            if (trimmed.IndexOf("WebDriverException") >= 0 && trimmed.IndexOf("retry") >= 0) return true;
        }

        // ── Prowlarr: drop info-level periodic health checks ──
        if (tag == "prowlarr")
        {
            // Default Prowlarr log lines look like:
            //   2024-05-05 12:34:56.7|Info|HealthCheck|Health check completed
            // Drop the per-minute Info|HealthCheck and HTTP request log lines,
            // keep Warn / Error / Fatal.
            if (trimmed.IndexOf("|Info|") > 0 && (trimmed.IndexOf("HealthCheck") > 0
                || trimmed.IndexOf("|Http|") > 0 || trimmed.IndexOf("|Bootstrap|") > 0)) return true;
            if (trimmed.IndexOf("|Debug|") > 0) return true;
            if (trimmed.IndexOf("|Trace|") > 0) return true;
        }

        // ── Addon: drop per-request access logs that the express logger emits ──
        if (tag == "addon")
        {
            // Express morgan-style log: GET /path 200 12ms
            if (trimmed.Length > 4 && (trimmed.StartsWith("GET ") || trimmed.StartsWith("POST "))
                && (trimmed.IndexOf(" 200 ") > 0 || trimmed.IndexOf(" 304 ") > 0)) return true;
            // Quota / probe heartbeats — only show on threshold change, drop the rest.
            if (trimmed.IndexOf("[probe]") >= 0 && trimmed.IndexOf("ok") > 0) return true;
        }

        return false;
    }

    /// <summary>
    /// Returns a console color to highlight the line, or null for plain.
    /// Errors → red, warnings → yellow, OK banners → green.
    /// </summary>
    public static ConsoleColor? ColorFor(string line, bool isStderr)
    {
        if (HasAnyKeyword(line, new[] { "error", "exception", "fatal", "failed", "crash" }))
            return ConsoleColor.Red;
        if (HasAnyKeyword(line, new[] { "warn", "warning", "denied", "refused", "timeout" }))
            return ConsoleColor.Yellow;
        // Don't colorise plain stderr — many tools (Prowlarr, FlareSolverr) write
        // benign info lines to stderr, and dyeing them red is misleading.
        return null;
    }

    static bool HasAnyKeyword(string line, string[] keywords)
    {
        if (string.IsNullOrEmpty(line)) return false;
        for (int i = 0; i < keywords.Length; i++)
        {
            if (line.IndexOf(keywords[i], StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
        return false;
    }
}

// A small "setting up" window. The launcher is a winexe with no console, so
// without it a first start that downloads Stremio looks like nothing happened.
// Closing it doesn't stop the setup.
sealed class SetupWindow : IDisposable
{
    System.Windows.Forms.Form _form;
    System.Windows.Forms.Label _label;
    readonly ManualResetEvent _shown = new ManualResetEvent(false);

    public static SetupWindow Open(string text)
    {
        var w = new SetupWindow();
        var t = new Thread(() => w.Run(text)) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        w._shown.WaitOne(5000);
        return w;
    }

    void Run(string text)
    {
        try
        {
            System.Windows.Forms.Application.EnableVisualStyles();
            var form = new System.Windows.Forms.Form
            {
                Text = "Stremio Neo",
                FormBorderStyle = System.Windows.Forms.FormBorderStyle.FixedDialog,
                MaximizeBox = false,
                StartPosition = System.Windows.Forms.FormStartPosition.CenterScreen,
                ClientSize = new System.Drawing.Size(460, 110),
                Font = System.Drawing.SystemFonts.MessageBoxFont
            };
            try { form.Icon = System.Drawing.Icon.ExtractAssociatedIcon(System.Windows.Forms.Application.ExecutablePath); } catch { }
            _label = new System.Windows.Forms.Label
            {
                Text = text,
                Location = new System.Drawing.Point(20, 18),
                Size = new System.Drawing.Size(420, 44)
            };
            var bar = new System.Windows.Forms.ProgressBar
            {
                Style = System.Windows.Forms.ProgressBarStyle.Marquee,
                MarqueeAnimationSpeed = 30,
                Location = new System.Drawing.Point(20, 70),
                Size = new System.Drawing.Size(420, 18)
            };
            form.Controls.Add(_label);
            form.Controls.Add(bar);
            form.Shown += delegate { _shown.Set(); };
            _form = form;
            System.Windows.Forms.Application.Run(form);
        }
        catch { }
        finally { _shown.Set(); }
    }

    public void Status(string text)
    {
        try
        {
            var f = _form;
            if (f != null && f.IsHandleCreated) f.BeginInvoke((Action)(() => _label.Text = text));
        }
        catch { }
    }

    public void Dispose()
    {
        try
        {
            var f = _form;
            if (f != null && f.IsHandleCreated) f.BeginInvoke((Action)(() => f.Close()));
        }
        catch { }
    }
}
