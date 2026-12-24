# Updating Stremio's engine, keeping Neo's interface: plan

Status (2026-12-23): released and tested in the live, signed-in Neo.

Tested there:
- signed in, library, Continue Watching and add-ons kept; saved data 22 → 31,
  with a copy of the old data
- a direct link, a Real-Debrid stream picked by Auto-Pick, and two torrents
- pause, seek, resume (also the first play after opening Neo), a second video
  straight after the first, audio tracks, plain and styled subtitles
- a cut connection and a file that ends early stay in the player; a real end
  leaves it
- opening with no internet; every page opens

On the live site, signed out: the data copy and going back to it.

Not tested: going on to a next episode, Skip Intro and subtitle sync during a
real episode, playing a finished download, Trakt's own history, the iPhone.

One of five torrent starts went back to Home after half a second. The PC was in
use at the time and it didn't happen again, so the cause isn't known.

After a cut connection the picture just stops: nothing says why, and nothing
tries again.

**Decision.** Neo keeps its own interface and stops merging Stremio's. Only the
two engine packages are updated, now and then monthly.

| Package | Now | Target | What it does |
|---|---|---|---|
| `@stremio/stremio-core-web` | 0.54.1 | 0.71.2 | account, library, add-ons |
| `@stremio/stremio-video` | 0.0.70 | 0.4.0 | controls the video player |

The target is always the pair used by Stremio's newest finished release (v6.3.2
today), never the newest on npm. 0.72.0 and 0.5.0 are a day old and not in any
Stremio release yet.

## What was checked (read in Stremio's code, not run)

| Finding | Effect on the plan |
|---|---|
| No command Neo sends was removed; settings only gained fields, and Neo passes unknown ones through | Most of Neo should work unchanged |
| `metaExtensions` is gone, and `useMetaExtensionTabs.js` calls `.map` on it | The details page would go blank. Remove the tabs first |
| The worker moved to `@stremio/stremio-core-web/worker`; `webpack.config.js` has the old path | The build fails until it is changed |
| `init` now also takes `platform` and `os`; missing ones become "unknown" | Pass them |
| The data sent to the player and details pages was partly rewritten | Compare old and new output before trusting it (phase 2) |
| Neo encodes some stream links itself (`encodeStreamForCore.js`, `useIncognitoPlay.js`) | Check the new engine still reads them |
| Saved data goes from version 22 to 31, and the old engine refuses anything newer | Needs a backup and a way back (phase 1) |
| The new video library ignores an end that comes too early (`isKnownEarlyEof`) | Should also fix "a dropped connection counts as finished" |
| Neo installs every new Stremio app version without trying it | Hold it at a tested version (phase 1) |

## What the comparison showed

`scripts/compare-engines.js` ran both engines through the same steps outside the
browser (0.54.1 and 0.71.2):

- Of everything Neo's pages get, only `metaExtensions` is gone; no other field
  disappeared or changed type, no event stopped coming and no new error showed up.
- Saved data went from version 22 to 31 with settings, add-ons and progress
  intact. The old engine refused the new data, and started normally after
  `engineBackup.js` went back.
- Three values changed. Home rows have 50 titles instead of 10, and links in
  Continue Watching end in `?position=…`: `src/services/Core/adaptState.js`
  undoes both. Add-on subtitles have other ids, so a subtitle picked before the
  update is picked by language the next time.

In the video library: styled (ASS) subtitles now follow the "Style ASS
subtitles" setting (on by default), which used to do the opposite, and hardware
decoding no longer copies each frame back to memory.

## Phase 1: safety release (old engine)

Goes out first, so every saved offline copy of Neo already knows the way back
before any data is upgraded.

1. **Data backup.** Before the engine starts, if the saved data is older than
   the engine's version, copy the engine's own keys (profile, library, recent
   library, streams, server addresses, notifications, search history, dismissed
   events, version number) to IndexedDB. Not localStorage: `pruneStorage` keeps
   that small, and "Clear data" wipes it. Keep the last two.
2. **Way back.** If the saved data is newer than the engine, put the matching
   backup back and start normally. The library then catches up from the account.
3. **Hold the Stremio app.** Install only the tested version (5.0.31), on new
   PCs and for updates: a version, address and checksum in
   `StremioLauncherFULL.cs`. Remove the "Install now" banner, which would go
   around the hold.
4. **Remove the add-on tabs** on the details page.
5. **Tests before publishing.** `deploy.sh` runs the specs (without `i18nScan`,
   which always fails) and stops if one fails.

Done when: specs cover backup, way back and hold; released; the live Neo opens
and plays as before.

## Phase 2: engine swap (on a branch)

1. Update the two packages, the worker path and the `init` values.
2. Record what the old and new engine return for the account, details and player
   pages (signed out, public add-ons only) and compare every field Neo reads.
3. Update `useVideo.js` from Stremio's v6.3.2 (Neo never changed it), pass the
   media title, and check `playerShellTransport.js` against the new library's
   list of watched values.
4. Specs, lint and a full build.

Done when: no field Neo reads is missing, and everything passes.

## Phase 3: release and live test

Deploy, then test in the user's own signed-in Neo, asking before closing it:

- opens signed in; library, Continue Watching and add-ons all there
- a direct link and a torrent: play, seek, resume, next episode
- audio tracks, subtitles, subtitle sync, Skip Intro
- Auto-Pick, Trakt, Incognito, a finished download, offline start
- a cut connection no longer skips to the next episode

The way back is tested in specs, not on the user's real data. The iPhone version
uses the same page and needs a quick try on a phone.

If something is badly wrong: publish the previous engine again; phase 1 restores
the backup.

## Phase 4: every month

The scheduled task `stremio-neo-engine-update` runs on the 5th at 10:00. It:

- does nothing until the new engine has been released once
- looks at Stremio's newest finished release that is at least 14 days old
- updates the two packages on a branch, compares what changed
  (`scripts/compare-engines.js`), runs the specs and a full build
- says whether a newer Stremio app is available
- writes a short report and asks before releasing

What an update needs in the code:

1. `package.json` and the lockfile: both versions.
2. `src/common/engineBackup.js`: the new engine's saved-data version in
   `SCHEMA_BY_ENGINE`, and any new `*_STORAGE_KEY` in `ENGINE_KEYS`. Keep the
   older entries.
3. `node scripts/compare-engines.js <old package folder> <new package folder>`:
   install the new package in a scratch folder first and compare it with the one
   in `node_modules`. It takes about 20 seconds. Look at each field it lists.
   Where Neo should get something else, change `src/services/Core/adaptState.js`,
   not the pages.
4. Values can change without a field disappearing: also compare `old.json` and
   `new.json` in the cache folder it prints.
5. `useVideo.js`: take over what changed in Stremio's version of the same file.
6. `playerShellTransport.spec.js` fails if the video library watches a value it
   doesn't know: see the comment there.

When raising the Stremio app's version: Stremio is adding its Mac app's opening
animation to the Windows app (Stremio/stremio-shell-ng#135, not released on
2026-12-24). Neo has its own (`src/index.html`, `src/openingAnimation.js`), so
check that only one of the two plays.

It never publishes by itself: it can't test in the live Neo while nobody is
there, and upgraded data can only be undone through the backup.

## Not included

- Stremio's new pages and features (details page, profiles, themes, live TV).
  Copy single ones over on request. Picture-in-picture needs its own button.
- The other findings of the 2026-12-23 review.
