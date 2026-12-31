# AI Enhance: a film redrawn by AI

Goal: a poor copy gets a truly better picture. It takes 1 to 12 hours in the background and leaves a
finished film on the PC. In the code it is called "remaster".
Tried and measured first (RTX 5070 Ti, 1920x800 film of 1.5 h); numbers in the memory notes.
The filter that worked while a film played was taken out again on 2026-12-30: two features under one name
were hard to tell apart, and it could only do a fraction of this.

## What people see
- Title page: a purple button opens a card above the streams: copy, quality, sound, **Start**.
  Quick (1 h), **Standard** (default, 2 h), Best (4.5-6 h), Ultra (9-12 h), with the time *on this PC
  for this film*. The sound switch is on by default (the user's wish, 2026-12-30).
- Every quality that was started is a line of its own, at the top of the streams and under its film in
  Downloads: a bar and the time left, pause, cancel; then play and delete. They are made one after the other.
- The card asks what to do with the film (since 2026-12-31, the user's wish): **Redraw it**, for a cam or poor
  copy, or **Upscale to 4K**, for a clean film. Neo guesses which from the names of the copies, and the person
  can change it. 4K has no levels, leaves the sound as it is, says when the list has a real 4K copy, and
  shows a time once this PC has tried it.
- It can be watched before it is finished (since 2026-12-30, the user's wish): the play button is there from
  the start and says how long until the first 3 minutes are made. Caught up with the AI, the film waits
  for another minute of film, with the time that takes, and goes on by itself.
- The first time a quality needs it, its AI is downloaded (base 3.5 GB, RelayVSR 10.2 GB, VOVR 6.4 GB, NVIDIA's upscaler 0.4 GB),
  then tried out on this PC for the real times.
- Closing Neo's window leaves it running by the clock; after a restart it goes on where it was.

## Parts
| Part | Where | Does |
|---|---|---|
| worker | `downloads/ai/worker.py` | film in, finished pieces out: crop, color and veil correction, cuts, RelayVSR, own detail back in, HEVC 10 bit |
| guard | `downloads/ai/guard.py` | starts the worker inside hard limits, stops it before the PC suffers |
| model code | `downloads/ai/relay/` | RelayVSR (Apache-2.0), loaded piece by piece: Quick and Standard |
| frames left out | `downloads/ai/between.py` | Quick and Standard: every second frame, where the motion can be followed, comes from its neighbors |
| fast colors | `downloads/ai/kernels/colors.py` | the slowest steps of `picture.py` as kernels for the card |
| products in 8 bits | `downloads/ai/kernels/eight.py` | the large products of Best's and Ultra's AI in FP8, and the small steps between them as five kernels |
| second AI | `downloads/ai/vovr/`, `detail.py` | VOVR (MIT), rewritten lean: makes up believable detail, in tiles of about 512 |
| paces | `downloads/ai/redraw.py`, `carry.py` | Best: draws every 1st, 2nd or 4th frame by how fast things move; carries the detail to the rest |
| 4K | `downloads/ai/upscale.py`, `Upscaled` in `worker.py`, `planUpscale` in `study.js` | a clean film made larger by NVIDIA's Video Super Resolution, and nothing else done to it |
| sound | `downloads/ai/sound.py`, `voice/` | echo removal, voices apart from the rest (Inworld, Apache-2.0), hiss, even volume, tone, width |
| conversion | `downloads/ai/convert.py` | VOVR's 6.4 GB of files into one of 3.2 GB, tensor by tensor, nothing in them can run |
| jobs | `downloads/remaster.js` | queue, setup, resume, joining the pieces with the film's own sound and subtitles |
| watching early | `downloads/growing.js` | the unfinished film as one ordinary file of full length, put together while it is read |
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

## 4K for clean films (level `uhd`)
- Another thing than the four levels: no correction, no cut-off bars, no softening, no cuts looked for. The film is
  read in its own size (pixels that aren't square are made so, interlaced pictures are woven) and made as large as
  fits into 3840 x 2160, at most four times itself. Less than 1.4 times is refused: it is as good as 4K already.
- Colors are taken from where they stand in the picture (`Colors(beside=True)`). The redrawing levels take them for a
  quarter to half a pixel further on, which no filmed screen shows.
- NVIDIA's code gets and gives 10 bits a color. By default it keeps 8, too few for a night sky without bands. A film in
  1080p is made larger in its mode for good sources, a smaller one in the usual mode, which also cleans traces of
  compression.
- NVIDIA's files aren't Neo's to give away: the setup gets them from NVIDIA, once they are asked for, and leaves them
  as they are, in `models/nvidia` with their license. That license forbids publishing how fast or good its software was
  measured to be: no such figures in this repository, and the page shows only what it measured on the PC it runs on.
- It takes a fraction of what the levels take and is meant for the same evening: a level that is being made steps aside
  for it and goes on afterwards, unless somebody is watching that one.

## Comparing versions (`versions.js`, `useVersions.js`, `VersionsMenu`)
- Only while an enhanced version was opened: one button with the version's name as its badge, and a menu like
  the speed menu's (the user's wish, 2026-12-30). The original opened by itself is an ordinary film.
- mpv gets all versions as one film ("EDL"): its picture tracks are the versions, of the others only the
  picture is taken and opened no sooner than it is chosen. A switch takes 0.15 to 0.2 s, the sound never
  pauses. `!no_clip` is needed with `!delay_open`. If mpv can't open that, the film plays by itself.
- The number of a chosen picture stays for the next file in mpv, so it is set back before each.
- While one is still being made and another is on screen, mpv takes only the sound from the first. It runs ahead
  to where the film ends for now and hung there, deaf to the next switch or jump. So the signs of life at its end
  lie on the sound tracks as well. That is enough: a switch while it waits there costs a third of a second of sound.
- **The Shell takes `loadfile` only with an address and `start=+N`.** With any other option it drops the command and
  says nothing: no film, no error. On 2026-12-30 such films were asked for with `cache-secs` as well, and none of
  them opened in Neo; the stand-in Shell of the tests took it. Its rules are now in `tests/shellRules.js`.

- Hardly has it gone to another version there, mpv takes itself for playing: the page tells by the place (`standsAt`).

## The guard's limit
- What a level takes was also where Windows refused it more. It comes to that within 0.1 GB, so now and then the
  AI ended itself with plenty free. Now the limit is 0.7 GB higher (`IN_HAND`); what must be free to start and what
  is watched (`reserves`) is as before.

## Black and glow (`scatter.js`, `veil.js`, `picture.py`)
- The user's copy came out as grey as it went in (2026-12-30), for three reasons: the AI (RelayVSR) lifts
  black by 2 to 6 of 255, now the copy's own light goes back in (`own_color`, as Best and Ultra had it); the
  veil went off by only as much as the copy needed help, now all of it; and light scattered in the lens
  wasn't known at all.
- Scatter: around everything bright, near and far, a share of its light. Places that are black beside a light
  show how much, over many scenes: the slope of the darkest against the light around them, of the quarter of
  scenes with the least. On made-up cameras that comes within a tenth of the best possible.
- Copies whose contrast was raised afterwards had a constant cut off below. Taking all of the glow off as well
  made dark things black: the cut is measured, too (`cut`), and goes back.
- Judged on 280 pictures from ten made-up cameras, as recorded and with the contrast raised, all from one film
  (Tears of Steel). Black areas: 8.5 before, 5 now, 4.9 in the film.

## Even volume (`sound.py`, 2026-12-30)
- The user's own film showed it: cleaning had made the volume more uneven (range 10.9 -> 15.5 LU, the quietest
  tenth 9 dB lower, 178 instead of 55 jumps of over 10 dB), because it undid the riding of the recorder's level.
- Now voices and the rest get a gain each. Voices: every phrase 0.8 of the way to the level all voices have. The
  rest: loud down, very quiet as it is, up to 7 dB aside while someone speaks. Then -16 LUFS, like such copies.
- To try settings on a whole film within a second: trial folder `ears`, `powers.py` once, then `tune.py`.
- A finished film says what its sound was made with (`made.with`), so that it can be done again (`newerSound`).

## What the user's film showed of the picture (2026-12-30)
- White was brought to full. A film's brightest scenes are at about 0.92 of it (`FULL` in `grade.js`): copies came
  out too bright, and one that was bright enough became more so. Above 0.72 a curve that ends at white.
- An old screen in the film: lines finer than the small picture the AI starts from can show became broad stripes in
  it, and the AI drew them out. What is wrong in the small picture can be told and is taken out, and afterwards
  the copy's own lines go in (`fine_lines`, `with_lines`). Everywhere else nothing changes.

## Speed (looked up again on 2026-12-30)
- Nothing published beats RelayVSR for this: ReCaVSR and SwiftVR are slower, RelayVSR X2 keeps a camera's blur.
- Standard, 70 ms a frame: small model 27, big model 21, colors 14. The big model's blocks that wait in a file
  now lie spread among the others: 17. The color steps, written with fewer copies, take 8 ms instead of 11.6
  where a copy is noisy. In all 14.3 -> 15 frames a second, the same picture. Two thirds of the small model is
  one kernel already written for it.
- `torch.compile` for the color steps gave 16.6, but takes 1 GB more of the PC's memory and over a minute for
  every new size of picture. On this PC the AI then had to run in its smaller way: 12. Left out.
- Instead, since 2026-12-31, the slowest color steps are kernels of their own (`kernels/colors.py`): 13 -> 4.5 ms,
  no memory, 4 s to build once, the same picture (0.02 to 0.09 of 255 off). `picture.py` keeps the plain
  steps: for a PC where Triton doesn't work, and to hold the kernels against (`tests/remasterFast.py`).
- The big model takes 0.32 s a picture as long as at most 14 of its blocks wait in the file, 0.66 with all 30:
  about 14 GB of free allowance is enough for full speed.

## Best and Ultra in little more than half the time (`kernels/eight.py`, 2026-12-31)
- Four fifths of Best's time is the drawing itself, and most of that the AI's transformer. Its card was half idle: some
  3000 small steps between the large products took as long to hand out as the products to do. Now each group of them is
  one kernel, the products are done in 8 bits, which an RTX 40 or 50 does twice as fast, and attention takes NVIDIA's own way,
  which PyTorch for Windows has but doesn't take by itself. One call of it: 144 -> 58 ms.
- On a hard clip at 1920 x 1080 through the guard: Best 6.0 -> 8.9 frames a second, Ultra 3.2 -> 5.0; on a wide film 8.5 -> 12.3
  and 3.9 -> 7.1. As close to the real film as before to the third decimal; 99.9 % of all values within 7 of 255.
- It takes 1.2 GB less. The guard counts on that only once the AI has said that it works on this PC (`NEO_EIGHT`).
- Cards from before the RTX 40, and PCs where Triton doesn't work, do it as before.
- The kernels take numbers as they lie in memory. What comes in may lie crosswise: `contiguous` first, or the picture is noise.
- Tried for Standard's big AI as well, which keeps its weights in 8 bits but turns them back for every product: between 6 %
  faster and 8 % slower, by how many of its blocks wait in the file. Left out.

## Frames that are not drawn (`between.py`, 2026-12-31)
- Quick and Standard: every second frame is left out where that works, and comes from the finished pictures of its
  two neighbors, moved to where the copy shows everything to be in it. Its light, broadly, is its own.
- Whether it works is judged from the copy alone, before anything is drawn: the neighbors' copies, moved the same
  way, against its own. That agrees with the true error (0.91). Any doubt, and the frame is drawn. After four
  failures in a row it is tried only now and then: a try costs 3 ms.
- About a third of all frames, in a battle (Tears of Steel) as in the user's film. Together with the kernels:
  17.3 -> 24.0 and 14.6 -> 19.0 frames a second. As close to the real film as before (0.908 and 0.909), no more
  flicker, 4 % less of the finest detail in those frames, not to be seen side by side.
- Through Neo's own guard at a full 1920x1080, with glow, colors and a tilted screen to put right: Standard
  13.3 -> 16.8 frames a second (16.3 and 14.1 in the ways that need less memory), Quick 20.1 -> 27.0. No more memory
  than before, so the figures in `guard.py` stay. Best and Ultra: the same picture (48 dB), the same speed.
- The clip a new PC is tried out with was a fractal: too fine to follow, nothing was left out, and the first times
  shown were a fifth too long. Now soft shapes drift in it, with noise at times: 30 % left out, 28.0 and 17.7.
- Best chooses how many frames to draw at thresholds: input that differs by 1 of 255 can tip a run that lies right on
  one. Not a fault: over 20 s of film the measure was 0.1209 and 0.1208, 13 of 14 runs were alike.
- Best and Ultra don't do this: Best has its own way (`redraw.py`), Ultra is there for drawing every frame.
- Where Triton doesn't work every frame is drawn, as before.

## The kernels (`kernels/`)
- Triton builds a little C program around each kernel and needs Python's headers for it. Neo's Python has none,
  so on any PC but the one this was made on (built there by another Python, 2026-12-28) Quick and Standard fell
  back to the slow way and ran out of the card's memory. Neo brings a small `Python.h` of its own and gives
  Triton the build step. To test as on a new PC: an empty folder as `TRITON_CACHE_DIR`.

## Watching it early (`growing.js`)
- One Matroska file as long as the finished film, made up while it is read: parts of ten seconds, each with
  512 MB of room in the file, so the index is right before the parts exist. What is left over is an empty
  element that players jump over. Compared packet by packet with a joined film: the same.
- The film's sound and subtitles lie in a file of their own (`layBeside`), in which the film is input 0. Until
  2026-12-31 the call named input 1 for the details: without cleaned sound or subtitles in the film there is
  none, so such a film could only be opened when it was finished.
- A playlist that grows (HLS) was tried first: the player could start near its end, and jumps got stuck.
- Every part must begin with a key frame, exactly at the time the index says: mpv leaves out what is before
  it. The worker's encoder is told so (`part` in job.json). Jobs begun before that can't be watched early.
- Waiting for the AI, the player hangs in a read and can't even jump back. So a packet without a picture
  comes twice a second. After a jump its time lies two parts further: with subtitles on, mpv reads from up
  to ten seconds before the place and leaves out all picture until there.
- Subtitle sync and Skip Intro read other files (all of the sound, the original film): they jump about in
  the whole film and would wait for the AI.
- The job's folder stays until the player is closed, also when the film is finished meanwhile.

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
