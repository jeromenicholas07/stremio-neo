# Copyright 2026 Inworld AI
# Licensed under the Apache License, Version 2.0; see LICENSE.
# Modified for Neo: whole clips on an NVIDIA card only, or the plain way.
"""The selective state-space scan behind every Mamba block.

``h_t = exp(delta_t a) h_{t-1} + delta_t b_t u_t``, read out as ``y_t = c_t . h_t + d u_t``
and gated by the SiLU of ``z``. As one Triton program that walks all the frames, or, should
that not run on a PC, frame by frame in plain PyTorch: the same, but much slower.
"""

import torch

CHANNELS = 32  # at once in each program
_can = {}


def _program():
    import triton
    import triton.language as tl

    log2_e = tl.constexpr(1.4426950408889634)

    @triton.jit
    def kernel(u, delta, a, b, c, d, z, y, frames, channels, u_row, u_frame, u_channel, delta_row, delta_frame, delta_channel, b_row, b_frame, b_state,
               c_row, c_frame, c_state, z_row, z_frame, z_channel, states: tl.constexpr, backwards: tl.constexpr, tile: tl.constexpr):
        row = tl.program_id(0).to(tl.int64)
        channel = tl.program_id(1) * tile + tl.arange(0, tile)
        state = tl.arange(0, states)
        there = channel < channels
        rate = tl.load(a + channel[:, None] * states + state[None, :], mask=there[:, None], other=0.0) * log2_e
        skip = tl.load(d + channel, mask=there, other=0.0)
        h = tl.zeros((tile, states), dtype=tl.float32)
        for index in range(frames):
            if backwards:
                t = frames - 1 - index
            else:
                t = index
            step = tl.load(delta + row * delta_row + t * delta_frame + channel * delta_channel, mask=there, other=0.0).to(tl.float32)
            x = tl.load(u + row * u_row + t * u_frame + channel * u_channel, mask=there, other=0.0).to(tl.float32)
            b_t = tl.load(b + row * b_row + t * b_frame + state * b_state).to(tl.float32)
            c_t = tl.load(c + row * c_row + t * c_frame + state * c_state).to(tl.float32)
            h = tl.exp2(step[:, None] * rate) * h + (step * x)[:, None] * b_t[None, :]
            out = tl.sum(h * c_t[None, :], axis=1) + x * skip
            g = tl.load(z + row * z_row + t * z_frame + channel * z_channel, mask=there, other=0.0).to(tl.float32)
            tl.store(y + (row * frames + t) * channels + channel, (out * (g * tl.sigmoid(g))).to(tl.bfloat16), mask=there)

    def run(u, delta, a, b, c, d, z, backwards):
        batch, frames, channels = u.shape
        y = torch.empty(batch, frames, channels, dtype=torch.bfloat16, device=u.device)
        grid = (batch, triton.cdiv(channels, CHANNELS))
        kernel[grid](u, delta, a, b, c, d, z, y, frames, channels, *u.stride(), *delta.stride(), *b.stride(), *c.stride(), *z.stride(),
                     states=a.shape[-1], backwards=backwards, tile=CHANNELS, num_warps=4)
        return y

    return run


def _plain(u, delta, a, b, c, d, z, backwards):
    if backwards:
        u, delta, b, c, z = (x.flip(1) for x in (u, delta, b, c, z))
    u, delta, b, c = (x.float() for x in (u, delta, b, c))
    h = u.new_zeros(u.shape[0], u.shape[2], a.shape[-1])
    out = []
    for t in range(u.shape[1]):
        step = delta[:, t, :, None]
        h = torch.exp(step * a) * h + step * b[:, t, None, :] * u[:, t, :, None]
        out.append((h * c[:, t, None, :]).sum(-1) + d * u[:, t])
    y = (torch.stack(out, 1) * torch.nn.functional.silu(z.float())).to(torch.bfloat16)
    return y.flip(1) if backwards else y


def selective_scan(u, delta, a, b, c, d, z, backwards):
    """u, delta, z: [batch, frames, channels]; b, c: [batch, frames, states]; a: [channels, states], d: [channels]."""
    if "run" not in _can:
        try:
            run = _program()
            run(u[:1, :8].contiguous(), delta[:1, :8].contiguous(), a, b[:1, :8].contiguous(), c[:1, :8].contiguous(), d, z[:1, :8].contiguous(), backwards)
            _can["run"] = run
        except torch.OutOfMemoryError:
            raise
        except Exception:  # no compiler for it here
            _can["run"] = _plain
    return _can["run"](u, delta, a, b, c, d, z, backwards)
