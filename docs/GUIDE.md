# Stremio Neo guide

[Setup](#setup) · [Auto-Pick](#auto-pick) · [Trakt](#trakt) · [Mac](#mac) · [iPhone and iPad](#iphone-and-ipad) · [Troubleshooting](#troubleshooting) · [Privacy](#privacy)

## Setup

About ten minutes on a Windows PC (on a Mac, see [Mac](#mac)). You don't need to install Stremio: Stremio Neo sets up its own copy of the official Stremio app.

1. **Download [`StremioNeo.exe`](https://github.com/jeromenicholas07/stremio-neo/releases/latest/download/StremioNeo.exe)** and save it somewhere permanent.
2. **Double-click it.** Windows shows a blue "Windows protected your PC" box the first time because the file isn't code-signed: click **More info**, then **Run anyway**.
3. **Let it set up (first time only).** If Stremio is already on the PC, Neo copies it, along with your sign-in and settings. Otherwise it downloads Stremio from Stremio's own site (about 75 MB, a minute or two).
4. **Sign in, or create a Stremio account.** It stores your library, add-ons and settings.
5. **Add your add-ons.** Stremio has nothing to play on its own. Open **Add-ons**, install the ones you trust, and click **Configure** on any that need a key. Add-ons are saved to your account, so you only do this once.

Open Neo from the **Stremio Neo** entry in the Start Menu. You can pin it to Start or the taskbar like any app; if you pinned it with an older version and the pin opens the regular Stremio, open Neo once from the Start Menu and the pin is corrected. Keep it running while you watch; closing it closes Stremio. Neo keeps itself and its copy of Stremio up to date.

**Had the regular Stremio app?** Once Neo has opened, you can uninstall Stremio (**Settings → Apps → Installed apps → Stremio → Uninstall**). Neo keeps its own copy, and your sign-in. When the uninstaller asks about Stremio's data folder, either answer is fine.

## Auto-Pick

**Settings → Modern UI → Playback → Auto-Pick Stream.**

- Drag **Sources** (Real-Debrid cached, other debrid services, P2P) and **Quality** (4K HDR, 4K, 1080p, 720p) into your preferred order. Switch off any you never want.
- If a stream is dead, Neo plays the next best one.
- Real-Debrid sometimes serves a short error clip in place of a removed file. Neo recognises those and skips them.
- When an episode ends, the next one is picked and played.
- Each show's streams page lets you keep the global order or set a custom one, or turn Auto-Pick off for that show.

The stream list is always there if you want to choose by hand.

## Trakt

1. Create a free account at [trakt.tv](https://trakt.tv).
2. In Neo: **Settings → Modern UI → Connect to Trakt**.
3. Paste the code shown into trakt.tv/activate and approve.
4. Click **Sync Now**.

You get watchlist, rating and history sync, scrobbling, and home rows such as Recommended, Trending, IMDb Top 250, Oscar Best Picture, A24 and Studio Ghibli. The **Advanced** fields and TMDB key are pre-filled; leave them unless you have your own.

## Mac

No Terminal needed, and you don't need the regular Stremio app: Stremio Neo sets up its own copy of Stremio.

1. **Download** [`StremioNeo-mac.zip`](https://github.com/jeromenicholas07/stremio-neo/releases/latest/download/StremioNeo-mac.zip). Safari unzips it for you; in Chrome, double-click the zip in your Downloads folder. Drag **Stremio Neo** into **Applications**.
2. **Open it once.** Double-click **Stremio Neo** in Applications. macOS says it can't check the app for malware. That's expected, because Stremio Neo is free and isn't registered with Apple. Click **Done**.
3. **Allow it.** Click the Apple menu (top-left corner) → **System Settings** → **Privacy & Security**. Scroll down to *"Stremio Neo" was blocked* and click **Open Anyway**. Enter your Mac password (or use Touch ID), then click **Open Anyway** once more.
4. **Let it set up (first time only).** Stremio Neo fetches the official Stremio app from Stremio's own site (about 120 MB, a minute or two), then opens. If the regular Stremio app is already installed, it copies that instead. Sign in with your Stremio account.

- No **Open Anyway** button? It only shows for about an hour after step 2. Do step 2 again, then step 3.
- On macOS 14 or older, step 3 is simpler: right-click **Stremio Neo**, choose **Open**, then **Open**.
- Comfortable with Terminal? This one line does steps 1 to 3 for you (every Mac already has what it needs):

  ```
  curl -fsSL https://raw.githubusercontent.com/jeromenicholas07/stremio-neo/main/mac/install.sh | bash
  ```

**Every day**

- Open **Stremio Neo** from Applications, or keep it in the Dock: right-click its icon while it's open, then **Options → Keep in Dock**.
- Coming from a version before 2.4.0? Download it again and replace the old one. If you had kept Stremio's icon in the Dock, drag that one out and keep the new one.
- You can delete the regular Stremio app from Applications. Stremio Neo keeps its own copy, with the same account, add-ons and library.
- To remove Stremio Neo completely, delete it from Applications, then in Finder choose **Go → Go to Folder…**, enter `~/Library/Application Support` and delete the **Stremio Neo** folder.

The Mac app plays torrents and debrid streams through Stremio's own streaming server. It doesn't include the helper services the Windows launcher runs, so the subtitle-sync speed-up, blocked-file check and optional extras are Windows only. Please [open an issue](https://github.com/jeromenicholas07/stremio-neo/issues) if it doesn't start.

## iPhone and iPad

Nothing to install from the App Store. First do [Setup](#setup) on a computer, so your account has its add-ons.

1. In **Safari**, open [jeromenicholas07.github.io/stremio-neo](https://jeromenicholas07.github.io/stremio-neo/#/).
2. Tap **Share → Add to Home Screen → Add**.
3. Open **Stremio Neo** from the Home Screen and log in.
4. Leave **Settings → Streaming** server URL empty.
5. Install [Infuse](https://apps.apple.com/app/infuse-7/id1136220934) or VLC. When Safari can't play a format (MKV, HEVC, AC3, 4K HDR), the player offers a button to open it there.

Peer-to-peer streams don't work on iPhone; you need an add-on backed by a service such as Real-Debrid. More detail in [IOS.md](IOS.md).

## Downloads

Windows only. Save things to watch later without internet:

- **A film or episode:** press the download button next to it, or next to any stream in the list to choose that exact one.
- **A whole season:** open the show and press **Download season**. It shows the total size and whether it fits first.
- **Watch and manage:** open **Downloads** at the top. Pause, delete, or change the folder and how much space downloads may use.
- **Watching something?** Downloads wait while you stream, so they don't slow it down, and carry on afterwards. They keep going while you watch something you've downloaded.
- **No internet?** Open Neo as usual. It goes to your downloads, and they play with their subtitles.

Before a flight, let the downloads finish, then open Neo once with Wi-Fi off to check.

Under **Settings → Modern UI → Downloads** you can also let downloads finish after Neo is closed, and switch on **automatic downloads** (also on the Downloads page). They fetch what you're watching and the next episodes of each show, from the top of Continue Watching down, until the space you set is used up. Titles you haven't watched for a month or only opened are left out until you watch them again. Which files they pick follows your Auto-Pick settings. They are off by default. Without a service like Real-Debrid, downloads are peer-to-peer, so others sharing the same file can see your IP address.

## AI Enhance

An AI redraws a poor copy of a film on your PC, clean and in much finer detail, or [makes a clean film 4K](#a-clean-film-in-4k). Redrawing takes hours, but it runs in the background and the result is a film you can play like any other. Windows only, with an NVIDIA RTX card with 8 GB or more.

1. On a film's or episode's page, press the purple **AI Enhance** button at the bottom left. A card opens above the streams, with **Redraw it** chosen for a cam and **Upscale to 4K** for a clean film. If Neo guessed wrong, choose the other one.
2. The card shows the copy it will use, Auto-Pick's first choice. Press **Change** to use another one. If the film is already downloaded, that copy is used.
3. Pick a quality and press **Start**. The time beside each one is for this film on your graphics card.
4. It gets a line of its own at the top of the streams, with a bar and the time left. Its play button opens after a short while already (see below).

You can start more than one quality of the same film. Each has its own line and is made one after the other. **Downloads** shows the same lines under the film, with play, pause and delete for each. A film that's already downloaded can be started there, too, with the wand.

| Quality | A 1.5-hour film on an RTX 5070 Ti | |
|---|---|---|
| Quick | 1 to 1.5 h | Clean and steady, with less fine detail |
| **Standard** | 1.5 to 2.5 h | Natural faces and fabric, close to the copy |
| Best | 5 to 7 h | The AI adds lifelike skin, hair and fabric. It draws every frame where things move fast, fewer in calm scenes |
| Ultra | 9 to 12 h | The same for every single frame. Steadiest in fast action |

- **Watch it before it's finished:** the sound is cleaned first, then the picture is made from the beginning on. As soon as the first three minutes are there, you can press play; until then the button says how long that takes. For a two-hour film on an RTX 5070 Ti it's about 15 minutes with Quick or Standard, 20 to 35 with Best or Ultra. When you catch up with the AI, the film stops, says for how long, and goes on by itself. That happens now and then with Standard, rarely with Quick, and most of the time with Best and Ultra, which are better left to finish. The part that's ready is marked on the seek bar, and you can't jump past it.
- **The sound, too:** **Clean up the sound** is on by default and made for recordings from a cinema. Hall echo, hiss and audience noise go, voices get clearer, and thin sound gets its highs and lows back. The volume is even: quiet voices come up, battles come down, and music makes room while someone speaks. A film finished by an older Neo has a sound button in its line that does only this again, in minutes. It takes about 8 minutes for a 1.5-hour film. The original sound stays as a second track, which you can pick in the player. To change only the sound of a finished film, open the card, pick its quality and flip the switch: that takes minutes.
- **The first time:** Neo downloads what the quality you pick needs, once: about 14 GB for Quick and Standard, about 10 GB for Best and Ultra. Then it tries them for a few seconds, so the times you see are for your PC. You can remove all of it again in **Downloads**; enhanced films stay.
- **Closing Neo** leaves it running, with an icon by the clock. After a restart it carries on where it was.
- **Your PC stays yours:** it runs behind everything else, on half of the processor, and only starts when there's enough free memory, always leaving some for other programs. It keeps going while you watch something in Neo: the film always comes first on the graphics card. It steps aside while a game or any other program is full screen, on battery, and when the graphics card gets hot, then goes on by itself. When it says it's waiting for memory, close a few apps. The PC doesn't go to sleep by itself while it works, so it can run overnight.
- **Compare while you watch:** while an enhanced film plays, the bar at the bottom of the player has a wand button, and its badge says which version is on. It opens a menu with Original, Quick, Standard and so on: one click changes the picture on the spot, the sound goes on. Press **V** to flip between the last two.
- **Colors and dark scenes** are put right on the way: the grey veil a camera lays over the dark goes, so black is black. So does the glow a lens spreads around everything bright, as far as it's in all of the film; a glow that belongs to a scene stays. A tilted screen is straightened, and a tint that every scene has is taken out. Fog keeps its grey, and a film that's meant to be golden or cold stays that way.
- **What it can't do:** what a copy barely shows, the AI has to guess. With Best and Ultra it guesses boldly: a small or blurry face can come out a little different, a plain cloth can get a texture, and tiny things flying past can vanish. Unreadable text stays unreadable. Logos and subtitles printed into a copy stay. HDR copies can't be enhanced.
- Redrawn films are up to 1920 wide and the player enlarges them to your screen. Having this AI redraw them in 4K took about four times as long and looked hardly better. **Upscale to 4K** (below) is something else: it only makes a clean film larger.
- Auto-Pick and **Play** use the best enhanced version you have. The film as it was downloaded stays as its own line.
- The AIs are [RelayVSR](https://github.com/kopperx/RelayVSR) (Apache 2.0) for Quick and Standard, [VOVR](https://huggingface.co/VCLab-PolyU/VOVR) (MIT) with [DINOv2](https://github.com/facebookresearch/dinov2) (Apache 2.0) for Best and Ultra, and [Inworld Voice Isolator](https://huggingface.co/inworld/voice-isolator-v1.5) (Apache 2.0) for the sound.

### A clean film in 4K

For films that look good already, such as an old one that only came out in 1080p, choose **Upscale to 4K**. On a 4K screen its edges and fine detail get crisper than the player makes them. It stays true to the film, so don't expect a different picture. The sound isn't touched.

- It takes far less time than redrawing. A quality that is being made steps aside for it, so you can start it before you watch, and goes on afterwards.
- The first time, Neo downloads NVIDIA's upscaler (about 0.4 GB) and tries it for a few seconds. Then the card shows the time for your graphics card. The upscaler comes from NVIDIA and is used under [NVIDIA's license](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-software-license-agreement/).
- The file is large: about 20 GB for a two-hour film, up to twice that for one with much grain.
- If the list has a real 4K copy, the card says so. That one shows more than any upscaling. HDR copies are left as they are.

## Optional extras

Off by default, under **Settings → Modern UI**: torrent search results in Search, and a PIN-locked private section. Windows only; they download extra components when switched on.

## Troubleshooting

| Problem | Fix |
|---|---|
| Stremio opens blank | Close everything and run Stremio Neo again. The interface loads from the web, so check your connection. |
| Launcher closes at once, or "port in use" | An old copy is running. In Task Manager, end `Stremio` and `StremioLauncher` tasks, then retry. |
| Nothing plays | That's the add-on side. Check your add-ons are still installed and configured. |
| Auto-Pick chose the wrong stream | Reorder or switch off sources and qualities, or turn Auto-Pick off for that show. |
| I had the older "Stremio Custom UI" launcher | It updates itself to Neo on its next start. If it opens blank, download `StremioNeo.exe`. |
| Start over | Delete `%LOCALAPPDATA%\StremioLauncherFULL`, then download and open `StremioNeo.exe` again. It sets everything up again; you'll need to sign in again. |
| Remove it | Delete `%LOCALAPPDATA%\StremioLauncherFULL` (it holds Neo's copy of Stremio too), `StremioNeo.exe` if you saved one elsewhere, and the **Stremio Neo** Start Menu entry. A regular Stremio install, if you kept one, is untouched. |
| iPhone: no "Add to Home Screen" | You're not in Safari. |
| iPhone: sound but no picture | Tap the **Infuse** or **VLC** button in the player. |

## Privacy

- Neo talks to the same services Stremio does, plus Trakt and TMDB if you use those features.
- Page views are counted anonymously with [GoatCounter](https://www.goatcounter.com): no cookies, no personal data.
- Shared Trakt and TMDB app keys are included so things work out of the box; you can enter your own. Connecting Trakt signs in to your own account.
- A file's own subtitles are used when it has them in your language. Downloaded ones are synced to what is said, scene by scene.
- Subtitle sync runs entirely on your device. The speech model (about 200 MB, or 40 MB without a graphics card) downloads once.
