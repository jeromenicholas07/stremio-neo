"""Large matrix products in 8 bits (FP8, e4m3), and what lies between them as kernels.

An RTX 40 or 50 does such a product in half the time. But between two of them there are
many small steps (normalize, scale, turn, add), each a trip to the card of its own: they
took as long as the products, and handing them out kept the processor busier than the card.
Here each group of them is one kernel, and what comes out differs from the usual way by a
quarter to half of one step in 255 on average.

Every token has a scale of its own on its way into 8 bits, and every output one in the
weights. Both come back in when a product is done, together with whatever follows it.
Only to be loaded where all of that works (kernels.in_eight)."""

import torch
import triton
import triton.language as tl

MOST = 448.0  # the largest number e4m3 has


@triton.jit
def _ready(X, SHIFT, SCALE, OUT, S, width, NORM: tl.constexpr, N: tl.constexpr):
    row = tl.program_id(0)
    at = tl.arange(0, N)
    inside = at < width
    x = tl.load(X + row * width + at, inside, 0.0).to(tl.float32)
    if NORM:
        x -= tl.sum(x, 0) / width
        x = tl.where(inside, x, 0.0)
        x *= tl.math.rsqrt(tl.sum(x * x, 0) / width + 1e-6)
        x = x * tl.load(SCALE + at, inside, 0.0) + tl.load(SHIFT + at, inside, 0.0)
    scale = tl.maximum(tl.max(tl.abs(x), 0) / 448.0, 1e-12)
    tl.store(S + row, scale)
    tl.store(OUT + row * width + at, (x / scale).to(tl.float8e4nv), inside)


@triton.jit
def _bent(Y, S, OWN, BIAS, OUT, S2, width, N: tl.constexpr):
    row = tl.program_id(0)
    scale = tl.load(S + row)
    most = 0.0
    for first in range(0, width, N):
        at = first + tl.arange(0, N)
        inside = at < width
        y = tl.load(Y + row * width + at, inside, 0.0).to(tl.float32) * scale * tl.load(OWN + at, inside, 0.0) + tl.load(BIAS + at, inside, 0.0)
        most = tl.maximum(most, tl.max(tl.where(inside, y, 0.0), 0))
    # What is below zero comes out between 0 and -0.17.
    scale2 = tl.maximum(most, 0.17) / 448.0
    tl.store(S2 + row, scale2)
    for first in range(0, width, N):
        at = first + tl.arange(0, N)
        inside = at < width
        y = tl.load(Y + row * width + at, inside, 0.0).to(tl.float32) * scale * tl.load(OWN + at, inside, 0.0) + tl.load(BIAS + at, inside, 0.0)
        z = 0.7978845608028654 * (y + 0.044715 * y * y * y)
        e = tl.exp(-2.0 * tl.abs(z))
        tanh = (1.0 - e) / (1.0 + e)
        y = 0.5 * y * (1.0 + tl.where(z >= 0, tanh, -tanh))
        tl.store(OUT + row * width + at, (y / scale2).to(tl.float8e4nv), inside)


@triton.jit
def _finished(Y, S, OWN, BIAS, WEIGHT, COS, SIN, OUT, width, tokens, HALF: tl.constexpr, NORM: tl.constexpr, TURN: tl.constexpr, N: tl.constexpr):
    row = tl.program_id(0)
    scale = tl.load(S + row)
    pair = tl.arange(0, N)
    inside = 2 * pair < width
    a = tl.load(Y + row * width + 2 * pair, inside, 0.0).to(tl.float32) * scale * tl.load(OWN + 2 * pair, inside, 0.0) + tl.load(BIAS + 2 * pair, inside, 0.0)
    b = tl.load(Y + row * width + 2 * pair + 1, inside, 0.0).to(tl.float32) * scale * tl.load(OWN + 2 * pair + 1, inside, 0.0) + tl.load(BIAS + 2 * pair + 1, inside, 0.0)
    if NORM:
        a, b = tl.where(inside, a, 0.0), tl.where(inside, b, 0.0)
        size = tl.math.rsqrt((tl.sum(a * a, 0) + tl.sum(b * b, 0)) / width + 1e-6)
        a = a * size * tl.load(WEIGHT + 2 * pair, inside, 0.0)
        b = b * size * tl.load(WEIGHT + 2 * pair + 1, inside, 0.0)
    if TURN:
        place = (row % tokens) * HALF + pair % HALF
        cos, sin = tl.load(COS + place, inside, 0.0), tl.load(SIN + place, inside, 0.0)
        a, b = a * cos - b * sin, a * sin + b * cos
    tl.store(OUT + row * width + 2 * pair, a.to(tl.bfloat16), inside)
    tl.store(OUT + row * width + 2 * pair + 1, b.to(tl.bfloat16), inside)


@triton.jit
def _added(X, Y, S, OWN, BIAS, GATE, width, N: tl.constexpr):
    row = tl.program_id(0)
    at = tl.arange(0, N)
    inside = at < width
    y = tl.load(Y + row * width + at, inside, 0.0).to(tl.float32) * tl.load(S + row) * tl.load(OWN + at, inside, 0.0) + tl.load(BIAS + at, inside, 0.0)
    tl.store(X + row * width + at, tl.load(X + row * width + at, inside, 0.0) + y * tl.load(GATE + at, inside, 0.0), inside)


class Matrix:
    """A linear layer whose weights are in 8 bits. Called, it gives the bare product:
    `finished`, `bent` or `added` make of it what the layer gives."""

    def __init__(self, weight, own, bias):
        """`weight`: [outputs, inputs] in 8 bits, `own`: each output's scale."""
        self.weight, self.own, self.bias = weight.t(), own.float().flatten(), bias.float()
        self.one = torch.ones(1, device=weight.device)

    @classmethod
    def of(cls, linear):
        w = linear.weight.data.float()
        own = w.abs().amax(1).clamp_min(1e-12) / MOST
        return cls((w / own[:, None]).to(torch.float8_e4m3fn), own, linear.bias.data)

    def __call__(self, x):
        return torch._scaled_mm(x, self.weight, self.one, self.one, out_dtype=torch.bfloat16)


@torch.no_grad()
def works():
    """Two layers with GELU between them, this way and the usual one: hardly apart?"""
    with torch.random.fork_rng(devices=["cuda"]):
        torch.manual_seed(0)
        up, down = torch.nn.Linear(256, 1024, device="cuda"), torch.nn.Linear(1024, 256, device="cuda")
        x = torch.randn(64, 256, device="cuda")
    plain = down(torch.nn.functional.gelu(up(x), approximate="tanh"))
    first, second = Matrix.of(up), Matrix.of(down)
    y, s = ready(x)
    y, s = bent(first(y), s, first)
    off = finished(second(y), s, second).float() - plain
    return bool(off.pow(2).mean().sqrt() < 0.15 * plain.pow(2).mean().sqrt())


def ready(x, shift=None, scale=None):
    """[tokens, width] in 8 bits, and each token's scale. With `shift` and `scale` it is
    normalized (as nn.LayerNorm does) and gets those first."""
    rows, width = x.shape
    x = x.contiguous()  # a kernel takes the numbers as they lie in memory
    out, s = torch.empty(rows, width, dtype=torch.float8_e4m3fn, device=x.device), torch.empty(rows, device=x.device)
    norm = scale is not None
    _ready[(rows,)](x, shift if norm else s, scale if norm else s, out, s, width, norm, triton.next_power_of_2(width))
    return out, s


def bent(y, s, matrix):
    """A product through GELU (its tanh form), in 8 bits again, and the new scales."""
    rows, width = y.shape
    out, s2 = torch.empty(rows, width, dtype=torch.float8_e4m3fn, device=y.device), torch.empty(rows, device=y.device)
    _bent[(rows,)](y, s, matrix.own, matrix.bias, out, s2, width, 1024)
    return out, s2


def finished(y, s, matrix, out=None, norm=None, places=None, tokens=1, half=1):
    """What the layer gives, in 16 bits, into `out` or else where the product was. `norm`: the weights of an RMSNorm after
    it. `places`: the cosines and sines of its rotary positions, [tokens, half] each."""
    rows, width = y.shape
    if out is None:
        out = y  # each row is read as a whole before it is written
    if not all(part.is_contiguous() for part in (out, *(places or ()))):
        raise ValueError("not as it has to lie in memory")
    cos, sin = places if places is not None else (s, s)
    _finished[(rows,)](y, s, matrix.own, matrix.bias, s if norm is None else norm, cos, sin, out, width, tokens, half, norm is not None, places is not None, triton.next_power_of_2(width) // 2)
    return out


def added(x, y, s, matrix, gate):
    """x (in 32 bits) += what the layer gives, times `gate`."""
    if x.dtype != torch.float32 or not x.is_contiguous():
        raise ValueError("not as it has to lie in memory")
    rows, width = x.shape
    _added[(rows,)](x, y, s, matrix.own, matrix.bias, gate, width, triton.next_power_of_2(width))
