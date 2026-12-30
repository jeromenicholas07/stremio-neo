"""Every second frame need not be drawn by the AI where the motion can be followed: the
drawn ones before and after it are moved to where the copy shows everything to be in it.
Whether that works is known beforehand, from the copy alone; a frame it wouldn't work for
is drawn like the others. About a third of a film's frames, in a battle as well.

Only for Quick and Standard, and only where picture.fast has kernels."""

import math
from functools import cached_property

import torch
import torch.nn.functional as F
import triton
import triton.language as tl

from kernels.colors import BLOCK, _between
from picture import blur, luma

SMALL = 4  # motion is looked for at a quarter of the size
ROUNDS = (6, 4, 3, 3)  # at a 32nd, a sixteenth, an eighth, a quarter
FLAT = 0.6  # so little of a slope (of 255, squared) says nothing about motion
APART = 5.0  # of 255: more of a difference than this, and it isn't the same spot
WRONG = 4.0  # of 255: so far off a spot may be
MOST_LOST = 0.03  # of a frame may be wrong
MOST_AT_ONCE = 0.8  # of a place 64 pixels wide
MOST_MOVED = 80  # pixels, at full size
USELESS = 4  # so often in a row it didn't work: from then on it is only tried every so many frames


def choose(frames):
    """Which of a shot's frames are drawn: (frame, None) for one that is, and (frame, way)
    where the one before it is left out, and `way` leads there from its neighbors."""
    before = held = None
    useless = 0
    for now in map(Seen, frames):
        if before is None:
            yield now.frame, None
            before = now
        elif useless >= USELESS and useless % USELESS:
            if held is not None:
                yield held.frame, None
            yield now.frame, None
            before, held, useless = now, None, useless + 1
        elif held is None:
            held = now
        else:
            way = Way(held, before, now)
            if way.works():
                yield now.frame, way
                before, held, useless = now, None, 0
            else:
                yield held.frame, None
                before, held, useless = held, now, useless + 1
    if held is not None:
        yield held.frame, None


class Seen:
    """What a frame of the copy (uint8, 3,h,w) shows, small. Worked out when it is asked for."""

    def __init__(self, frame):
        self.frame = frame

    @cached_property
    def colors(self):
        return F.interpolate(self.frame.unsqueeze(0).float(), scale_factor=1 / SMALL, mode="area")

    @cached_property
    def lights(self):
        """Its brightness at each size, the smallest first."""
        sizes = [blur(luma(self.colors), 0.8)]
        for _ in ROUNDS[1:]:
            sizes.insert(0, F.avg_pool2d(sizes[0], 2, ceil_mode=True, count_include_pad=False))
        return sizes


_grids = {}


def moved(x, flow):
    """`x` as it is where `flow` leads from every spot."""
    n, _, h, w = flow.shape
    if (h, w) not in _grids:
        down, across = torch.meshgrid(torch.arange(h, device=x.device, dtype=torch.float32), torch.arange(w, device=x.device, dtype=torch.float32), indexing="ij")
        _grids[h, w] = torch.stack([across, down], -1), torch.tensor([2 / (w - 1), 2 / (h - 1)], device=x.device)
    grid, scale = _grids[h, w]
    return F.grid_sample(x, (grid + flow.permute(0, 2, 3, 1)) * scale - 1, mode="bilinear", padding_mode="border", align_corners=True)


REACH = 3
TAPS = [(x, y) for y in range(-REACH, REACH + 1) for x in range(-REACH, REACH + 1) if x * x + y * y <= 10]


@triton.jit
def _follow(L, GX, GY, OTHERS, COARSE, OUT, height, width, high, wide, flat, rounds, TAPS, SHARE, taps, ASIDE, FIRST: tl.constexpr, N: tl.constexpr):
    """For every spot, where its surroundings are in another picture: the best of a few
    guesses from the smaller size, then made exact by the slopes (Lucas and Kanade)."""
    size, small = height * width, high * wide
    side = tl.program_id(1)
    at = tl.minimum(tl.program_id(0) * N + tl.arange(0, N), size - 1)
    y, x = at // width, at % width
    THERE = OTHERS + side * size
    fx, fy = tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32)
    if not FIRST:
        best = tl.full((N,), 1e9, tl.float32)
        cy, cx = tl.minimum(y // 2, high - 1), tl.minimum(x // 2, wide - 1)
        for guess in range(6):
            aside = tl.load(ASIDE + 3 * guess + 2)
            spot = tl.minimum(tl.maximum(cy + tl.load(ASIDE + 3 * guess + 1), 0), high - 1) * wide + tl.minimum(tl.maximum(cx + tl.load(ASIDE + 3 * guess), 0), wide - 1)
            gx, gy = 2 * aside * tl.load(COARSE + side * 2 * small + spot), 2 * aside * tl.load(COARSE + side * 2 * small + small + spot)
            off = tl.full((N,), 0.0, tl.float32)
            for i in range(taps):
                qy, qx = tl.minimum(tl.maximum(y + tl.load(TAPS + 2 * i + 1), 0), height - 1), tl.minimum(tl.maximum(x + tl.load(TAPS + 2 * i), 0), width - 1)
                off += tl.load(SHARE + i) * tl.abs(_at(THERE, qx.to(tl.float32) + gx, qy.to(tl.float32) + gy, height, width) - tl.load(L + qy * width + qx))
            better = off < best
            best, fx, fy = tl.where(better, off, best), tl.where(better, gx, fx), tl.where(better, gy, fy)
    for _ in range(rounds):
        xx, yy, xy = tl.full((N,), flat, tl.float32), tl.full((N,), flat, tl.float32), tl.full((N,), 0.0, tl.float32)
        px, py = tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32)
        for i in range(taps):
            qy, qx = tl.minimum(tl.maximum(y + tl.load(TAPS + 2 * i + 1), 0), height - 1), tl.minimum(tl.maximum(x + tl.load(TAPS + 2 * i), 0), width - 1)
            q = qy * width + qx
            sx, sy = tl.load(GX + q), tl.load(GY + q)
            off = _at(THERE, qx.to(tl.float32) + fx, qy.to(tl.float32) + fy, height, width) - tl.load(L + q)
            k = tl.load(SHARE + i) / (1 + off * off / 100)
            xx += k * sx * sx
            yy += k * sy * sy
            xy += k * sx * sy
            px += k * sx * off
            py += k * sy * off
        less = 1 / (xx * yy - xy * xy)
        fx -= tl.minimum(tl.maximum((yy * px - xy * py) * less, -2.0), 2.0)
        fy -= tl.minimum(tl.maximum((xx * py - xy * px) * less, -2.0), 2.0)
    tl.store(OUT + side * 2 * size + at, fx)
    tl.store(OUT + side * 2 * size + size + at, fy)


@triton.jit
def _at(P, x, y, height, width):
    """What a picture shows between its spots."""
    x, y = tl.minimum(tl.maximum(x, 0.0), width - 1.0), tl.minimum(tl.maximum(y, 0.0), height - 1.0)
    ix, iy = x.to(tl.int32), y.to(tl.int32)
    u, v = x - ix.to(tl.float32), y - iy.to(tl.float32)
    jx, jy = tl.minimum(ix + 1, width - 1), tl.minimum(iy + 1, height - 1)
    return _between(P, iy * width + ix, iy * width + jx, jy * width + ix, jy * width + jx, u, v)


_taps = {}


def motion(here, there):
    """Where every spot of `here` is in each of `there`: [n, 2, h, w], in small pixels."""
    flow = None
    device = here.colors.device
    if device not in _taps:
        share = torch.tensor([math.exp(-(x * x + y * y) / 6) for x, y in TAPS], device=device)
        # Guesses: what the smaller size found here and a little way off, and no motion at all.
        _taps[device] = torch.tensor(TAPS, dtype=torch.int32, device=device), share / share.sum(), torch.tensor(
            [(0, 0, 1), (0, 2, 1), (0, -2, 1), (2, 0, 1), (-2, 0, 1), (0, 0, 0)], dtype=torch.int32, device=device)
    taps, share, aside = _taps[device]
    for level, rounds in enumerate(ROUNDS):
        l = here.lights[level].contiguous()
        others = torch.cat([x.lights[level] for x in there]).contiguous()
        h, w = l.shape[-2:]
        wide = F.pad(l, (1, 1, 1, 1), mode="replicate")
        gx, gy = ((wide[:, :, 1:-1, 2:] - wide[:, :, 1:-1, :-2]) / 2).contiguous(), ((wide[:, :, 2:, 1:-1] - wide[:, :, :-2, 1:-1]) / 2).contiguous()
        out = torch.empty(len(there), 2, h, w, device=l.device)
        _follow[(triton.cdiv(h * w, BLOCK), len(there))](
            l, gx, gy, others, flow, out, h, w, *(flow.shape[-2:] if flow is not None else (1, 1)), FLAT, rounds, taps, share, len(TAPS), aside, flow is None, BLOCK)
        flow = out
    return blur(flow.view(-1, 1, h, w), 0.8).view_as(flow)


class Way:
    """How to get to a frame from the ones before and after it."""

    def __init__(self, here, before, after):
        self.flow = motion(here, (before, after))
        colors = [moved(x.colors, self.flow[i:i + 1]) for i, x in enumerate((before, after))]
        # Light that comes and goes is no motion: broadly, the frame keeps its own.
        broad = [blur((here.colors - c).transpose(0, 1), 4.0).transpose(0, 1) for c in colors]
        off = torch.cat([blur((here.colors - c - b).abs().amax(1, True), 1.0) for c, b in zip(colors, broad)])
        share = torch.exp(-(off / APART) ** 2) + 1e-3
        self.share = share / share.sum(0, True)
        first, second = self.share[0:1], self.share[1:2]
        self.off = (first * broad[0] + second * broad[1]) / 255
        wrong = blur((here.colors - first * colors[0] - second * colors[1] - self.off * 255).abs().amax(1, True), 1.0)
        edges = here.colors.amax(1, True)
        allowed = WRONG + 0.12 * blur((edges - blur(edges, 2.0)).abs(), 2.0)
        bad = (wrong > allowed).float()
        far = (self.flow ** 2).sum(1, True).sqrt() * (off < APART)
        # The motion of all but the fastest twentieth of the picture.
        far = far.amax(0).flatten().kthvalue(int(0.95 * bad.numel())).values * SMALL
        self.judged = torch.stack([bad.mean(), F.avg_pool2d(bad, 16, 8).amax(), far])

    def works(self):
        lost, at_once, far = self.judged.tolist()
        return lost < MOST_LOST and at_once < MOST_AT_ONCE and far < MOST_MOVED


@triton.jit
def _cubic(t):
    """Weights of the four spots around t, sharper than the usual ones."""
    a = -0.8
    u, v = t + 1, 1 - t
    w = 2 - t
    return a * u * u * u - 5 * a * u * u + 8 * a * u - 4 * a, (a + 2) * t * t * t - (a + 3) * t * t + 1, (a + 2) * v * v * v - (a + 3) * v * v + 1, a * w * w * w - 5 * a * w * w + 8 * a * w - 4 * a


@triton.jit
def _carry(A, B, FLOW, SHARE, OFF, OUT, height, width, high, wide, N: tl.constexpr):
    """Both pictures at where the motion leads from every spot, each by how well it fits there."""
    size, small = height * width, high * wide
    at = tl.minimum(tl.program_id(0) * N + tl.arange(0, N), size - 1)
    y, x = at // width, at % width
    fy = tl.maximum((y.to(tl.float32) + 0.5) * (high / height) - 0.5, 0.0)
    fx = tl.maximum((x.to(tl.float32) + 0.5) * (wide / width) - 0.5, 0.0)
    y0, x0 = fy.to(tl.int32), fx.to(tl.int32)
    v, u = fy - y0.to(tl.float32), fx - x0.to(tl.float32)
    y1, x1 = tl.minimum(y0 + 1, high - 1), tl.minimum(x0 + 1, wide - 1)
    a, b, c, d = y0 * wide + x0, y0 * wide + x1, y1 * wide + x0, y1 * wide + x1
    r, g, bl = tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32)
    for side in tl.static_range(2):
        P = A if side == 0 else B
        far = FLOW + side * 2 * small
        px = x.to(tl.float32) + _between(far, a, b, c, d, u, v) * (width / wide)
        py = y.to(tl.float32) + _between(far + small, a, b, c, d, u, v) * (height / high)
        px = tl.minimum(tl.maximum(px, 0.0), width - 1.0)
        py = tl.minimum(tl.maximum(py, 0.0), height - 1.0)
        ix, iy = px.to(tl.int32), py.to(tl.int32)
        wx0, wx1, wx2, wx3 = _cubic(px - ix.to(tl.float32))
        wy0, wy1, wy2, wy3 = _cubic(py - iy.to(tl.float32))
        k = _between(SHARE + side * small, a, b, c, d, u, v)
        for j in tl.static_range(4):
            row = tl.minimum(tl.maximum(iy + j - 1, 0), height - 1) * width
            wy = wy0 if j == 0 else (wy1 if j == 1 else (wy2 if j == 2 else wy3))
            for i in tl.static_range(4):
                spot = row + tl.minimum(tl.maximum(ix + i - 1, 0), width - 1)
                w = k * wy * (wx0 if i == 0 else (wx1 if i == 1 else (wx2 if i == 2 else wx3)))
                r += w * tl.load(P + spot)
                g += w * tl.load(P + size + spot)
                bl += w * tl.load(P + 2 * size + spot)
    r += _between(OFF, a, b, c, d, u, v)
    g += _between(OFF + small, a, b, c, d, u, v)
    bl += _between(OFF + 2 * small, a, b, c, d, u, v)
    tl.store(OUT + at, tl.minimum(tl.maximum(r, 0.0), 1.0))
    tl.store(OUT + size + at, tl.minimum(tl.maximum(g, 0.0), 1.0))
    tl.store(OUT + 2 * size + at, tl.minimum(tl.maximum(bl, 0.0), 1.0))


def carry(before, after, way):
    """The frame in between, from the finished pictures of its neighbors."""
    height, width = before.shape[-2:]
    high, wide = way.flow.shape[-2:]
    out = torch.empty(before.shape, device=before.device)
    _carry[(triton.cdiv(height * width, BLOCK),)](
        before.contiguous(), after.contiguous(), way.flow.contiguous(), way.share.contiguous(), way.off.contiguous(), out, height, width, high, wide, BLOCK)
    return out
