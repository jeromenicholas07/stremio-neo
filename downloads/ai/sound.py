"""The sound of a poor copy, cleaned: a microphone in a hall, turned back into a film's.

First, block by block: the hall's echo goes (what can be foretold from a moment ago is
echo: Weighted Prediction Error), an AI tells the voices from the rest (voice/, see
NOTICE.md), and the steady hiss goes from both. Then, knowing the whole film: the tone is
brought to where films usually are, highs the microphone didn't hear are continued from
what lies below them, voices and the rest are each brought to an even level, so that
nobody has to reach for the volume, and the rest, not the voices, gets some width.

Everything is kept in files in the job's folder, so that it can stop and go on.
"""

import json
import math
import os
import subprocess

import numpy as np
import torch
import torch.nn.functional as F

RATE = 48000
MADE = 2  # see SOUND_MADE in remaster.js
SILENT = 1e-5
LOUDNESS = -16.0  # LUFS; about where such copies are, so that going from one to the other is no jump
SIZE, STEP = 2048, 512  # of the spectra the mix is made in
BLOCK, LAP = 3750 * STEP, 192 * STEP  # 40 seconds done at once, 2 of them shared with the next
FRAMES = RATE / STEP  # a second
BANDS = [80 * 2 ** (i / 3) for i in range(24)]
# How loud the bands of a film usually are, in dB.
USUAL = ((60, -2), (100, 0), (200, -1), (400, -2), (800, -5), (1600, -9), (3150, -13), (6300, -19), (12500, -27), (18000, -36))
HEARD_UP_TO = 6300  # Hz; a camera's microphone tells little above
# Even: how far a phrase is brought to the level all voices in the film have, in dB for
# each dB it is off, and at most so far up and down.
EVEN, UP, DOWN = 0.8, 12, -8
# The rest, in dB against the voices' level: what is there, and what becomes of it. Music
# and noise as loud as the voices stay about there, what is far louder comes down.
REST = ((-80, -80), (-40, -39), (-22, -20), (-10, -9.5), (0, -1.5), (10, 4), (20, 7.5), (40, 12))
UNDER = 12  # and so far under the voices it is taken, by up to ASIDE dB, while someone speaks
ASIDE = 7
QUIET = (0.2, 0.16)  # so much of the hiss stays, in the rest and in the voices: without any it sounds dead
SIDE, MIDDLE = 0.42, 0.72  # how much of the rest goes to the sides, and to the middle
# Samples that the limiter (5 ms) and ffmpeg's AAC put before the first one. As many are
# left out, or the sound would come late.
LEAD = 240 + 1024
NO_WINDOW = 0x08000000


def spectrum(x, size, step):
    return torch.stft(x, size, step, window=torch.hann_window(size, device=x.device), return_complex=True)


def sound_of(z, size, step, length):
    return torch.istft(z, size, step, window=torch.hann_window(size, device=z.device), length=length)


def spread(x, down, across):
    """The mean around each value of [bins, frames]."""
    x = F.pad(x[None, None], (across // 2, across // 2, down // 2, down // 2), mode="replicate")
    return F.avg_pool2d(x, (down, across), 1)[0, 0]


# ── Block by block ──────────────────────────────────────────────────────────


def without_echo(x, taps=36, delay=4, rounds=3, together=96):
    size, step = 1536, 384
    whole = spectrum(x, size, step)
    least = 1e-10 * float((whole.abs() ** 2).max())
    for first in range(0, len(whole), together):
        heard = whole[first:first + together].to(torch.complex128)
        bins, frames = heard.shape
        before = torch.zeros(bins, frames, taps, dtype=heard.dtype, device=heard.device)
        for tap in range(taps):
            before[:, delay + tap:, tap] = heard[:, :frames - delay - tap]
        dry = heard
        for _ in range(rounds):
            power = F.avg_pool1d((dry.abs() ** 2)[:, None], 3, 1, 1, count_include_pad=False)[:, 0].clamp_min(least)
            weighed = (before / power[..., None]).conj()
            a = torch.einsum("fti,ftj->fij", weighed, before)
            a = a + 1e-6 * torch.eye(taps, device=a.device) * a.diagonal(dim1=1, dim2=2).real.mean(1)[:, None, None]
            dry = heard - torch.einsum("fti,fi->ft", before, torch.linalg.solve(a, torch.einsum("fti,ft->fi", weighed, heard)))
        whole[first:first + together] = dry.to(whole.dtype)
    return sound_of(whole, size, step, len(x))


def without_hiss(x, floor, strength):
    z = spectrum(x, SIZE, STEP)
    power = z.abs() ** 2
    calm = spread(power, 1, 9)
    # The quietest tenth of each bin's moments is what is always there.
    steady = calm.kthvalue(max(1, round(0.1 * calm.shape[1])), dim=1, keepdim=True).values * strength
    share = (1 - steady / (power + 1e-9)).clamp(floor ** 2, 1).sqrt()
    return sound_of(z * spread(share, 3, 5), SIZE, STEP, len(x))


# ── Knowing the whole film ──────────────────────────────────────────────────


def bins():
    return torch.fft.rfftfreq(SIZE, 1 / RATE)


def interpolated(at, known, values):
    return torch.from_numpy(np.interp(np.asarray(at), np.asarray(known), np.asarray(values)).astype(np.float32))


def usual(hz):
    return interpolated(np.log(np.maximum(np.asarray(hz, dtype=np.float64), 20)), [math.log(f) for f, _ in USUAL], [db for _, db in USUAL])


def as_heard():
    """How strongly an ear takes each bin (the K weighting of BS.1770), as power."""
    f = np.maximum(bins().numpy().astype(np.float64), 1)
    s = 1j * f
    shelf = 10 ** (4 / 20)
    high = (shelf * s ** 2 + math.sqrt(shelf) * 1681.97 / 0.7071 * s + 1681.97 ** 2) / (s ** 2 + 1681.97 / 0.7071 * s + 1681.97 ** 2)
    low = s ** 2 / (s ** 2 + 38.14 / 0.5003 * s + 38.14 ** 2)
    return torch.from_numpy((np.abs(high * low) ** 2).astype(np.float32))


def tone_of(level, bands):
    """The tone for the whole film.
    `level`: power of each moment; `bands`: [moments, 24] the same in thirds of an octave."""
    loud = torch.from_numpy(np.sqrt(np.maximum(level, 0)))
    reach = torch.arange(-40, 41, dtype=torch.float32)
    weights = torch.exp(-0.5 * (reach / 16) ** 2)
    loud = F.conv1d(F.pad(loud[None, None], (40, 40), mode="replicate"), (weights / weights.sum())[None, None])[0, 0]
    # What is loud here, within a minute and a half on either side: that tells the tone.
    hop, around = round(10 * FRAMES), round(90 * FRAMES)
    moments = list(range(0, len(loud), hop)) + [len(loud) - 1]
    marks = [float(torch.quantile(loud[max(0, m - around):m + around][::4], 0.8)) for m in moments]
    top = max(marks)
    marks = [max(mark, 0.03 * top, 1e-9) for mark in marks]  # a silent stretch stays one
    here = interpolated(np.arange(len(loud)), moments, marks)
    share = ((loud / here + 1e-3) ** 0.4).clamp(10 ** (-9 / 20), 10 ** (4 / 20))
    mean = (torch.from_numpy(bands) * share[:, None] ** 2).mean(0).double()
    known = 10 * torch.log10(mean + 1e-14)
    centers = np.array(BANDS)
    off = usual(centers).double() - known
    off = (off - off[(centers > 200) & (centers < 4000)].mean()).clamp(-8, 9)
    off = F.conv1d(F.pad(off[None, None], (1, 1), mode="replicate"), torch.tensor([[[0.25, 0.5, 0.25]]], dtype=torch.float64))[0, 0]
    off[centers > HEARD_UP_TO] = off[centers <= HEARD_UP_TO][-1]
    return 10 ** (interpolated(np.log(np.maximum(bins().numpy(), 20)), np.log(centers), off.numpy()) / 20)


def smooth(x, seconds):
    """The mean around every moment, those near it counting more."""
    reach = max(1, round(4 * seconds * FRAMES))
    size = 1 << math.ceil(math.log2(len(x) + 4 * reach + 1))
    at = torch.arange(-reach, reach + 1, device=x.device, dtype=torch.float64)
    weights = torch.exp(-0.5 * (at / (seconds * FRAMES)) ** 2)
    padded = torch.cat([x[:1].expand(reach), x, x[-1:].expand(reach)]).double()
    out = torch.fft.irfft(torch.fft.rfft(padded, size) * torch.fft.rfft(weights / weights.sum(), size), size)
    return out[2 * reach:2 * reach + len(x)]


def db(power):
    return -0.691 + 10 * torch.log10(power.clamp_min(1e-12))


def loudness(power):
    """Of a whole film, as BS.1770 has it: `power` of every moment as an ear takes it."""
    blocks = F.avg_pool1d(power[None], min(37, len(power)), 9)[0]
    blocks = blocks[db(blocks) > -70]
    if not len(blocks):
        return None
    return float(db(blocks[blocks > blocks.mean() * 0.1].mean()))


def through(x, points):
    """On the line through the points, [(what comes in, what goes out)]."""
    known, out = (torch.tensor(values, device=x.device, dtype=x.dtype) for values in zip(*points))
    place = torch.bucketize(x.clamp(known[0], known[-1]), known, right=True).clamp(1, len(known) - 1)
    share = (x.clamp(known[0], known[-1]) - known[place - 1]) / (known[place] - known[place - 1])
    return torch.lerp(out[place - 1], out[place], share)


def even(voices, rest):
    """The gain for the voices and for the rest at every moment, in dB. Both come as the
    power an ear takes, of every moment, against full scale."""
    voices, rest = voices.double(), rest.double()
    usual_level = loudness(voices)
    if usual_level is None or usual_level < -60:  # nobody speaks
        usual_level = (loudness(rest) or -30.0) - 3
    now, beside = db(smooth(voices, 0.12).clamp_min(0)), db(smooth(rest, 0.12).clamp_min(0))
    # Not what is left of the music among the voices.
    speaks = ((now > usual_level - 20) & (now > beside - 14)).double()
    # The level of the phrase; where nobody speaks, on the way from the last to the next.
    level = count = 0
    for seconds, share in ((1.3, 1), (8, 0.03), (40, 0.001)):
        level = level + share * smooth(voices * speaks, seconds).clamp_min(0)
        count = count + share * smooth(speaks, seconds).clamp_min(0)
    level = db(level / count.clamp_min(1e-9))
    level = torch.where(count > 1e-6, level, torch.full_like(level, usual_level))
    up = (EVEN * (usual_level - level)).clamp(DOWN, UP)
    around = db(smooth(rest, 0.8).clamp_min(0)) - usual_level
    wanted = through(around, REST)
    talk = smooth(speaks, 0.3).clamp(0, 1)
    over = (wanted - (level + up - usual_level - UNDER)).clamp_min(0) * 0.6
    aside = over.clamp_max(ASIDE) * talk
    return smooth(up, 0.25).float(), smooth(wanted - around - aside, 0.2).float()


def with_highs(z):
    """Above the microphone's end: what lies just below it, continued ever softer."""
    hz = bins().to(z.device)
    first, last = int(3300 / RATE * SIZE), int(6500 / RATE * SIZE)
    width = last - first
    out = z.clone()
    out[last:] *= (1 - (hz[last:] - 6500) / 1200).clamp(0, 1)[:, None] * 0.5
    curve = usual(hz.cpu()).to(z.device)
    moment = torch.arange(z.shape[1], device=z.device)
    for step in range(1, 5):
        start = first + step * width
        count = min(len(hz) - start, width)
        if count <= 0:
            break
        turn = torch.polar(torch.ones_like(moment, dtype=torch.float32), 2 * math.pi * ((moment * step * 0.37) % 1))
        softer = 10 ** ((curve[start:start + count] - curve[first:first + count] - 3) / 20)
        out[start:start + count] += z[first:first + count] * turn * softer[:, None]
    return out


class Width:
    """The same sound with other timing in each ear, but not in the bass."""

    def __init__(self):
        length, self.size = int(0.028 * RATE), 4096
        noise = np.random.default_rng(3).standard_normal(length) * np.exp(-np.arange(length) / (0.008 * RATE))
        h = np.fft.rfft(noise, self.size)
        h = np.where(np.fft.rfftfreq(self.size, 1 / RATE) < 180, 1, h / np.abs(h))
        self.filter = torch.from_numpy(np.fft.irfft(h).astype(np.float32)).cuda()

    def __call__(self, x):
        size = 1 << math.ceil(math.log2(len(x) + self.size))
        return torch.fft.irfft(torch.fft.rfft(x, size) * torch.fft.rfft(self.filter, size), size)[:len(x)]


# ── The whole job ───────────────────────────────────────────────────────────


class Raw:
    """Numbers in a file, any part of it."""

    def __init__(self, path, columns=1):
        self.columns = columns
        self.file = open(path, "r+b" if os.path.exists(path) else "w+b", buffering=0)

    def read(self, first, count):
        self.file.seek(first * 4 * self.columns)
        return np.frombuffer(bytearray(self.file.read(count * 4 * self.columns)), np.float32)

    def write(self, first, values):
        self.file.seek(first * 4 * self.columns)
        self.file.write(np.ascontiguousarray(values, np.float32).tobytes())

    def __len__(self):
        return os.fstat(self.file.fileno()).st_size // (4 * self.columns)

    def close(self):
        self.file.close()


class Sound:
    def __init__(self, job, say):
        self.job, self.say = job, say
        self.folder = job["work"]
        self.state_path = os.path.join(self.folder, "sound.json")
        self.ramp = torch.linspace(0, 1, LAP, device="cuda")

    def path(self, name):
        return os.path.join(self.folder, name)

    def state(self):
        try:
            with open(self.state_path, encoding="utf8") as file:
                return json.load(file)
        except (OSError, ValueError):
            return {}

    def remember(self, **state):
        with open(self.state_path + ".part", "w", encoding="utf8") as file:
            json.dump(state, file)
        os.replace(self.state_path + ".part", self.state_path)

    def ffmpeg(self, *args, **pipes):
        return subprocess.Popen([self.job["ffmpeg"], "-nostdin" if "stdin" not in pipes else "-hide_banner", "-y", "-loglevel", "error", *args], creationflags=NO_WINDOW, **pipes)

    def run(self):
        state = self.state()
        if state.get("whole"):
            return
        if not state:
            # From the film's first moment on, gaps filled: it must stay in step with the picture.
            reading = self.ffmpeg("-i", self.job["input"], "-map", "0:a:0", "-vn", "-sn", "-dn", "-af", "aresample=48000:async=1:first_pts=0", "-ac", "1", "-f", "f32le", self.path("heard.raw"))
            if reading.wait() != 0:
                raise RuntimeError("sound")
            self.remember(done=0)
            state = {"done": 0}
        heard = Raw(self.path("heard.raw"))
        length = len(heard)
        if length < 2 * RATE:
            raise RuntimeError("sound")
        starts = list(range(0, max(1, length - LAP), BLOCK - LAP))
        self.steps = 2 * len(starts)
        self.apart(heard, length, starts, state["done"])
        heard.close()
        self.together(length, starts)
        self.remember(**{"whole": True, "with": MADE})
        for name in ("heard.raw", "voices.raw", "rest.raw", "level.raw", "bands.raw"):
            try:
                os.remove(self.path(name))
            except OSError:
                pass
        self.say(sound=100)

    def fade(self, x, first, last):
        """Its ends, softly out and in where the blocks around it share them."""
        if not first:
            x[..., :LAP] *= self.ramp[:x.shape[-1]]
        if not last:
            x[..., -LAP:] *= self.ramp.flip(0)
        return x

    @torch.inference_mode()
    def apart(self, heard, length, starts, done):
        if done >= len(starts):
            return
        files = {name: Raw(self.path(f"{name}.raw")) for name in ("voices", "rest", "level")}
        files["bands"] = Raw(self.path("bands.raw"), len(BANDS))
        from voice.model import Voices

        voices = Voices(self.job["weights"]["voice"])
        weight = as_heard().cuda()
        hz = bins()
        sums = torch.stack([((hz >= f / 2 ** (1 / 6)) & (hz < f * 2 ** (1 / 6))).float() for f in BANDS]).cuda()
        for index in range(done, len(starts)):
            start = starts[index]
            x = torch.from_numpy(heard.read(start, min(BLOCK, length - start))).cuda()
            if float(x.abs().max()) < SILENT:
                speech = rest = torch.zeros_like(x)
            else:
                dry = without_echo(x)
                speech = voices.of(dry)
                rest = without_hiss(dry - speech, QUIET[0], 3.2) * 10 ** (-2.5 / 20)
                speech = without_hiss(speech, QUIET[1], 1.5)
            power = spectrum(speech + rest, SIZE, STEP).abs() ** 2
            # A block begins on a whole step: its moments have their places among all of them.
            moments = power.shape[1] - 1
            files["level"].write(start // STEP, power.sum(0)[:moments].cpu().numpy())
            files["bands"].write(start // STEP, (sums @ power).T[:moments].cpu().numpy())
            for name, part in (("voices", speech), ("rest", rest)):
                part = self.fade(part.clone(), index == 0, index + 1 == len(starts))
                if index > 0:
                    shared = min(LAP, len(part))
                    part[:shared] += torch.from_numpy(files[name].read(start, shared)).cuda()
                files[name].write(start, part.cpu().numpy())
            if index % 4 == 3 or index + 1 == len(starts):
                self.remember(done=index + 1)
            self.say(sound=round(100 * (index + 1) / self.steps, 1))
        for file in files.values():
            file.close()
        del voices, weight
        torch.cuda.empty_cache()

    @torch.inference_mode()
    def together(self, length, starts):
        voices, rest = Raw(self.path("voices.raw")), Raw(self.path("rest.raw"))
        level = Raw(self.path("level.raw"))
        bands = Raw(self.path("bands.raw"), len(BANDS))
        count = min(len(level), len(bands))
        tone, width = tone_of(level.read(0, count), bands.read(0, count).reshape(count, -1)).cuda(), Width()
        gains, louder = self.evened(tone, starts, voices, rest, length)
        target = self.path("sound.mka")
        writing = self.ffmpeg("-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-", "-af", f"volume={louder:.2f}dB,alimiter=limit=0.85:attack=5:level=false,atrim=start_sample={LEAD},asetpts=PTS-STARTPTS",
                              "-c:a", "aac", "-b:a", "256k", "-f", "matroska", target + ".part", stdin=subprocess.PIPE)
        before = None
        try:
            for index, start in enumerate(starts):
                size = min(BLOCK, length - start)
                now = self.fade(self.mixed(voices, rest, start, size, gains, tone, width), index == 0, index + 1 == len(starts))
                if before is not None:
                    shared = min(LAP, size)
                    now[:, :shared] += before[:, :shared]
                last = index + 1 == len(starts)
                before = None if last else now[:, -LAP:].clone()
                writing.stdin.write((now if last else now[:, :-LAP]).T.contiguous().cpu().numpy().tobytes())
                self.say(sound=round(50 + 50 * (index + 1) / len(starts), 1))
        finally:
            writing.stdin.close()
        for file in (voices, rest, level, bands):
            file.close()
        if writing.wait() != 0:
            raise RuntimeError("sound")
        os.replace(target + ".part", target)

    def shaped(self, x, tone):
        return with_highs(spectrum(x, SIZE, STEP) * tone[:, None])

    def mixed(self, voices, rest, start, size, gains, tone, width):
        parts = []
        for part, gain in zip((voices, rest), gains):
            z = self.shaped(torch.from_numpy(part.read(start, size)).cuda(), tone)
            now = gain[start // STEP:start // STEP + z.shape[1]]
            now = F.pad(now[None], (0, z.shape[1] - len(now)), mode="replicate")[0] if len(now) < z.shape[1] else now
            parts.append(sound_of(z * 10 ** (now / 20), SIZE, STEP, size))
        speech, other = parts
        aside = SIDE * width(other)
        middle = speech + MIDDLE * other
        return torch.stack([middle + aside, middle - aside])

    def evened(self, tone, starts, voices, rest, length):
        """The gains for voices and rest at every moment, and how many dB it then takes to
        the loudness wanted."""
        weight = as_heard().cuda()
        powers = [torch.zeros(length // STEP + 1, device="cuda") for _ in range(2)]
        for start in starts:
            size = min(BLOCK, length - start)
            for part, power in zip((voices, rest), powers):
                z = self.shaped(torch.from_numpy(part.read(start, size)).cuda(), tone)
                now = ((z.abs() ** 2) * weight[:, None]).sum(0)
                first = start // STEP
                now = now[:len(power) - first]
                # Where two blocks share, the later one has it, but for its first moments.
                skip = 0 if start == 0 else LAP // STEP // 2
                power[first + skip:first + len(now)] = now[skip:]
        # Power of a Hann-windowed spectrum, back to the mean square of the sound; both ears.
        speech, other = (power * 2 * 2 / (SIZE * SIZE * 0.375) for power in powers)
        other = other * (MIDDLE ** 2 + SIDE ** 2)
        gains = even(speech, other)
        whole = loudness(speech * 10 ** (gains[0] / 10) + other * 10 ** (gains[1] / 10))
        return gains, 0.0 if whole is None else max(-20.0, min(40.0, LOUDNESS - whole))
