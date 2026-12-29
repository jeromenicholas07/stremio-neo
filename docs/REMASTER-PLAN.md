# AI Enhance: a film redrawn by AI

Goal: a poor copy gets a truly better picture. It takes 1.5 to 12 hours in the background and leaves a
finished film on the PC. In the code it is called "remaster".
Tried and measured first (RTX 5070 Ti, 1920x800 film of 1.5 h); numbers in the memory notes.
The filter that worked while a film played was taken out again on 2026-12-30: two features under one name
were hard to tell apart, and it could only do a fraction of this.

## What people see
- Title page: a purple button opens a card above the streams: copy, quality, sound, **Start**.
  Quick (1.5 h), **Standard** (default, 2.5 h), Best (4.5-6 h), Ultra (9-12 h), with the time *on this PC
  for this film*. The sound switch is on by itself when the name says it's a recording from a cinema.
- Every quality that was started is a line of its own, at the top of the streams and under its film in
  Downloads: a bar and the time left, pause, cancel; then play and delete. They are made one after the other.
- The first time a quality needs it, its AI is downloaded (base 3.5 GB, RelayVSR 10.2 GB, VOVR 6.4 GB),
  then tried out on this PC for the real times.
- Closing Neo's window leaves it running by the clock; after a restart it goes on where it was.

## Parts
| Part | Where | Does |
|---|---|---|
| worker | `downloads/ai/worker.py` | film in, finished pieces out: crop, color and veil correction, cuts, RelayVSR, own detail back in, HEVC 10 bit |
| guard | `downloads/ai/guard.py` | starts the worker inside hard limits, stops it before the PC suffers |
| model code | `downloads/ai/relay/` | RelayVSR (Apache-2.0), loaded piece by piece: Quick and Standard |
| second AI | `downloads/ai/vovr/`, `detail.py` | VOVR (MIT), rewritten lean: makes up believable detail, in tiles of about 512 |
| paces | `downloads/ai/redraw.py`, `carry.py` | Best: draws every 1st, 2nd or 4th frame by how fast things move; carries the detail to the rest |
| sound | `downloads/ai/sound.py`, `voice/` | echo removal, voices apart from the rest (Inworld, Apache-2.0), hiss, level, tone, width |
| conversion | `downloads/ai/convert.py` | VOVR's 6.4 GB of files into one of 3.2 GB, tensor by tensor, nothing in them can run |
| jobs | `downloads/remaster.js` | queue, setup, resume, joining the pieces with the film's own sound and subtitles |
| study | `downloads/study.js` | what kind of copy it is: colors, softness, where the screen sits (`grade.js`, `look.js`, `veil.js`) |
| launcher | `StremioLauncher.cs` | brings the files, tells where ffmpeg and the AI folder are, tray text |
| page | `src/services/remaster`, `EnhanceForm`, `EnhancedRow`, `MediaRow`, Downloads | everything visible |

## Never freeze the PC (it happened in the trials)
Cause: Windows' memory allowance (RAM + page file) ran out; memory on the card counts too.
1. Starts only when it fits: free allowance, RAM, card and disk are checked, always leaving a reserve.
   Every level has several ways to run: the fastest that fits is taken.
2. Windows refuses the worker anything past its limit (job object); the card has a hard ceiling too.
3. Watched five times a second: short of memory, a hot card or a full-screen game stops it. The AI is told to (a Windows event) and ends what the card is at; after 2.5 seconds, or at once when memory is short, it is ended. One that says nothing for 15 minutes hangs, and is started again.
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
- High and the old Best (RelayVSR at 2560 and 3200 wide) are gone: slower than the new Best and plainly
  worse by eye. A score of faithfulness had said otherwise; judge by eye first.
- Best draws fewer frames only where little moves: every 4th one in fast scenes smeared faces, lost
  colors and put dots on skin. The copy's own broad color goes back in, the AI drifts.
- Drawn at 1080p, not 720p (smaller faces got wrong mouths) and not at 4K (4 times the time for little).
- Cuts are found patch by patch, following the motion: 128 of 129 found in the trials, none invented.
- Windows with an NVIDIA RTX card of 8 GB or more (run inside that limit on a 16 GB card, not
  tried on a real 8 GB one). Elsewhere it is not offered.
