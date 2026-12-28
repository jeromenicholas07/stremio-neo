# Copyright 2026 Inworld AI
# Licensed under the Apache License, Version 2.0; see LICENSE.
# Modified for Neo: only the network for speech, two-sided, at the "both" policy (every
# voice, not just the one in front); no training, streaming or singing.
"""Inworld Voice Isolator: a sound's voices, without everything else.

Each frame's spectrum is cut into bands, every band becomes one token, and blocks of
attention and of dual-path Mamba (along time, then across bands) refine the tokens before
per-band heads predict a bounded complex mask and a bounded residual per bin.
"""

import math

import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors import safe_open

from voice.scan import selective_scan

RATE, WINDOW, HOP = 48000, 2048, 480
WIDTH, HEADS, STATES = 512, 8, 16
BANDS = ((100, 1000), (250, 4000), (500, 8000), (1000, 16000), (2000, 24000))  # (width, up to) in Hz
BLOCKS = 7  # attention and Mamba in turn
CHUNK, OVERLAP = 8 * RATE, 2 * RATE
EVERY_VOICE = 1


def band_edges():
    bins, per_bin = WINDOW // 2 + 1, RATE / WINDOW
    edges, start = [], 0
    for width_hz, upto_hz in BANDS:
        width, upto = max(1, round(width_hz / per_bin)), min(bins, round(upto_hz / per_bin))
        while start < upto:
            edges.append((start, min(start + width, upto)))
            start = edges[-1][1]
    if start < bins:
        edges.append((start, bins))
    return edges


def turned(x, cos, sin):
    a, b = x.chunk(2, dim=-1)
    return torch.cat((a * cos - b * sin, a * sin + b * cos), dim=-1)


class TimeAttention(nn.Module):
    def __init__(self):
        super().__init__()
        self.qkv = nn.Linear(WIDTH, 3 * WIDTH)
        self.proj = nn.Linear(WIDTH, WIDTH)

    def forward(self, x):
        batch, frames, _ = x.shape
        q, k, v = self.qkv(x).view(batch, frames, 3, HEADS, -1).permute(2, 0, 3, 1, 4).unbind(0)
        half = q.shape[-1] // 2
        angles = torch.outer(torch.arange(frames, device=x.device, dtype=torch.float32), 10000.0 ** (-torch.arange(0, half, device=x.device, dtype=torch.float32) / half))
        cos, sin = angles.cos().to(q.dtype), angles.sin().to(q.dtype)
        out = F.scaled_dot_product_attention(turned(q, cos, sin), turned(k, cos, sin), v)
        # Without what each token says about itself.
        o, w = out.float(), v.float()
        out = (o - (o * w).sum(-1, keepdim=True) / (w * w).sum(-1, keepdim=True).clamp_min(1e-6) * w).to(out.dtype)
        return self.proj(out.transpose(1, 2).reshape(batch, frames, WIDTH))


class TimeBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm1, self.attn, self.norm2 = nn.LayerNorm(WIDTH), TimeAttention(), nn.LayerNorm(WIDTH)
        self.ffn = nn.Sequential(nn.Linear(WIDTH, 4 * WIDTH), nn.GELU(), nn.Identity(), nn.Linear(4 * WIDTH, WIDTH))

    def forward(self, x):
        x = x + self.attn(self.norm1(x))
        return x + self.ffn(self.norm2(x))


class BandBlock(nn.Module):
    def __init__(self):
        super().__init__()
        self.self_attn = nn.MultiheadAttention(WIDTH, HEADS, batch_first=True)
        self.linear1, self.linear2 = nn.Linear(WIDTH, 4 * WIDTH), nn.Linear(4 * WIDTH, WIDTH)
        self.norm1, self.norm2 = nn.LayerNorm(WIDTH), nn.LayerNorm(WIDTH)

    def forward(self, x):
        batch, bands, _ = x.shape
        q, k, v = F.linear(self.norm1(x), self.self_attn.in_proj_weight, self.self_attn.in_proj_bias).view(batch, bands, 3, HEADS, -1).permute(2, 0, 3, 1, 4).unbind(0)
        x = x + self.self_attn.out_proj(F.scaled_dot_product_attention(q, k, v).transpose(1, 2).reshape(batch, bands, WIDTH))
        return x + self.linear2(F.gelu(self.linear1(self.norm2(x))))


class DualPathAttention(nn.Module):
    def __init__(self):
        super().__init__()
        self.time_transformer, self.band_transformer = TimeBlock(), BandBlock()

    def forward(self, x):
        batch, bands, frames, _ = x.shape
        x = self.time_transformer(x.reshape(batch * bands, frames, WIDTH)).view(batch, bands, frames, WIDTH).transpose(1, 2)
        x = self.band_transformer(x.reshape(batch * frames, bands, WIDTH))
        return x.view(batch, frames, bands, WIDTH).transpose(1, 2)


class Mamba(nn.Module):
    def __init__(self):
        super().__init__()
        inner = 2 * WIDTH
        self.rank = math.ceil(WIDTH / 16)
        self.in_proj = nn.Linear(WIDTH, 2 * inner, bias=False)
        self.conv1d = nn.Conv1d(inner, inner, 4, groups=inner, padding=3)
        self.x_proj = nn.Linear(inner, self.rank + 2 * STATES, bias=False)
        self.dt_proj = nn.Linear(self.rank, inner)
        self.A_log = nn.Parameter(torch.zeros(inner, STATES))
        self.D = nn.Parameter(torch.ones(inner))
        self.out_proj = nn.Linear(inner, WIDTH, bias=False)

    def forward(self, x, backwards):
        frames = x.shape[1]
        u, z = self.in_proj(x).chunk(2, dim=-1)
        weight = self.conv1d.weight[:, 0].float()
        padded = F.pad(u.float(), (0, 0, 0, 3) if backwards else (0, 0, 3, 0))
        mixed = self.conv1d.bias.float()
        for shift in range(4):
            start = 3 - shift if backwards else shift
            mixed = mixed + padded[:, start:start + frames] * weight[:, shift]
        u = F.silu(mixed).to(z.dtype)
        dt, b, c = torch.split(self.x_proj(u), [self.rank, STATES, STATES], dim=-1)
        delta = F.softplus(F.linear(dt, self.dt_proj.weight).float() + self.dt_proj.bias.float())
        return self.out_proj(selective_scan(u, delta, -torch.exp(self.A_log.float()), b, c, self.D.float(), z, backwards).to(z.dtype))


class BothWays(nn.Module):
    def __init__(self):
        super().__init__()
        self.forward_blocks, self.backward_blocks = Mamba(), Mamba()
        self.output_proj, self.norm = nn.Linear(2 * WIDTH, WIDTH), nn.LayerNorm(WIDTH)

    def forward(self, x):
        return self.norm(self.output_proj(torch.cat((self.forward_blocks(x, False) + x, self.backward_blocks(x, True) + x), dim=-1)))


class DualPathMamba(nn.Module):
    def __init__(self):
        super().__init__()
        self.time_mamba, self.freq_mamba = BothWays(), BothWays()

    def forward(self, x):
        batch, bands, frames, _ = x.shape
        x = x.reshape(batch * bands, frames, WIDTH)
        x = (x + self.time_mamba(x)).view(batch, bands, frames, WIDTH).transpose(1, 2).reshape(batch * frames, bands, WIDTH)
        x = x + self.freq_mamba(x)
        return x.view(batch, frames, bands, WIDTH).transpose(1, 2).contiguous()


class Decoder(nn.Module):
    def __init__(self, edges):
        super().__init__()
        self.edges = edges
        self.condition = nn.Linear(2, 2 * WIDTH)
        self.heads = nn.ModuleList(nn.Sequential(nn.LayerNorm(WIDTH), nn.Linear(WIDTH, WIDTH), nn.GELU(), nn.Linear(WIDTH, 4 * (end - start))) for start, end in edges)

    def forward(self, x):
        scale, shift = self.condition(torch.tensor([1.0, 0.0], device=x.device)).chunk(2, dim=-1)
        x = x * (1 + scale) + shift
        batch, _, frames, _ = x.shape
        return torch.cat([head(x[:, i]).float().reshape(batch, frames, -1, 4) for i, head in enumerate(self.heads)], dim=2).permute(0, 2, 1, 3)


class Network(nn.Module):
    def __init__(self):
        super().__init__()
        self.edges = band_edges()
        self.encoders = nn.ModuleList(nn.Sequential(nn.LayerNorm(2 * (end - start)), nn.Linear(2 * (end - start), WIDTH)) for start, end in self.edges)
        self.band_embedding = nn.Parameter(torch.zeros(len(self.edges), WIDTH))
        self.policy_embedding = nn.Embedding(2, WIDTH)
        self.blocks = nn.ModuleList(DualPathMamba() if i % 2 else DualPathAttention() for i in range(BLOCKS))
        self.denoise_decoder = Decoder(self.edges)

    def forward(self, audio, window):
        """The voices in [batch, samples]."""
        spectrum = torch.stft(audio, WINDOW, HOP, window=window, return_complex=True)
        parts = torch.view_as_real(spectrum).permute(0, 2, 1, 3)
        with torch.autocast("cuda", dtype=torch.bfloat16):
            x = torch.stack([encoder(parts[:, :, start:end].flatten(2)) for (start, end), encoder in zip(self.edges, self.encoders)], dim=1)
            x = x + self.band_embedding[None, :, None] + self.policy_embedding.weight[EVERY_VOICE]
            for block in self.blocks:
                x = block(x)
            raw = self.denoise_decoder(x)
        more = torch.tanh(raw[..., 2:])
        more = more / torch.linalg.vector_norm(more, dim=-1, keepdim=True).clamp(min=1) * (0.5 * spectrum.abs()[..., None])
        change = spectrum * torch.view_as_complex((2 * torch.tanh(raw[..., :2])).contiguous()) + torch.view_as_complex(more.contiguous())
        return audio + torch.istft(change, WINDOW, HOP, window=window, length=audio.shape[-1])


class Voices:
    def __init__(self, path):
        with torch.device("meta"):
            self.network = Network()
        with safe_open(path, "pt") as file:
            self.network.load_state_dict({name: file.get_tensor(name).to("cuda") for name in self.network.state_dict()}, assign=True)
        self.network.eval().requires_grad_(False)
        self.window = torch.hann_window(WINDOW, device="cuda")

    @torch.inference_mode()
    def of(self, audio):
        """The voices in a sound of any length: float32 [samples] at 48 kHz, on the card."""
        length = len(audio)
        if length <= CHUNK:
            return self.network(audio[None], self.window)[0]
        out, whole = torch.zeros_like(audio), torch.zeros_like(audio)
        starts = [*range(0, length - CHUNK, CHUNK - OVERLAP), length - CHUNK]
        rise = torch.linspace(0, 1, OVERLAP, device="cuda")
        for index, start in enumerate(starts):
            weight = torch.ones(CHUNK, device="cuda")
            if index > 0:
                shared = starts[index - 1] + CHUNK - OVERLAP - start
                weight[:shared] = 0
                weight[shared:shared + OVERLAP] = rise
            if index + 1 < len(starts):
                weight[-OVERLAP:] = rise.flip(0)
            out[start:start + CHUNK] += self.network(audio[None, start:start + CHUNK], self.window)[0] * weight
            whole[start:start + CHUNK] += weight
        return out / whole.clamp(min=1e-6)
