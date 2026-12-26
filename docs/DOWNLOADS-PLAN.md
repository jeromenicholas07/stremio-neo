# Downloads and auto-download: plan

Status (2026-12-22): built, deployed and released as v2.3.0. Tested in the live,
signed-in app:
- a Real-Debrid film (17 GB) and a torrent (143 MB in 51 s), both with subtitles
- opening Neo and playing a download with no internet in Stremio's own window
- offline progress reaching the Stremio account
- finishing after Neo is closed, "Show in folder" and the folder picker
- the season window's sizes and limit check (cancelled, no season downloaded)
- what automatic downloads would pick without a debrid service (not downloaded)

Not tried for real: a whole season from start to finish, automatic downloads
left running for days, and a PC with its network switched off (the test blocked
the internet for Neo's window only).

Found by the live tests and fixed: torrents whose add-on names no trackers never
started, the first subtitles offered could be an archive that can't be used, and
the default folder could land inside OneDrive.

**Goal**
- Download any film, episode or whole season and watch it with no internet,
  for example on a flight.
- Fetch what the person is watching, and the next episodes, automatically.
- Stay inside a disk limit.

**Base.** Branch from the launcher fix, `claude/launcher-origin-lock`, which
sits on `fork/main` (`7227dfa80`). The local `main` checkout is 40 commits
behind and predates the standalone Windows app.

## What exists today

| Finding | Effect on the plan |
|---|---|
| Stremio's local server serves any torrent file at `127.0.0.1:11470/<infoHash>/<fileIdx>`, with range requests | Torrents and direct links are both plain HTTP copies that can resume. |
| Torrents already land in `stremio-cache`, but that folder has its own limit and deletes the least recently used files | The cache can't hold downloads. Finished files need their own folder. |
| Skip Intro already works out each show's next episode and picks a stream for it (`services/skipSegments/continueWatching.js`) | Auto-download and season downloads reuse that logic. |
| A player link carries the stream, add-on, show and episode separately (`routesRegexp.js`, `player`) | A local file can be swapped in while watch progress keeps working. To be proven in phase 2. |
| Neo ships Stremio's own Node runtime (18.12) | The download engine can be JavaScript, covered by the existing Jest tests. |
| **Neo has no offline copy of itself.** Its service worker never finishes installing | Without a fix, Neo can't open on a plane. See phase 3. |

### Not using Stremio's own downloader

Stremio's server contains a downloader, and upstream has a Downloads page with
season support. Upstream only offers it to supporter accounts
(`profile.features.downloads`; other accounts see a supporter pitch instead).
The check is in the interface, so our launcher could switch the downloader on,
but that would hand a paid feature to every Neo user.

It would also need extra work: it saves to a fixed folder on C:, has no disk
limit and has no auto-download.

## Design

```
Neo page  ->  launcher :12470 /_launcher/downloads/*  ->  engine :12472
                 (checks who is calling)                    |  copies from :11470
                                                            |  or a direct link
                                                            v
                                               Videos\Stremio Neo\<Show>\...
```

- **Engine:** new `downloads/` folder with `engine.js` (queue, copying, index),
  `policy.js` (disk and queue rules, pure functions) and `server.js`. It is
  embedded in `StremioLauncher.exe`, run by the bundled runtime and bound to
  loopback only.
- **Who may call it:** after the launcher fix, `/_launcher/*` refuses requests
  without Neo's `Origin`, and anything coming from Node or ffmpeg. That suits
  the page's own calls, but the video player, Skip Intro and subtitle sync
  could not open a file there. So:
  - Control calls (add, pause, delete) go only through the launcher. It passes
    a secret, made fresh at each start, that the engine requires.
  - Video files, subtitles and saved details are read straight from the
    engine, at addresses with a long random token for each download.
- **Copying:** append to `<name>.part`, resume from its length, check the final
  size, then rename. One torrent or two direct links at a time.
- **Files:** ordinary video files with matching `.srt` subtitles, named
  `Show - S01E02 - Title.mkv`. They also open in VLC and can be copied to a
  phone or tablet.
- **Index:** kept in Neo's own data folder, not beside the videos.
- **Stalls:** retry with growing gaps. After 30 minutes without data, an
  automatic or season download tries the next best stream; a single manual one
  shows the reason with a Retry button.

### Direct links (Real-Debrid and others)

- These links often contain the person's account key and they expire. The
  engine keeps them in memory only and never writes them to disk or logs.
- After a restart, the Neo page looks up the same file again and hands the
  engine a fresh link.
- A tiny file in place of the real one means "removed" or "still being
  prepared". Neo already recognises these. Removed files move to the next
  stream; ones being prepared are retried.
- The engine only accepts `http(s)` links to public addresses.
- Live and playlist streams (`.m3u8`) can't be downloaded in this version; the
  button is hidden for them.

### Whole seasons

1. **Download season** button on the season's episode list.
2. Choose quality, subtitles language, and whether to skip watched episodes.
   Defaults come from Auto-Pick.
3. Neo picks a stream for each episode, preferring one release for the whole
   season, and a season pack when there is one.
4. It shows the total before starting, such as "10 episodes, 18.4 GB, fits",
   and lists any episode with no usable stream.
5. Episodes download in order, so the first ones are ready first. One failure
   doesn't stop the rest.

### Offline

Each download also saves what the player normally fetches online:

- show and episode details, poster and episode pictures
- subtitles in the preferred languages from the person's subtitle add-ons
- Skip Intro results, when they are ready

The engine serves these to the player in the same format an add-on uses, so
the title, episode list and next episode come from disk. An item is marked
**Ready offline** only when the video and its saved details are all there.

### Disk rules

| Rule | Default |
|---|---|
| Limit for all downloads | 50 GB, or a quarter of free space if smaller |
| Free space always left on the drive | 20 GB |
| Largest automatic episode | 5 GB |
| Largest automatic film | 15 GB |

- The full size is reserved before a download starts. For torrents, the
  free-space check counts the file twice, because the server's cache holds a
  second copy while it downloads.
- To make room, Neo removes **automatic downloads you have watched**, oldest
  first.
- It never removes manual downloads, unwatched files or the file being played.
- A manual or season download that goes over the limit asks whether to raise
  it. Automatic ones wait instead.
- Only files listed in the index and inside the downloads folder can ever be
  deleted.

### Auto-download

Changed on 2026-12-26. Until then it was for people without a debrid service
only: anyone with one was skipped, and so were films and all but 3 shows.

- **What:** what the person is really watching in Continue Watching: films, and
  for each show the episode they are on plus the next 2. Left out: titles not
  watched for 30 days, unless a new episode came out for someone who was up to
  date, and titles watched for less than 5 minutes in all. Of a show they
  haven't finished an episode of, only the one they are on.
- **Order:** the top of the list first, each show with its next episodes before
  the title below it. The page (`keeper.js`) gives the engine a few at a time,
  so a title that moves to the top goes before whatever hasn't started. Ones the
  person asked for themselves always go first.
- **Which file:** the person's Auto-Pick settings decide: sources, qualities,
  their order, the language, and the choices made for one show. They also count
  while Auto-Pick is off. Changing them looks up again whatever hasn't started.
  Downloads add the size limits above, and P2P needs 5 seeders. Two differences
  on purpose: a title that has a debrid stream is never downloaded over P2P, and
  a debrid source that is switched off stays off, where Auto-Pick lets it in as
  part of its add-on.
- **The right file** (`rightFile.js`): never one whose name says it is another
  episode, year or film, or a cinema recording. Of the same quality the surest
  goes first: the show's name and episode number in it, English only, at most
  60 MB a minute (150 in 4K). Too many doubts and it isn't downloaded. If the service sends
  another episode than the add-on named, the next stream is used.
- **P2P**, which this is mainly for (people with a debrid service only ever get
  its files): a torrent with fewer than 20 seeders goes after healthy ones of the
  next lower quality, and "4K" upscaled from less is never used. Torrents run one
  at a time, so one that would need more than 12 hours at its speed after 10
  minutes is swapped for another, twice at most. One that would need more than a
  day, with no other left, makes way and is tried again after 3 hours.
- **Space:** once the next one in the order doesn't fit, nothing below it starts.
  Unwatched downloads are never removed for it.
- **Bandwidth:** every download, not only automatic ones, pauses while anything
  is streaming from the internet, and carries on while a downloaded file is
  playing. Stremio's server goes on fetching a torrent nobody reads, so a held
  torrent is also dropped there, unless it is the one being watched.
- **Turning it off** stops them at once: what hadn't started is taken out, what
  had is paused with what it has, and goes on when it is turned on again.
- **Off by default.** The switch explains that P2P shares pieces with other
  people and shows your IP address to them, as P2P streaming already does.

## Phases

### 1. Engine and disk rules
- Start from `claude/launcher-origin-lock` (`71a371471`), or from `fork/main`
  once that is merged. It locks `/_launcher/*` to Neo's own pages.
- Build the engine for torrents and direct links, start and stop it from
  `StremioLauncher.cs`, and add it to `build-launchers.ps1`.
- **Done when:** tests cover the limit, free-space floor, what gets removed,
  resume, a damaged index and a file deleted by hand. A real download survives
  the launcher being killed halfway. No link or key appears on disk or in logs.
  Another website can't add, list or delete downloads, including through the
  streaming server's `/proxy/` route.

### 2. Manual downloads: film, episode, season
- Download button on streams and episodes, and the season flow above.
- Downloads page grouped by show: pause, resume, retry, delete, open folder,
  space used.
- A downloaded copy goes first in Auto-Pick and starts without waiting for
  add-ons. If it fails to play, the normal list takes over.
- **Done when:** a season downloads from Real-Debrid and from P2P, a file plays
  in the real app, and its progress shows in Continue Watching.

### 3. Watching with no internet
- **Fix Neo's offline copy.** Its file list includes
  `.well-known/apple-app-site-association`, which returns 404 on the live site.
  One failed file cancels the whole install, which matches the empty cache on
  this PC. Leave that file out of the list, and make the build fail if any
  listed file is missing.
- Open on the Downloads page when there is no connection.
- Save details and subtitles with each download; play the next episode from
  disk.
- Check the launcher starts offline without error boxes or long waits.
- **Done when:** with the network off and the PC restarted, Neo opens, plays
  two downloaded episodes in a row with subtitles, and the progress reaches the
  Stremio account once back online.

### 4. Auto-download and settings
- Move the next-episode logic out of Skip Intro so all features share it.
- Settings → Modern UI → Downloads: on/off, limit, folder, quality, episodes
  ahead, subtitle languages, remove after watching.
- **Done when:** finishing an episode queues the right next one, and a tiny
  limit is never exceeded.

### 5. Carry on after closing Neo
- Optional switch: when the window closes with items queued, finish them from a
  tray icon, then exit. Without this, downloads only run while Neo is open.
- **Done when:** reopening Neo mid-download takes over cleanly and Quit stops
  everything.

### 6. Release
- Bump `BASE_LAUNCHER_VERSION`, `LAUNCHER_VERSION` and `WEB_UI_CACHE_VERSION`;
  update the README and guide; publish v2.3.0.
- Older launchers have no engine, so the page hides the feature until they
  update.

## Devices

| Device | This plan |
|---|---|
| Windows laptop | Full support: download there before the flight |
| Phone or tablet | Copy the files over and play them in VLC or Infuse. Progress doesn't sync back. |
| Mac | Not covered. The Mac app has no helper process, so the engine needs its own start-up there. |

Downloads stay on the computer that made them.

## Risks

- **Offline is the least certain part.** It relies on Stremio's shell using the
  saved copy of the page. Prove that first, before building the rest of
  phase 3. If it fails, the video files still play in VLC.
- **Offline progress** should sync later, because Stremio's core keeps the
  library on the device. Tested live, 2026-12-22.
- **Speed:** Stremio's torrent speed profile also limits P2P downloads. On its
  lower profiles a 2 GB episode takes about 20 minutes at best.
- **Deleting the wrong file** is the worst possible bug, so the rules are pure
  functions with tests before any interface exists.
- **Stremio updates** could change the torrent address format. Phase 1 adds a
  start-up check that turns the feature off with a message instead of failing.
- **Testing needs a real torrent.** Use a freely licensed film such as Sintel
  (about 130 MB), after asking first.
