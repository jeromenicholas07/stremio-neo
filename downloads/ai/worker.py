"""Remasters one film. Started by guard.py, never on its own: that keeps the PC safe.

    python worker.py <job.json>

The film goes in, finished pieces of half a minute come out in the job's folder, each
complete before it gets its name, so stopping at any moment costs no more than one piece
and a later start goes on from there. remaster.js joins them.

What it says is one JSON object a line: {"at": frames done, "of": all, "fps": ...}.
"""

import _thread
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
}
DETAILED = ("best", "ultra")  # done by another AI at the picture's own size (redraw.py)
UPSCALED = "uhd"  # a clean film, only made larger (upscale.py)
PIECE = 480  # frames in a piece, then at the next cut: this much is lost at most when stopped
PIECE_MOST = 900
SCALE = 4  # the AI's picture, in each direction
SOME_LINES = 0.02  # less is none (picture.fine_lines)
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def say(**line):
    print(json.dumps(line), flush=True)


class Stopped(Exception):
    pass


class Film:
    """Reads the film: frames of yuv420p10le, cropped, at the size the copy is looked at in,
    or the clean film is made larger from."""

    def __init__(self, job, first):
        size = job.get("from", job)
        self.height, self.width = size["height"], size["width"]
        self.bytes = self.height * self.width * 3
        crop = job.get("crop")
        soft = [round(v * job["need"], 2) for v in (1.2, 1, 5, 5)]
        filters = ["bwdif=mode=send_frame:deint=interlaced"] if job.get("interlaced") else []
        filters.append(f"fps={job['fps']}")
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

    def broke_off(self):
        """Once there are no more frames: whether that was not the film's end but its
        reader's, for want of memory, say."""
        try:
            return self.process.wait(10) != 0
        except subprocess.TimeoutExpired:
            return True

    def close(self):
        self.stopped = True
        self.process.kill()
        while not self.frames.empty():
            self.frames.get_nowait()


class Piece:
    """Writes one piece of the finished film."""

    def __init__(self, job, index, first, height, width):
        self.path = os.path.join(job["work"], f"{index:05d}.mkv")
        self.count = 0
        # Watched while it is made, a film consists of parts (growing.js): each
        # begins with a frame that can be shown without those before it.
        alone = ["-force_key_frames", f"expr:not(mod(n+{first},{job['part']}))", "-forced-idr", "1"] if job.get("part") else []
        # Grain is what fills a file: no more of it than a disc has.
        limit = ["-maxrate", "48M", "-bufsize", "96M"] if job["level"] == UPSCALED else []
        self.process = subprocess.Popen(
            [job["ffmpeg"], "-nostdin", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "p010le", "-s", f"{width}x{height}", "-r", str(job["fps"]), "-i", "-",
             "-an", "-c:v", "hevc_nvenc", "-preset", "p5", "-profile:v", "main10", "-rc", "vbr", "-cq", str(job.get("quality", 23)), "-b:v", "0", *limit, "-spatial-aq", "1", "-bf", "0", *alone,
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
        self.kept = self.first  # frames in finished pieces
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
                        self.kept = sum(self.pieces)
                        piece = None
                if entry is None:
                    return
                if piece is None:
                    piece = Piece(self.job, len(self.pieces), sum(self.pieces), *self.size)
                piece.write(memoryview(entry[0].numpy()).cast("B"))  # a copy would hold everything else up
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
    for attempt in range(20):
        try:
            return os.replace(path + ".part", path)
        except PermissionError:  # being read at this very moment
            time.sleep(0.05)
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

        self.torch, self.F = torch, F
        self.job = job
        card_limit()
        self.width, self.height = job["width"], job["height"]
        self.colors = picture.Colors(job.get("matrix", "bt709"), "cuda")
        self.correction = picture.Correction(job.get("study"), self.height, self.width, "cuda")
        self.clean = 0.8 * self.correction.need
        self.cuts = Cuts()
        self.waiting = None  # the first frame of the next shot, already read
        self.ended = False
        self.ahead = []  # frames read to see whether one before them is a cut
        self.film = None
        self.level = (Detailed if job["level"] in DETAILED else Relayed)(self)
        self.size = self.level.size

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

    def run(self, most=None):
        """Until the film ends, or `most` frames are done (for trying a level out)."""
        torch = self.torch
        finished = Finished(self.job, *self.size)
        total = self.job["frames"]
        say(at=finished.first, of=total, **({"eight": self.level.eight} if hasattr(self.level, "eight") else {}))
        self.film = Film(self.job, finished.first)
        began, said, done = None, time.time(), 0
        try:
            for shot in self.shots():
                first = True
                for made in self.level.shot(shot):
                    finished.add(self.colors.to_p010(made).cpu(), first)
                    first = False
                    done += 1
                    now = time.time()
                    if done == 80:
                        began = now  # the first ones wait for everything to warm up
                    if now - said > 1.5:
                        said = now
                        say(at=finished.at, kept=finished.kept, of=total, fps=round((done - 80) / (now - began), 2) if began and done > 120 else None)
                    if most and done >= most:
                        raise Stopped
            # A damaged end breaks off, too, but at the same place again: that is all there is.
            if self.film.broke_off() and (done > 2 * PIECE or finished.first + done < 0.9 * total):
                raise RuntimeError("the film could not be read any further")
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


class Upscaled(Remaster):
    """A clean film made larger. Every frame by itself, and nothing else is done to it: what
    a filmed screen needs would only take from it."""

    def __init__(self, job):
        import torch

        import picture
        from upscale import Upscaler

        self.torch, self.job = torch, job
        card_limit()
        self.colors = picture.Colors(job.get("matrix", "bt709"), "cuda", beside=True)
        self.size = (job["height"], job["width"])
        self.larger = Upscaler(job["upscaler"], *self.size, times=job["width"] / job["from"]["width"])
        self.level = self
        self.film = None

    def shots(self):
        """Cuts don't matter here: a piece of the film after the other."""
        self.waiting = self.film.next()
        while self.waiting is not None:
            yield self.frames_of_piece()

    def frames_of_piece(self):
        for _ in range(PIECE):
            if self.waiting is None:
                return
            yield self.waiting
            self.waiting = self.film.next()

    def shot(self, frames):
        for data in frames:
            planes = self.torch.frombuffer(data, dtype=self.torch.int16).to("cuda")
            yield self.larger(self.colors.to_rgb(planes, self.film.height, self.film.width))


class Relayed:
    """Quick, Standard and High: RelayVSR (model.py), from a smaller picture."""

    def __init__(self, remaster):
        import torch
        import torch.nn.functional as F

        import picture
        from model import Model

        self.torch, self.F, self.picture = torch, F, picture
        job = remaster.job
        self.width, self.height = remaster.width, remaster.height
        start, keep = (round(width * self.width / 1920 / 8) * 8 for width in LEVELS[job["level"]])
        self.small = (round(start * self.height / self.width / 2) * 2, start)
        self.size = (round(keep * self.height / self.width / 2) * 2, keep)
        self.made = (self.small[0] * SCALE, self.small[1] * SCALE)
        self.model = Model(job["weights"]["wan"], job["weights"]["flash"], away=job.get("away", 0), away_path=os.path.join(job["work"], "away.bin"))
        self.stream = self.model.stream()
        self.between = None  # else every frame is drawn
        if picture.kernels_here():
            import between

            self.between = between

    def shot(self, frames):
        kept, last = [], None

        def pairs():
            for frame, way in self.between.choose(frames) if self.between else ((frame, None) for frame in frames):
                small, whole, lines = self.shrink(frame)
                kept.append((frame, lines, way))
                yield small, whole

        for made in self.stream.enhance(pairs()):
            frame, lines, way = kept.pop(0)
            now = self.complete(made, frame, lines)
            if way is not None:  # the one before it wasn't drawn
                yield self.between.carry(last, now, way)
            yield now
            last = now

    def shrink(self, whole):
        lines, whole = self.picture.fine_lines(whole.unsqueeze(0).float(), self.small)
        small = self.F.interpolate(whole, size=self.small, mode="area")
        small, whole = (x.round_().clamp_(0, 255).to(self.torch.uint8)[0] for x in (small, whole))
        return small, whole, (lines, lines.amax())

    def complete(self, made, copy, lines):
        copy = self.picture.resize(copy.unsqueeze(0).float() / 255, *self.size)
        x = self.picture.resize(made[:, :, :self.made[0]], *self.size)
        x = self.picture.own_detail(self.picture.own_color(x, copy), copy)
        where, most = lines
        return self.picture.with_lines(x, copy, where, self.size[1] / self.small[1]) if float(most) > SOME_LINES else x


class Detailed:
    """Best and Ultra: detail made up where the copy has none (redraw.py)."""

    def __init__(self, remaster):
        import torch

        import picture
        from redraw import Redraw

        torch.backends.cuda.matmul.allow_tf32 = True
        self.torch, self.picture = torch, picture
        job = remaster.job
        self.size = (remaster.height, remaster.width)
        self.small = (remaster.height // SCALE, remaster.width // SCALE)
        self.redraw = Redraw(job["weights"]["detail"], *self.size, every=job["level"] == "ultra", rows=job.get("rows", 33), tile=job.get("tile", 560),
                             threads=max(2, own_cores()))
        self.eight = bool(self.redraw.detail.dit.swift)  # for the guard: it takes less memory

    def shot(self, frames):
        kept = []

        def without_lines():
            for frame in frames:
                where, whole = self.picture.fine_lines(frame.unsqueeze(0).float(), self.small)
                if float(where.amax()) > SOME_LINES:
                    kept.append((frame.cpu(), where))
                    frame = whole.round_().clamp_(0, 255).to(self.torch.uint8)[0]
                else:
                    kept.append(None)
                yield frame

        for x in self.redraw.shot(without_lines()):
            lines = kept.pop(0)
            if lines is not None:
                copy, where = lines
                x = self.picture.with_lines(x, copy.cuda().unsqueeze(0).float() / 255, where, SCALE)
            yield x


def own_cores():
    """The processor's cores this program may use (guard.py)."""
    import psutil

    return len(psutil.Process().cpu_affinity())


def card_limit():
    """So much of the card and no more: past that comes an error, not the PC's memory."""
    import torch

    total = torch.cuda.get_device_properties(0).total_memory
    torch.cuda.set_per_process_memory_fraction(min(1.0, float(os.environ["NEO_CARD_GB"]) * 2**30 / total))
    torch.set_num_threads(2)
    lowest_priority()


def lowest_priority():
    """The desktop, a game or a film being watched always go first on the card."""
    try:
        import ctypes

        ctypes.WinDLL("gdi32").D3DKMTSetProcessSchedulingPriorityClass(ctypes.c_void_p(-1), 0)
    except Exception:
        pass


def listen():
    """Stops the work, wherever it is, once guard.py gives the sign."""
    import ctypes

    kernel = ctypes.WinDLL("kernel32")
    kernel.OpenEventW.restype = ctypes.c_void_p
    sign = ctypes.c_void_p(kernel.OpenEventW(0x100000, False, os.environ.get("NEO_STOP", "")))

    def wait():
        if kernel.WaitForSingleObject(sign, 0xFFFFFFFF) == 0:
            _thread.interrupt_main()

    if sign:
        threading.Thread(target=wait, daemon=True).start()


def let_go():
    """The card ends what it is at; cut off in the middle, Windows notes a fault of it."""
    try:
        torch = sys.modules["torch"]
        if torch.cuda.is_initialized():
            torch.cuda.synchronize()
    except Exception:
        pass  # not even begun


def main():
    job = read_json(sys.argv[1], None)
    if not job:
        say(error="job")
        return 2
    sound = job.get("task") == "sound"
    if not sound and read_json(os.path.join(job["work"], "pieces.json"), {}).get("whole"):
        say(done=True)
        return 0
    try:
        import torch

        if not torch.cuda.is_available():
            say(error="no-card")
            return 3
        if sound:
            card_limit()
            from sound import Sound

            Sound(job, say).run()
        else:
            (Upscaled if job["level"] == UPSCALED else Remaster)(job).run(job.get("most"))
        say(done=True)
        return 0
    except Exception as error:
        name = type(error).__name__
        text = str(error)
        memory = name in ("OutOfMemoryError", "MemoryError") or "out of memory" in text.lower() or "bad allocation" in text.lower()
        say(error="memory" if memory else text if text in ("encoder", "sound") else "failed", detail=f"{name}: {text[:300]}")
        import traceback

        traceback.print_exc()
        return 4


if __name__ == "__main__":
    listen()
    try:
        code = main()
    except KeyboardInterrupt:
        let_go()
        code = 0
    sys.stdout.flush()
    os._exit(code)
