"""Best and Ultra, a shot at a time.

Ultra has the AI (detail.py) draw every frame. Best has it draw every frame only where
things move fast, every second one where they move, and every fourth one in calm scenes;
the frames between get the detail carried to them (carry.py). In the trials that looked
nearly the same in a third of the time, while fewer frames in a fast scene made the AI
smear faces and lose colors.

A shot is done in runs, each at one pace, that fade into each other.
"""

import torch

from carry import Carrier, Motion, strengths
from detail import Detail
from picture import own_color

BLOCK = 8  # frames; how much moves is looked at once in each
FAST, MOVING = 0.24, 0.115  # of the picture lost when carried over half of four frames
LAP = {1: 4, 2: 4, 4: 8}  # frames two runs share
SETTLED = 4  # blocks a run lasts at least, if the shot does


class Redraw:
    def __init__(self, weights, height, width, every, rows, tile, threads):
        """`every`: draw all frames. `rows`: pictures drawn in a row at most, `tile`: the
        largest side of a tile; both for less memory (guard.py)."""
        self.detail = Detail(weights, tile)
        self.every, self.rows = every, rows
        self.motion = None if every else Motion(threads)
        self.carrier = None if every else Carrier(height, width)

    def close(self):
        if self.motion:
            self.motion.close()

    # ── A shot in runs ───────────────────────────────────────────────────────

    def shot(self, frames):
        """`frames`: uint8 [3, H, W] on the card. The same ones redrawn: [1, 3, H, W], from 0 to 1."""
        source, waiting, lost, faded, ended = iter(frames), [], [], [], False
        most = self.rows if self.every else 1 + 4 * (self.rows - 1)
        while True:
            while not ended and len(waiting) < most + BLOCK:
                frame = next(source, None)
                if frame is None:
                    ended = True
                else:
                    waiting.append((frame.cpu(), None if self.every else Motion.small(frame)))
            if not waiting:
                return
            pace, count = self._next_run(waiting, lost, ended)
            lap = 0 if ended and count == len(waiting) else LAP[pace]
            kept = []
            for index, x in enumerate(self._run(waiting[:count], pace)):
                if index < len(faded):
                    x = torch.lerp(faded[index].cuda().float() / 255, x, (index + 1) / (len(faded) + 1))
                if index < count - lap:
                    yield x
                else:
                    kept.append(x.mul(255).round_().to(torch.uint8).cpu())
            faded = kept
            if lap == 0:
                return
            del waiting[:count - lap]
            # Looked at anew from where the next run begins.
            lost.clear()

    def _next_run(self, waiting, lost, ended):
        """How many frames the next run has, and which of them are drawn: every one, every second, every fourth."""
        there = len(waiting)
        if self.every:
            pace, count = 1, min(there, self.rows)
        elif there < 6:
            pace, count = 1, there
        else:
            lost[:] = self._lost(waiting)
            blocks = len(lost)
            pace = self._pace(lost[:SETTLED])
            count = min(there, 1 + pace * (self.rows - 1))
            for index in range(SETTLED, blocks - 1):
                if self._pace(lost[index:index + 2]) != pace:
                    count = min(count, index * BLOCK + LAP[pace])
                    break
        # The last two runs of a shot share what is left, rather than one of them being tiny.
        rest = there - count
        if ended and 0 < rest < count // 2 and there <= 2 * count - LAP[pace]:
            count = (there + LAP[pace] + 1) // 2
        return pace, count

    @staticmethod
    def _pace(lost):
        share = sum(lost) / len(lost)
        return 1 if share >= FAST else 2 if share >= MOVING else 4

    @torch.no_grad()
    def _lost(self, waiting):
        """For every block of frames, how much of the picture can't be followed."""
        middles = list(range(BLOCK // 2, len(waiting) - 2, BLOCK)) or [len(waiting) // 2]
        found = [[self.motion.between(waiting[t][1], waiting[t + step][1]) for step in (-2, 2)] for t in middles]
        whole = [lambda t=t: waiting[t][0].cuda().unsqueeze(0).float() for t in range(len(waiting))]
        return [self.carrier.lost(whole[t](), [(whole[t + step](), 0.25, motion.result()) for step, motion in zip((-2, 2), pair)]) for t, pair in zip(middles, found)]

    # ── One run ──────────────────────────────────────────────────────────────

    @torch.no_grad()
    def _run(self, frames, pace):
        last = len(frames) - 1
        drawn_at = sorted({*range(0, len(frames), pace), last})
        # The motion is looked for on the processor while the card draws.
        motions = {}
        for before, after in zip(drawn_at, drawn_at[1:]):
            for t in range(before + 1, after):
                motions[t] = [self.motion.between(frames[t][1], frames[k][1]) for k in (before, after)]
        drawn = self.detail.draw([frames[k][0].cuda() for k in drawn_at])
        carried, known = bool(motions), {}

        def at(index):
            if index not in known:
                for old in [key for key in known if key < index - 1]:
                    del known[old]
                copy = frames[drawn_at[index]][0].cuda().unsqueeze(0).float()
                picture = own_color(drawn[index].unsqueeze(0).float(), copy).clamp(0, 255)
                known[index] = picture, copy, strengths(picture) if carried else None
            return known[index]

        index = 0
        for t in range(len(frames)):
            if index + 1 < len(drawn_at) and t >= drawn_at[index + 1]:
                index += 1
            if t == drawn_at[index]:
                yield at(index)[0] / 255
                continue
            gap = drawn_at[index + 1] - drawn_at[index]
            sides = []
            for k, motion in zip((index, index + 1), motions.pop(t)):
                picture, copy, strong = at(k)
                sides.append((picture, copy, strong, (1 - abs(t - drawn_at[k]) / gap) ** 2, motion.result()))
            yield (self.carrier.frame(frames[t][0].cuda().unsqueeze(0).float(), sides) / 255).clamp_(0, 1)
