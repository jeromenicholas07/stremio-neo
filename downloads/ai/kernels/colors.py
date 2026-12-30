"""The slowest steps of picture.py, each as one kernel: the card goes through the picture
once, instead of once for every neighbor or sum. The same picture in a third of the time
(tests/remasterFast.py holds the two against each other), and no more memory. Only to be
loaded where Triton works (picture.fast)."""

import torch
import triton
import triton.language as tl

BLOCK = 512  # spots done together


# ── picture.alike and picture.clean_color ───────────────────────────────────


@triton.jit
def _alike(X, L, OUT, steep, height, width, DX: tl.constexpr, DY: tl.constexpr, SHARE: tl.constexpr, N: tl.constexpr):
    size = height * width
    at = tl.program_id(0) * N + tl.arange(0, N)
    inside = at < size
    y, x = at // width, at % width
    light = tl.load(L + at, inside, 0.0)
    r, g, b = tl.load(X + at, inside, 0.0), tl.load(X + size + at, inside, 0.0), tl.load(X + 2 * size + at, inside, 0.0)
    total = tl.full((N,), 1.0, tl.float32)
    for i in tl.static_range(len(DX)):
        spot = tl.minimum(tl.maximum(y + DY[i], 0), height - 1) * width + tl.minimum(tl.maximum(x + DX[i], 0), width - 1)
        off = tl.load(L + spot, inside, 0.0) - light
        k = SHARE[i] * tl.exp(-steep * off * off)
        r += k * tl.load(X + spot, inside, 0.0)
        g += k * tl.load(X + size + spot, inside, 0.0)
        b += k * tl.load(X + 2 * size + spot, inside, 0.0)
        total += k
    tl.store(OUT + at, r / total, inside)
    tl.store(OUT + size + at, g / total, inside)
    tl.store(OUT + 2 * size + at, b / total, inside)


def alike(x, light, steep, around, share):
    """picture.alike. `around`: half of the neighbors, the others lie opposite."""
    height, width = x.shape[-2:]
    both = [*around, *((-dx, -dy) for dx, dy in around)]
    x, light, out = x.contiguous(), light.contiguous(), torch.empty_like(x)
    _alike[(triton.cdiv(height * width, BLOCK),)](
        x, light, out, float(steep), height, width, tuple(dx for dx, _ in both), tuple(dy for _, dy in both), tuple(share(dx, dy) for dx, dy in both), BLOCK)
    return out


@triton.jit
def _one_surface(UV, L, OUT, height, width, STEP: tl.constexpr, N: tl.constexpr):
    size = height * width
    at = tl.program_id(0) * N + tl.arange(0, N)
    inside = at < size
    y, x = at // width, at % width
    light = tl.load(L + at, inside, 0.0)
    u, v = tl.load(UV + at, inside, 0.0), tl.load(UV + size + at, inside, 0.0)
    total, sum_u, sum_v = tl.full((N,), 1e-12, tl.float32), tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32)
    for i in tl.static_range(25):
        spot = tl.minimum(tl.maximum(y + (i // 5 - 2) * STEP, 0), height - 1) * width + tl.minimum(tl.maximum(x + (i % 5 - 2) * STEP, 0), width - 1)
        near_u, near_v = tl.load(UV + spot, inside, 0.0), tl.load(UV + size + spot, inside, 0.0)
        a, b, c = near_u - u, near_v - v, tl.load(L + spot, inside, 0.0) - light
        k = tl.exp(-(a * a + b * b + c * c))
        sum_u += k * near_u
        sum_v += k * near_v
        total += k
    tl.store(OUT + at, sum_u / total, inside)
    tl.store(OUT + size + at, sum_v / total, inside)


def clean_color(uv, light, amount, steps, one_color, one_surface):
    """picture.clean_color."""
    height, width = uv.shape[-2:]
    x, light = (uv / one_color).contiguous(), (light / one_surface).contiguous()
    for step in steps:
        out = torch.empty_like(x)
        _one_surface[(triton.cdiv(height * width, BLOCK),)](x, light, out, height, width, step, BLOCK)
        x = out
    return torch.lerp(uv, x.mul_(one_color), amount)


# ── picture.own_detail ──────────────────────────────────────────────────────

REACH = 17  # of the widest of the three blurs, at 1920 across


@triton.jit
def _blur_three(X, OUT, WEIGHT, height, width, ACROSS: tl.constexpr, REACH: tl.constexpr, N: tl.constexpr):
    """Two planes by three blurs each: once across (from the two), once down (from the six)."""
    size = height * width
    plane = tl.program_id(1)
    at = tl.program_id(0) * N + tl.arange(0, N)
    inside = at < size
    y, x = at // width, at % width
    a, b, c = tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32), tl.full((N,), 0.0, tl.float32)
    for i in tl.static_range(2 * REACH + 1):
        wa, wb, wc = tl.load(WEIGHT + i), tl.load(WEIGHT + (2 * REACH + 1) + i), tl.load(WEIGHT + 2 * (2 * REACH + 1) + i)
        if ACROSS:
            v = tl.load(X + plane * size + y * width + tl.minimum(tl.maximum(x + i - REACH, 0), width - 1), inside, 0.0)
            a += wa * v
            b += wb * v
            c += wc * v
        else:
            spot = plane * 3 * size + tl.minimum(tl.maximum(y + i - REACH, 0), height - 1) * width + x
            a += wa * tl.load(X + spot, inside, 0.0)
            b += wb * tl.load(X + size + spot, inside, 0.0)
            c += wc * tl.load(X + 2 * size + spot, inside, 0.0)
    out = OUT + plane * 3 * size + at
    tl.store(out, a, inside)
    tl.store(out + size, b, inside)
    tl.store(out + 2 * size, c, inside)


@triton.jit
def _quarter(A, SOFT, MIXED, OUT, height, width, high, wide, SECOND: tl.constexpr, N: tl.constexpr):
    """Averages of 4 x 4 spots: how strong each size of detail is in the two pictures, and in the mixed one."""
    size, small = height * width, high * wide
    at = tl.program_id(0) * N + tl.arange(0, N)
    inside = at < small
    y, x = at // wide * 4, at % wide * 4
    count = tl.full((N,), 0.0, tl.float32)
    s0, s1, s2, s3, s4, s5, s6, s7 = count, count, count, count, count, count, count, count
    for i in tl.static_range(16):
        yy, xx = y + i // 4, x + i % 4
        here = inside & (yy < height) & (xx < width)
        spot = yy * width + xx
        count += here.to(tl.float32)
        if SECOND:
            m, n = tl.load(MIXED + spot, here, 0.0), tl.load(MIXED + size + spot, here, 0.0)
            s0 += m * m
            s1 += n * n
        else:
            a0, a1, a2 = tl.load(SOFT + spot, here, 0.0), tl.load(SOFT + size + spot, here, 0.0), tl.load(SOFT + 2 * size + spot, here, 0.0)
            r0, r1, r2 = tl.load(SOFT + 3 * size + spot, here, 0.0), tl.load(SOFT + 4 * size + spot, here, 0.0), tl.load(SOFT + 5 * size + spot, here, 0.0)
            fa, fr = tl.load(A + spot, here, 0.0) - a0, tl.load(A + size + spot, here, 0.0) - r0
            s0 += fr * fr
            s1 += fa * fa
            u, v = a0 - a1, r0 - r1
            s2 += u * u
            s3 += v * v
            s4 += u * v
            u, v = a1 - a2, r1 - r2
            s5 += u * u
            s6 += v * v
            s7 += u * v
    count = tl.maximum(count, 1.0)
    tl.store(OUT + at, s0 / count, inside)
    tl.store(OUT + small + at, s1 / count, inside)
    if not SECOND:
        tl.store(OUT + 2 * small + at, s2 / count, inside)
        tl.store(OUT + 3 * small + at, s3 / count, inside)
        tl.store(OUT + 4 * small + at, s4 / count, inside)
        tl.store(OUT + 5 * small + at, s5 / count, inside)
        tl.store(OUT + 6 * small + at, s6 / count, inside)
        tl.store(OUT + 7 * small + at, s7 / count, inside)


@triton.jit
def _between(S, a, b, c, d, u, v):
    """One spot of a small picture made larger."""
    top = tl.load(S + a) * (1 - u) + tl.load(S + b) * u
    return top * (1 - v) + (tl.load(S + c) * (1 - u) + tl.load(S + d) * u) * v


@triton.jit
def _mix(SOFT, S, MADE, STRONG, MIXED, OUT, height, width, high, wide, share0, share1, LAST: tl.constexpr, N: tl.constexpr):
    size, small = height * width, high * wide
    at = tl.minimum(tl.program_id(0) * N + tl.arange(0, N), size - 1)
    y, x = at // width, at % width
    fy = tl.maximum((y.to(tl.float32) + 0.5) * (high / height) - 0.5, 0.0)
    fx = tl.maximum((x.to(tl.float32) + 0.5) * (wide / width) - 0.5, 0.0)
    y0, x0 = fy.to(tl.int32), fx.to(tl.int32)
    v, u = fy - y0.to(tl.float32), fx - x0.to(tl.float32)
    y1, x1 = tl.minimum(y0 + 1, high - 1), tl.minimum(x0 + 1, wide - 1)
    a, b, c, d = y0 * wide + x0, y0 * wide + x1, y1 * wide + x0, y1 * wide + x1
    a0, a1, a2 = tl.load(SOFT + at), tl.load(SOFT + size + at), tl.load(SOFT + 2 * size + at)
    xx0, xx1 = _between(S + 2 * small, a, b, c, d, u, v) + 0.05, _between(S + 5 * small, a, b, c, d, u, v) + 0.05
    if LAST:
        m0 = tl.load(MIXED + at)
        m1 = tl.load(MIXED + size + at)
        m0 = m0 * tl.sqrt(tl.minimum(tl.maximum(xx0 / (_between(STRONG, a, b, c, d, u, v) + 0.05), 1.0), 1.6))
        m1 = m1 * tl.sqrt(tl.minimum(tl.maximum(xx1 / (_between(STRONG + small, a, b, c, d, u, v) + 0.05), 1.0), 1.6))
        change = (m0 - (a0 - a1) + m1 - (a1 - a2)) / 255
        for i in tl.static_range(3):
            tl.store(OUT + i * size + at, tl.minimum(tl.maximum(tl.load(MADE + i * size + at) + change, 0.0), 1.0))
    else:
        r0, r1, r2 = tl.load(SOFT + 3 * size + at), tl.load(SOFT + 4 * size + at), tl.load(SOFT + 5 * size + at)
        quiet = tl.minimum(tl.maximum(1.6 - tl.sqrt(_between(S, a, b, c, d, u, v) / (_between(S + small, a, b, c, d, u, v) + 0.6)), 0.0), 1.0)
        yy, xy = _between(S + 3 * small, a, b, c, d, u, v) + 0.05, _between(S + 4 * small, a, b, c, d, u, v)
        k = share0 * quiet * tl.minimum(tl.maximum((xy / tl.sqrt(xx0 * yy) - 0.35) / 0.35, 0.0), 1.0)
        tl.store(OUT + at, (1 - k) * (a0 - a1) + k * (r0 - r1) * tl.sqrt(tl.minimum(tl.maximum(xx0 / yy, 0.25), 6.0)))
        yy, xy = _between(S + 6 * small, a, b, c, d, u, v) + 0.05, _between(S + 7 * small, a, b, c, d, u, v)
        k = share1 * quiet * tl.minimum(tl.maximum((xy / tl.sqrt(xx1 * yy) - 0.35) / 0.35, 0.0), 1.0)
        tl.store(OUT + size + at, (1 - k) * (a1 - a2) + k * (r1 - r2) * tl.sqrt(tl.minimum(tl.maximum(xx1 / yy, 0.25), 6.0)))


_weights = {}


def weights(sizes, device):
    if sizes not in _weights:
        rows = torch.zeros(3, 2 * REACH + 1, device=device)
        for row, sigma in zip(rows, sizes):
            reach = max(1, int(3 * sigma + 0.5))
            at = torch.arange(-reach, reach + 1, device=device, dtype=torch.float32)
            k = torch.exp(-at * at / (2 * sigma * sigma))
            row[REACH - reach:REACH + reach + 1] = k / k.sum()
        _weights[sizes] = rows
    return _weights[sizes]


def own_detail(made, light_made, light_copy, sizes, shares, first, blur):
    """picture.own_detail. The two `light`s: 1,1,h,w, from 0 to 255. `first`: how wide the noise is judged."""
    height, width = made.shape[-2:]
    high, wide = -(-height // 4), -(-width // 4)
    size, small, device = height * width, high * wide, made.device
    both = torch.cat([light_made, light_copy], 1).contiguous()
    new = lambda n, count: torch.empty(n * count, device=device)
    grid = lambda count: triton.cdiv(count, BLOCK)
    half, soft, w = new(6, size), new(6, size), weights(tuple(sizes), device)
    _blur_three[(grid(size), 2)](both, half, w, height, width, True, REACH, BLOCK)
    _blur_three[(grid(size), 2)](half, soft, w, height, width, False, REACH, BLOCK)
    strong = new(8, small)
    _quarter[(grid(small),)](both, soft, None, strong, height, width, high, wide, False, BLOCK)
    s = strong.view(8, 1, high, wide)
    wider = [first / 4, sizes[1] * 2.2 / 4, sizes[2] * 2.2 / 4]
    strong = torch.cat([blur(s[:2], wider[0]), blur(s[2:5], wider[1]), blur(s[5:], wider[2])]).contiguous()
    mixed = new(2, size)
    _mix[(grid(size),)](soft, strong, None, None, mixed, mixed, height, width, high, wide, *map(float, shares), False, BLOCK)
    again = new(2, small)
    _quarter[(grid(small),)](None, None, mixed, again, height, width, high, wide, True, BLOCK)
    s = again.view(2, 1, high, wide)
    again = torch.cat([blur(s[:1], wider[1]), blur(s[1:], wider[2])]).contiguous()
    out = torch.empty(made.shape, device=device)
    _mix[(grid(size),)](soft, strong, made.contiguous(), again, mixed, out, height, width, high, wide, *map(float, shares), True, BLOCK)
    return out


# ── picture.Correction: the glow, the veil and the film's colors, spot by spot ──


@triton.jit
def _power(x, e):
    return tl.where(x > 0, tl.exp2(e * tl.log2(tl.maximum(x, 1e-12))), 0.0)


@triton.jit
def _tone(X, MEAN, GLOW, P, OUT, height, width, high, wide, calm, CALM: tl.constexpr, GLOWS: tl.constexpr, COLOR: tl.constexpr, N: tl.constexpr):
    size, small = height * width, high * wide
    at = tl.minimum(tl.program_id(0) * N + tl.arange(0, N), size - 1)
    share, scatter, gain = tl.load(P), tl.load(P + 1), tl.load(P + 2)
    r, g, b = tl.load(X + at), tl.load(X + size + at), tl.load(X + 2 * size + at)
    if CALM:
        mr, mg, mb = tl.load(MEAN + at), tl.load(MEAN + size + at), tl.load(MEAN + 2 * size + at)
        dr, dg, db = r - mr, g - mg, b - mb
        r = mr + dr * dr * dr / (dr * dr + calm + 1e-9)
        g = mg + dg * dg * dg / (dg * dg + calm + 1e-9)
        b = mb + db * db * db / (db * db + calm + 1e-9)
    r, g, b = _power(r, 1.8), _power(g, 1.8), _power(b, 1.8)
    if GLOWS:
        y, x = at // width, at % width
        fy = tl.maximum((y.to(tl.float32) + 0.5) * (high / height) - 0.5, 0.0)
        fx = tl.maximum((x.to(tl.float32) + 0.5) * (wide / width) - 0.5, 0.0)
        y0, x0 = fy.to(tl.int32), fx.to(tl.int32)
        v, u = fy - y0.to(tl.float32), fx - x0.to(tl.float32)
        y1, x1 = tl.minimum(y0 + 1, high - 1), tl.minimum(x0 + 1, wide - 1)
        q, w, e, t = y0 * wide + x0, y0 * wide + x1, y1 * wide + x0, y1 * wide + x1
        r -= scatter * _between(GLOW, q, w, e, t, u, v)
        g -= scatter * _between(GLOW + small, q, w, e, t, u, v)
        b -= scatter * _between(GLOW + 2 * small, q, w, e, t, u, v)
    left = 1 / (1 - scatter)
    r = _power(tl.minimum(tl.maximum(r * left - tl.load(P + 3), 0.0) * gain, 1.0), 1 / 1.8)
    g = _power(tl.minimum(tl.maximum(g * left - tl.load(P + 4), 0.0) * gain, 1.0), 1 / 1.8)
    b = _power(tl.minimum(tl.maximum(b * left - tl.load(P + 5), 0.0) * gain, 1.0), 1 / 1.8)
    light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    more = 1 + share * 0.6 * tl.exp(-light * 10)
    light = light * more
    more = more * light / (light + share * 0.008 * tl.maximum(1 - light, 0.0) + 1e-6)
    r, g, b = r * more, g * more, b * more
    if COLOR:
        span, saturation, most = tl.load(P + 6), tl.load(P + 7), tl.load(P + 8)
        r, g, b = r / tl.load(P + 9), g / tl.load(P + 10), b / tl.load(P + 11)
        more = 1 + (1 / span - 1) * tl.minimum(tl.maximum(tl.maximum(r, g), b) / span, 1.2)
        r = _power(tl.minimum(tl.maximum(r * more, 0.0), 1.35), tl.load(P + 12))
        g = _power(tl.minimum(tl.maximum(g * more, 0.0), 1.35), tl.load(P + 13))
        b = _power(tl.minimum(tl.maximum(b * more, 0.0), 1.35), tl.load(P + 14))
        light = 0.2126 * r + 0.7152 * g + 0.0722 * b
        r, g, b = _shoulder(light + (r - light) * saturation, most), _shoulder(light + (g - light) * saturation, most), _shoulder(light + (b - light) * saturation, most)
    tl.store(OUT + at, r)
    tl.store(OUT + size + at, g)
    tl.store(OUT + 2 * size + at, b)


@triton.jit
def _shoulder(x, most):
    x = tl.where(x <= 1, x + 0.05 * (x * x * (3 - 2 * x) - x), x)
    steep = (most - 0.72) / 0.28
    over = tl.minimum(tl.maximum((x - 0.72) / (most - 0.72), 0.0), 1.0)
    return tl.minimum(tl.maximum(x, 0.0), 0.72) + 0.28 * steep * over / (1 + (steep - 1) * over)


def tone(x, mean, calm, glow, numbers):
    """`mean`: the picture without its noise, or None. `glow`: small, or None. `numbers`: share, scatter, gain, veil (3),
    and with colors span, saturation, most, white (3), gamma (3)."""
    height, width = x.shape[-2:]
    high, wide = glow.shape[-2:] if glow is not None else (1, 1)
    x, out = x.contiguous(), torch.empty_like(x)
    _tone[(triton.cdiv(height * width, BLOCK),)](
        x, mean, glow.contiguous() if glow is not None else None, numbers, out, height, width, high, wide, float(calm), mean is not None, glow is not None, len(numbers) > 6, BLOCK)
    return out
