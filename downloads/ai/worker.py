"""Remasters one film. Started by guard.py, never on its own: that keeps the PC safe.

    python worker.py <job.json>

The film goes in, finished pieces of half a minute come out in the job's folder, each
complete before it gets its name, so stopping at any moment costs no more than one piece
and a later start goes on from there. remaster.js joins them.

What it says is one JSON object a line: {"at": frames done, "of": all, "fps": ...}.
"""

import json
import os
import queue
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

LEVELS = {  # width the AI starts from (it draws four times that), and the finished width,
    # for a picture worked on at 1920; study.js makes that less for tall ones
    "quick": (320, 1920),
    "standard": (480, 1920),
    "high": (640, 2560),
    "best": (800, 3200),
}
PIECE = 480  # frames in a piece, then at the next cut: this much is lost at most when stopped
PIECE_MOST = 900
SEAM = 0.14  # of the width: two parts share this much (guard.py counts with it)
SCALE = 4  # the AI's picture, in each direction
FADE = 6  # frames over which one such run turns into the next
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def say(**line):
    print(json.dumps(line), flush=True)


class Stopped(Exception):
    pass


class Film:
    """Reads the film: frames of yuv420p10le, cropped, at the size the copy is looked at in."""

    def __init__(self, job, first):
        self.height, self.width = job["height"], job["width"]
        self.bytes = self.height * self.width * 3
        crop = job.get("crop")
        soft = [round(v * job["need"], 2) for v in (1.2, 1, 5, 5)]
        filters = [f"fps={job['fps']}"]
        if crop:
            filters.append("crop={w}:{h}:{x}:{y}".format(**crop))
        filters += [f"scale={self.width}:{self.height}:flags=area" if (crop["w"] if crop else job["source"]["width"]) > self.width else f"scale={self.width}:{self.height}:flags=bicubic", "format=yuv420p10le"]
        if max(soft) > 0:
            filters.append("hqdn3d=" + ":".join(str(v) for v in soft))
        start = ["-ss", f"{first / job['rate']:.6f}"] if first else []
        self.process = subprocess.Popen(
            [job["ffmpeg"], "-nostdin", "-loglevel", "error", "-threads", "4", *start, "-i", job["input"], "-map", "0:v:0", "-vf", ",".join(filters),
             "-an", "-sn", "-dn", "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-"],
            stdout=subprocess.PIPE, stdin=subprocess.DEVNULL, bufsize=0, creationflags=NO_WINDOW)
        self.frames = queue.Queue(6)
        self.stopped = False
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        try:
            while not self.stopped:
                data = bytearray(self.bytes)
                view, got = memoryview(data), 0
                while got < self.bytes:
                    n = self.process.stdout.readinto(view[got:])
                    if not n:
                        break
                    got += n
                self.frames.put(data if got == self.bytes else None)
                if got != self.bytes:
                    return
        except Exception:  # closed while reading
            self.frames.put(None)

    def next(self):
        return self.frames.get()

    def close(self):
        self.stopped = True
        self.process.kill()
        while not self.frames.empty():
            self.frames.get_nowait()


class Piece:
    """Writes one piece of the finished film."""

    def __init__(self, job, index, height, width):
        self.path = os.path.join(job["work"], f"{index:05d}.mkv")
        self.count = 0
        self.process = subprocess.Popen(
            [job["ffmpeg"], "-nostdin", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "p010le", "-s", f"{width}x{height}", "-r", str(job["fps"]), "-i", "-",
             "-an", "-c:v", "hevc_nvenc", "-preset", "p5", "-profile:v", "main10", "-rc", "vbr", "-cq", str(job.get("quality", 23)), "-b:v", "0", "-spatial-aq", "1", "-bf", "0",
             "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-f", "matroska", self.path + ".part"],
            stdin=subprocess.PIPE, creationflags=NO_WINDOW)

    def write(self, data):
        self.process.stdin.write(data)
        self.count += 1

    def finish(self):
        self.process.stdin.close()
        if self.process.wait() != 0:
            raise RuntimeError("encoder")
        os.replace(self.path + ".part", self.path)


class Finished:
    """The end of the line: takes finished frames, encodes them, keeps the list of pieces."""

    def __init__(self, job, height, width):
        self.job, self.size = job, (height, width)
        self.list = os.path.join(job["work"], "pieces.json")
        self.pieces = [n for n in read_json(self.list, {}).get("frames", [])]
        for index in range(len(self.pieces)):
            if not os.path.exists(os.path.join(job["work"], f"{index:05d}.mkv")):
                del self.pieces[index:]
                break
        self.first = sum(self.pieces)
        self.at = self.first
        self.failed = None
        self.queue = queue.Queue(4)
        self.thread = threading.Thread(target=self._work, daemon=True)
        self.thread.start()

    def _work(self):
        piece = None
        try:
            while True:
                entry = self.queue.get()
                if entry is None or (piece and (piece.count >= PIECE and entry[1] or piece.count >= PIECE_MOST)):
                    if piece:
                        piece.finish()
                        self.pieces.append(piece.count)
                        write_json(self.list, {"frames": self.pieces})
                        piece = None
                if entry is None:
                    return
                if piece is None:
                    piece = Piece(self.job, len(self.pieces), *self.size)
                piece.write(entry[0].numpy().tobytes())
                self.at += 1
        except Exception as error:
            self.failed = error
            while self.queue.get() is not None:
                pass

    def add(self, frame, cut):
        if self.failed:
            raise self.failed
        self.queue.put((frame, cut))

    def close(self):
        self.queue.put(None)
        self.thread.join()
        if self.failed:
            raise self.failed


def read_json(path, otherwise):
    try:
        with open(path, encoding="utf8") as file:
            return json.load(file)
    except (OSError, ValueError):
        return otherwise


def write_json(path, value):
    with open(path + ".part", "w", encoding="utf8") as file:
        json.dump(value, file)
        file.flush()
        os.fsync(file.fileno())
    os.replace(path + ".part", path)


class Cuts:
    """Whether a frame begins another shot. Judged at 64 x 36: each patch of the frame may have
    come from anywhere near it in the frame before. A moving camera, however fast, is explained
    that way; a cut is not, and stands out from the frames before and after it."""

    AHEAD = 7  # frames after it that must be known, unless the film ends
    NEAR = 5
    PATCH = 6
    REACH = (10, 20)  # rows and columns a patch may have moved

    def __init__(self):
        self.small = []  # the last few frames and those ahead, 3,36,64 values from 0 to 1 each
        self.marks = []  # how much of each the one before doesn't explain
        self.next = 0  # the one to be judged
        self.since = 0  # frames since the last cut

    @property
    def ahead(self):
        """Frames known and not judged yet."""
        return len(self.small) - self.next

    def add(self, small):
        self.marks.append(self.unexplained(small, self.small[-1]) if self.small else None)
        self.small.append(small)

    def is_cut(self):
        """Judges the next frame."""
        index = self.next
        # The light of a shot can come just before a cut: the greater step is the cut.
        cut = self.marks[index] is None or self._breaks(index) and not any(
            self._breaks(later) and self.marks[later] >= self.marks[index] for later in (index + 1, index + 2))
        if cut and self.marks[index] is not None and self.since < 3:
            cut = False
        self.since = 1 if cut else self.since + 1
        self.next += 1
        old = self.next - self.NEAR
        if old > 0:
            del self.small[:old], self.marks[:old]
            self.next = self.NEAR
        return cut

    def _breaks(self, index):
        """Another picture from here on, and not only the light of an explosion: that comes and goes."""
        return self._stands_out(index) and not any(
            self.unexplained(new, old) < 0.5 * self.marks[index]
            for new in self.small[index:index + 3] for old in self.small[max(0, index - 3):index])

    def _stands_out(self, index):
        if index >= len(self.marks) or self.marks[index] is None:
            return False
        near = sorted(m for m in self.marks[max(0, index - self.NEAR):index] + self.marks[index + 1:index + 1 + self.NEAR] if m is not None)
        usual = (near[(len(near) - 1) // 2] + near[len(near) // 2]) / 2 if near else 0.0
        mark, above = self.marks[index], self.marks[index] / (usual + 0.05)
        return mark > 0.42 and above > 1.6 or mark > 0.15 and above > 1.9

    def unexplained(self, new, old):
        import torch
        import torch.nn.functional as F

        (down, across), patch = self.REACH, self.PATCH
        height, width = (size // patch * patch for size in new.shape[1:])
        around = F.pad(old.unsqueeze(0), (across, across, down, down), mode="replicate")[0]
        moved = around.unfold(1, height, 1).unfold(2, width, 1)[:, :2 * down + 1, :2 * across + 1]
        off = (moved - new[:, None, None, :height, :width]).abs().mean(0)
        off = off.unflatten(3, (-1, patch)).unflatten(2, (-1, patch)).mean((3, 5))
        far = [torch.arange(-reach, reach + 1, device=new.device).abs() for reach in (down, across)]
        off = off + 0.0008 * (far[0][:, None] + far[1])[..., None, None]
        contrast = sum((x - x.mean((1, 2), keepdim=True)).abs().mean() for x in (new, old))
        return float(off.amin((0, 1)).mean() / (contrast / 2 + 0.03))


class Remaster:
    def __init__(self, job):
        import torch
        import torch.nn.functional as F

        import picture
        from model import Model

        self.torch, self.F, self.picture = torch, F, picture
        self.job = job
        card = float(os.environ["NEO_CARD_GB"])
        total = torch.cuda.get_device_properties(0).total_memory
        torch.cuda.set_per_process_memory_fraction(min(1.0, card * 2**30 / total))  # an error, not the PC's memory
        torch.set_num_threads(2)
        lowest_priority()
        self.width, self.height = job["width"], job["height"]
        start, keep = (round(width * self.width / 1920 / 8) * 8 for width in LEVELS[job["level"]])
        self.small = (round(start * self.height / self.width / 2) * 2, start)
        self.size = (round(keep * self.height / self.width / 2) * 2, keep)
        self.made = (self.small[0] * SCALE, self.small[1] * SCALE)
        self.parts = job.get("parts", 1)
        self.frames_at_once = job.get("run") or 71  # one or two steps of the big model (model.py)
        self.model = Model(job["weights"]["wan"], job["weights"]["flash"], away=job.get("away", 0), away_path=os.path.join(job["work"], "away.bin"))
        self.shot = self.model.stream()
        self.colors = picture.Colors(job.get("matrix", "bt709"), "cuda")
        self.correction = picture.Correction(job.get("study"), self.height, self.width, "cuda")
        self.clean = 0.8 * self.correction.need
        self.cuts = Cuts()
        self.waiting = None  # the first frame of the next shot, already read
        self.ended = False
        self.ahead = []  # frames read to see whether one before them is a cut
        self.film = None

    # ── One frame in ─────────────────────────────────────────────────────────

    def read(self):
        """The next frame, corrected, as uint8 on the card, and whether a shot begins with it."""
        while len(self.ahead) <= self.cuts.AHEAD:
            frame = self.read_ahead()
            if frame is None:
                break
            self.ahead.append(frame)
        if not self.ahead:
            return None
        return self.ahead.pop(0), self.cuts.is_cut()

    def read_ahead(self):
        if self.ended:
            return None
        data = self.film.next()
        if data is None:
            self.ended = True
            return None
        planes = self.torch.frombuffer(data, dtype=self.torch.int16).to("cuda")
        x = self.colors.to_rgb(planes, self.height, self.width, self.clean)
        self.cuts.add(self.F.adaptive_avg_pool2d(x, (36, 64))[0])
        x = self.correction(x)
        return x.mul_(255).round_().to(self.torch.uint8)[0]

    def shots(self):
        """The film shot by shot: each a generator that must be read to its end."""
        self.waiting = self.read()
        while self.waiting is not None:
            yield self.frames_of_shot()

    def frames_of_shot(self):
        frame = self.waiting
        while frame is not None:
            yield frame[0]
            frame = self.waiting = self.read()
            if frame is not None and frame[1]:
                return

    def shrink(self, whole):
        x = self.F.interpolate(whole.unsqueeze(0).float(), size=self.small, mode="area")
        return x.round_().to(self.torch.uint8)[0]

    # ── The AI ───────────────────────────────────────────────────────────────

    def whole_pictures(self, frames, kept):
        def pairs():
            for frame in frames:
                kept.append(frame)
                yield self.shrink(frame), frame
        yield from self.shot.enhance(pairs())

    def in_parts(self, frames, kept):
        """The picture in overlapping halves or thirds, one after the other: the same
        result with much less memory on the card. All but the last must be kept until
        that one is done, so a shot is done in runs, which fade into each other."""
        torch, n = self.torch, self.parts
        w = self.small[1]
        part = -(-int(w * (1 + SEAM * (n - 1)) / n) // 8) * 8
        starts = [round(i * (w - part) / (n - 1) / 8) * 8 for i in range(n - 1)] + [w - part]
        source = iter(frames)
        run, before, ended = [], [], False
        while not ended:
            while len(run) < self.frames_at_once:
                frame = next(source, None)
                if frame is None:
                    ended = True
                    break
                kept.append(frame)
                run.append(frame.cpu())
            if ended and len(run) <= len(before):  # nothing the last run did not show
                yield from (frame.cuda().float().unsqueeze(0) / 255 for frame in before)
                return
            done = [self.enhance_part(run, x0, part) for x0 in starts[:-1]]
            done = [[self.packed(out) for out in outs] for outs in done]
            after = []
            for index, out in enumerate(self.enhance_part(run, starts[-1], part)):
                x = torch.empty((1, 3, out.shape[2], self.made[1]), device="cuda")
                for outs, x0 in zip(done, starts):
                    self.lay(x, outs[index].cuda().float().unsqueeze(0) / 255, x0, starts, part)
                    outs[index] = None
                self.lay(x, out, starts[-1], starts, part)
                if index < len(before):
                    x = torch.lerp(before[index].cuda().float().unsqueeze(0) / 255, x, (index + 1) / (len(before) + 1))
                if ended or index < len(run) - FADE:
                    yield x
                else:
                    after.append(self.packed(x))
            before, run = after, run[-FADE:]

    def enhance_part(self, run, x0, part):
        a, b = round(x0 * self.width / self.small[1]), round((x0 + part) * self.width / self.small[1])

        def pairs():
            for frame in run:
                frame = frame.cuda()
                yield self.shrink(frame)[:, :, x0:x0 + part].contiguous(), frame[:, :, a:b]

        return self.shot.enhance(pairs())

    def packed(self, x):
        return x[0].mul(255).round_().to(self.torch.uint8).cpu()

    def lay(self, whole, out, x0, starts, part):
        """One part into the picture, fading over the seam with the one before it."""
        a, i = x0 * SCALE, starts.index(x0)
        if i > 0:
            seam = (starts[i - 1] + part) * SCALE - a
            out = out.clone()
            out[..., :seam] = self.torch.lerp(whole[..., a:a + seam], out[..., :seam], self.torch.linspace(0, 1, seam, device="cuda"))
        whole[..., a:a + part * SCALE] = out

    # ── One frame out ────────────────────────────────────────────────────────

    def complete(self, made, copy):
        x = self.picture.resize(made[:, :, :self.made[0]], *self.size)
        x = self.picture.own_detail(x, self.picture.resize(copy.unsqueeze(0).float() / 255, *self.size))
        return self.colors.to_p010(x).cpu()

    def run(self, most=None):
        """Until the film ends, or `most` frames are done (for trying a level out)."""
        torch = self.torch
        finished = Finished(self.job, *self.size)
        total = self.job["frames"]
        say(at=finished.first, of=total)
        self.film = Film(self.job, finished.first)
        began, said, done = None, time.time(), 0
        try:
            for shot in self.shots():
                kept, first = [], True
                for made in (self.whole_pictures if self.parts == 1 else self.in_parts)(shot, kept):
                    finished.add(self.complete(made, kept.pop(0)), first)
                    first = False
                    done += 1
                    now = time.time()
                    if done == 80:
                        began = now  # the first ones wait for everything to warm up
                    if now - said > 1.5:
                        said = now
                        say(at=finished.at, of=total, fps=round((done - 80) / (now - began), 2) if began and done > 120 else None)
                    if most and done >= most:
                        raise Stopped
            whole = True
        except Stopped:
            whole = False
        finally:
            self.film.close()
        finished.close()
        if whole:  # to its end, however long the file said it was
            write_json(finished.list, {"frames": finished.pieces, "whole": True})
        torch.cuda.synchronize()
        say(at=finished.at, of=total, fps=round((done - 80) / (time.time() - began), 2) if began and done > 120 else None,
            card=round(torch.cuda.max_memory_allocated() / 2**30, 2))


def lowest_priority():
    """The desktop, a game or a film being watched always go first on the card."""
    try:
        import ctypes

        ctypes.WinDLL("gdi32").D3DKMTSetProcessSchedulingPriorityClass(ctypes.c_void_p(-1), 0)
    except Exception:
        pass


def main():
    job = read_json(sys.argv[1], None)
    if not job:
        say(error="job")
        return 2
    if read_json(os.path.join(job["work"], "pieces.json"), {}).get("whole"):
        say(done=True)
        return 0
    try:
        import torch

        if not torch.cuda.is_available():
            say(error="no-card")
            return 3
        Remaster(job).run(job.get("most"))
        say(done=True)
        return 0
    except Exception as error:
        name = type(error).__name__
        text = str(error)
        memory = name in ("OutOfMemoryError", "MemoryError") or "out of memory" in text.lower() or "bad allocation" in text.lower()
        say(error="memory" if memory else "encoder" if text == "encoder" else "failed", detail=f"{name}: {text[:300]}")
        import traceback

        traceback.print_exc()
        return 4


if __name__ == "__main__":
    code = main()
    sys.stdout.flush()
    os._exit(code)
