# Copyright 2024-2025 The Alibaba Wan Team Authors. All rights reserved.
# Modified for VOVR. Upstream portions remain licensed under Apache-2.0.
# Modified for Neo: only what one step of the distilled model needs, one chunk at a time;
# the positions in single precision and worked out once; the time embedding, the same at
# every step, kept instead of repeated for every token; PyTorch's own attention.
"""The model that redraws: a transformer over the latents of a tile.

In : the copy's latents and noise, side by side  [B, 32, F, H, W]
     what DINOv2 sees in the copy                [B, tokens, 768]
Out: the way from the noise to the finished picture [B, 16, F, H, W]

A chunk of F latent frames sees itself and the `HISTORY` latent frames before it, whose
keys and values are in `cache`.
"""

import math

import torch
import torch.nn as nn
import torch.nn.functional as F

DIM, HEADS, INNER, LAYERS = 1536, 12, 8960, 30
CHUNK = 2  # latent frames done together
HISTORY = 2  # latent frames before them that are seen


def attention(q, k, v):
    q, k, v = (x.transpose(1, 2).to(torch.bfloat16) for x in (q, k, v))
    return F.scaled_dot_product_attention(q, k, v).transpose(1, 2).contiguous()


class Places:
    """Rotary positions of a grid of tokens: in time, down and across."""

    def __init__(self, device):
        size = DIM // HEADS
        across = 2 * (size // 6)
        self.parts = [self._angles(part).to(device) for part in (size - 2 * across, across, across)]
        self.known = {}

    @staticmethod
    def _angles(size):
        return torch.outer(torch.arange(1024, dtype=torch.float64), 1.0 / torch.pow(10000, torch.arange(0, size, 2, dtype=torch.float64) / size))

    def of(self, grid, first):
        key = (*grid, first)
        if key not in self.known:
            if len(self.known) > 48:
                self.known.clear()
            f, h, w = grid
            time, down, across = self.parts
            angles = torch.cat([
                time[first:first + f].view(f, 1, 1, -1).expand(f, h, w, -1),
                down[:h].view(1, h, 1, -1).expand(f, h, w, -1),
                across[:w].view(1, 1, w, -1).expand(f, h, w, -1),
            ], dim=-1).reshape(1, f * h * w, 1, -1)
            self.known[key] = angles.cos().float(), angles.sin().float()
        return self.known[key]


def turn(x, places):
    cos, sin = places
    a, b = x.float().unflatten(-1, (-1, 2)).unbind(-1)
    return torch.stack((a * cos - b * sin, a * sin + b * cos), -1).flatten(3)


class RMSNorm(nn.Module):
    def __init__(self, dim, eps=1e-6):
        super().__init__()
        self.eps = eps
        self.weight = nn.Parameter(torch.ones(dim))

    def forward(self, x):
        y = x.float()
        return (y * torch.rsqrt(y.pow(2).mean(dim=-1, keepdim=True) + self.eps)).type_as(x) * self.weight


class LayerNorm(nn.LayerNorm):
    def __init__(self, dim, eps=1e-6, elementwise_affine=False):
        super().__init__(dim, elementwise_affine=elementwise_affine, eps=eps)

    def forward(self, x):
        return super().forward(x.float()).type_as(x)


class SelfAttention(nn.Module):
    def __init__(self):
        super().__init__()
        self.q, self.k, self.v, self.o = (nn.Linear(DIM, DIM) for _ in range(4))
        self.norm_q, self.norm_k = RMSNorm(DIM), RMSNorm(DIM)

    def split(self, x):
        return x.unflatten(-1, (HEADS, -1))

    def forward(self, x, places, cache, frame_tokens):
        v = self.split(self.v(x))
        q = turn(self.split(self.norm_q(self.q(x))), places).type_as(v)
        k = turn(self.split(self.norm_k(self.k(x))), places).type_as(v)
        if cache:
            k, v = torch.cat([cache["k"], k], dim=1), torch.cat([cache["v"], v], dim=1)
        kept = HISTORY * frame_tokens
        # A copy: a part of the whole would keep all of it in memory.
        cache["k"], cache["v"] = k[:, -kept:].clone(), v[:, -kept:].clone()
        return self.o(attention(q, k, v).flatten(2))


class CrossAttention(SelfAttention):
    def forward(self, x, context):
        q = self.split(self.norm_q(self.q(x)))
        k = self.split(self.norm_k(self.k(context)))
        return self.o(attention(q, k, self.split(self.v(context))).flatten(2))


class Block(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm1 = LayerNorm(DIM)
        self.self_attn = SelfAttention()
        self.norm3 = LayerNorm(DIM, elementwise_affine=True)
        self.cross_attn = CrossAttention()
        self.norm2 = LayerNorm(DIM)
        self.ffn = nn.Sequential(nn.Linear(DIM, INNER), nn.GELU(approximate="tanh"), nn.Linear(INNER, DIM))
        self.modulation = nn.Parameter(torch.zeros(1, 6, DIM))

    def forward(self, x, e, places, context, cache, frame_tokens):
        e = (self.modulation + e).chunk(6, dim=1)
        x = x + self.self_attn(self.norm1(x).float() * (1 + e[1]) + e[0], places, cache, frame_tokens).float() * e[2]
        x = x + self.cross_attn(self.norm3(x), context)
        return x + self.ffn(self.norm2(x).float() * (1 + e[4]) + e[3]).float() * e[5]


class Head(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm = LayerNorm(DIM)
        self.head = nn.Linear(DIM, 4 * 16)
        self.modulation = nn.Parameter(torch.zeros(1, 2, DIM))

    def forward(self, x, e):
        e = (self.modulation + e).chunk(2, dim=1)
        with torch.autocast("cuda", dtype=torch.float32):
            return self.head(self.norm(x) * (1 + e[1]) + e[0])


class Seen(nn.Module):
    def __init__(self):
        super().__init__()
        self.proj = nn.Sequential(nn.LayerNorm(768), nn.Linear(768, 768), nn.GELU(), nn.Linear(768, DIM), nn.LayerNorm(DIM))

    def forward(self, x):
        return self.proj(x)


class Redrawer(nn.Module):
    def __init__(self):
        super().__init__()
        self.patch_embedding = nn.Conv3d(32, DIM, kernel_size=(1, 2, 2), stride=(1, 2, 2))
        self.time_embedding = nn.Sequential(nn.Linear(256, DIM), nn.SiLU(), nn.Linear(DIM, DIM))
        self.time_projection = nn.Sequential(nn.SiLU(), nn.Linear(DIM, DIM * 6))
        self.blocks = nn.ModuleList(Block() for _ in range(LAYERS))
        self.head = Head()
        self.img_emb = Seen()

    def prepare(self):
        """Once the weights are in: what is the same at every step."""
        device = self.patch_embedding.weight.device
        self.places = Places(device)
        angle = 1.0 * torch.pow(10000, -torch.arange(128, dtype=torch.float64, device=device) / 128)
        with torch.no_grad():
            self.e = self.time_embedding(torch.cat([angle.cos(), angle.sin()])[None].float())
            self.e0 = self.time_projection(self.e).view(1, 6, DIM)

    def new_cache(self):
        return [{} for _ in self.blocks]

    def forward(self, x, seen, cache, first):
        """`first`: the latent frame this chunk begins with."""
        with torch.autocast("cuda", dtype=torch.bfloat16):
            x = self.patch_embedding(x)
            f, h, w = x.shape[2:]
            x = x.flatten(2).transpose(1, 2)
            places = self.places.of((f, h, w), first)
            context = self.img_emb(seen)
            for block, kept in zip(self.blocks, cache):
                x = block(x, self.e0, places, context, kept, h * w)
            x = self.head(x, self.e[:, None])
        return torch.einsum("bfhwqrc->bcfhqwr", x.view(-1, f, h, w, 2, 2, 16)).reshape(-1, 16, f, 2 * h, 2 * w).float()


def chunks(latents):
    """(first, end) of every chunk. The very first one is a full one, too."""
    return [(first, min(first + CHUNK, latents)) for first in range(0, latents, CHUNK)]


def seen_from(first):
    return max(0, first - HISTORY)


assert math.prod((2, 2, 16)) == 4 * 16
