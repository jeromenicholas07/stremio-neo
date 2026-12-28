# Remaster: 4K Enhance prepared by AI

Goal: a poor copy gets a truly better picture. The live filter stays for "now"; Remaster takes
1.5 to 7 hours in the background and leaves a finished film on the PC.
Tried and measured first (RTX 5070 Ti, 1920x800 film of 1.5 h); numbers in the memory notes.

## What people see
- Title page, 4K Enhance card: **Play** (live, now) and **Remaster** (better, later).
- A dialog picks the level. Each says what it gives and how long it takes *on this PC for this film*:
  Quick (1.5-2 h), **Standard** (default, 2-2.5 h), High (3-4 h, 2560 wide), Best (6-7 h, 3200 wide).
- First time only: the AI is downloaded (12.3 GB), then tried out on this PC for the real times.
- Downloads shows it from start to end: downloading the film, remastering 34 %, about 1 h 20 min left,
  ready. Pause, continue, cancel. Then **Play** plays the remastered film, everywhere in Neo.
- Closing Neo's window leaves it running by the clock; after a restart it goes on where it was.

## Parts
| Part | Where | Does |
|---|---|---|
| worker | `downloads/ai/worker.py` | film in, finished pieces out: crop, color and veil correction, cuts, RelayVSR, own detail back in, HEVC 10 bit |
| guard | `downloads/ai/guard.py` | starts the worker inside hard limits, stops it before the PC suffers |
| model code | `downloads/ai/relay/` | RelayVSR (Apache-2.0), loaded piece by piece |
| jobs | `downloads/remaster.js` | queue, setup, resume, joining the pieces with the film's own sound and subtitles |
| study | `downloads/study.js` | the same look at the copy the page makes (`grade.js`, `look.js`, `veil.js`) |
| launcher | `StremioLauncher.cs` | brings the files, tells where ffmpeg and the AI folder are, tray text |
| page | `src/services/remaster`, card, dialog, Downloads | everything visible |

## Never freeze the PC (it happened in the trials)
Cause: Windows' memory allowance (RAM + page file) ran out; memory on the card counts too.
1. Starts only when it fits: free allowance, RAM, card and disk are checked, always leaving a reserve.
   Every level has several ways to run (whole, in halves, in thirds): the largest that fits is taken.
2. Windows refuses the worker anything past its limit (job object); the card has a hard ceiling too.
3. Watched five times a second: short of memory, a hot card or a full-screen game stops it at once.
4. It works in pieces of about half a minute, so a stop costs little, and it goes on by itself later.
5. Lowest priority for processor, disk and card; half the processor cores; one job at a time.
6. Files are read piece by piece, never copied whole into memory.
7. The big model works on one frame in 35, so its 30 blocks can wait in a file and come to the card
   one at a time, read ahead (`model.py`, `Away`). Same picture, 4.5 GB less on the card and of the
   allowance, about 7 thousandths of a second more per frame. Used when memory is short.

## Decisions
- Cross-frame sampling before the AI: tried, +0.01, RelayVSR does it itself. Left out.
- Full-size pictures on keyframes, one keyframe in 35, detail mix: in.
- Not above 800 wide input: no truer. Marks printed into a copy stay as they are.
- Windows with an NVIDIA RTX card of 8 GB or more (run inside that limit on a 16 GB card, not
  tried on a real 8 GB one). Elsewhere it is not offered.
