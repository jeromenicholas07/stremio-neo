# Copyright 2024-2025 The Alibaba Wan Team Authors. All rights reserved.
# Modified for VOVR. Upstream portions remain licensed under Apache-2.0.
# Modified for Neo: only what one step of the distilled model needs, one chunk at a time;
# the positions in single precision and worked out once; the time embedding, the same at
# every step, kept instead of repeated for every token; PyTorch's own attention; and the
# same block once more with its products in 8 bits (`SwiftBlock`).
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
from torch.nn.attention import SDPBackend, sdpa_kernel

import kernels

DIM, HEADS, INNER, LAYERS = 1536, 12, 8960, 30
CHUNK = 2  # latent frames done together
HISTORY = 2  # latent frames before them that are seen
# The quickest way PyTorch has isn't in its version for Windows, and of the others it takes
# the slower one by itself: NVIDIA's own is more than twice as fast.
WAYS = [SDPBackend.CUDNN_ATTENTION, SDPBackend.EFFICIENT_ATTENTION, SDPBackend.MATH]


def attention(q, k, v):
    q, k, v = (x.transpose(1, 2).to(torch.bfloat16) for x in (q, k, v))
    if kernels.in_eight():
        with sdpa_kernel(WAYS, set_priority=True):
            return F.scaled_dot_product_attention(q, k, v).transpose(1, 2).contiguous()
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


class SwiftBlock:
    """What `Block` does, in half the time (kernels/eight.py)."""

    def __init__(self, block, e):
        """`e`: the time embedding, which is the same at every step."""
        self.do = kernels.in_eight()
        shift, scale, gate, shift_ffn, scale_ffn, self.gate_ffn = (x.clone() for x in (block.modulation.data.float() + e.float())[0])
        self.in_self, self.gate, self.in_ffn = (shift, 1 + scale), gate, (shift_ffn, 1 + scale_ffn)
        self.in_cross = block.norm3.bias.data.float(), block.norm3.weight.data.float()
        self.whole = torch.ones(DIM, device=e.device)
        (self.q, self.k, self.v, self.o), self.norms = self._parts(block.self_attn)
        (self.cross_q, self.cross_k, self.cross_v, self.cross_o), self.cross_norms = self._parts(block.cross_attn)
        self.up, self.down = self.do.Matrix.of(block.ffn[0]), self.do.Matrix.of(block.ffn[2])

    def _parts(self, layer):
        return [self.do.Matrix.of(getattr(layer, name)) for name in "qkvo"], [layer.norm_q.weight.data.float(), layer.norm_k.weight.data.float()]

    @staticmethod
    def _heads(x):
        return x.unflatten(-1, (HEADS, -1)).unsqueeze(0)

    def _room(self, cache, tokens, frame_tokens, device):
        """Where this chunk's keys and values go, and what of them is seen. There are two
        halves, written in turn: the chunk and the one before lie next to each other, in
        whatever order, and nothing is ever copied."""
        half = HISTORY * frame_tokens
        if not cache:
            cache.update(k=torch.empty(2 * half, DIM, device=device, dtype=torch.bfloat16), v=torch.empty(2 * half, DIM, device=device, dtype=torch.bfloat16), turn=0)
            mine = seen = slice(0, tokens)
        elif cache["turn"] % 2:
            mine, seen = slice(half, half + tokens), slice(0, half + tokens)
        else:
            mine, seen = slice(half - tokens, half), slice(half - tokens, 2 * half)
        cache["turn"] += 1
        return mine, seen

    def __call__(self, x, places, context, cache, frame_tokens):
        """`x`: [tokens, DIM] in 32 bits, changed in place. `context`: what is seen in the copy, ready."""
        do, tokens = self.do, len(x)
        mine, seen = self._room(cache, tokens, frame_tokens, x.device)
        turned = {"places": places, "tokens": tokens, "half": DIM // HEADS // 2}
        y, s = do.ready(x, *self.in_self)
        q = do.finished(self.q(y), s, self.q, norm=self.norms[0], **turned)
        do.finished(self.k(y), s, self.k, cache["k"][mine], self.norms[1], **turned)
        do.finished(self.v(y), s, self.v, cache["v"][mine])
        y, s = do.ready(attention(*map(self._heads, (q, cache["k"][seen], cache["v"][seen]))).view(tokens, DIM))
        do.added(x, self.o(y), s, self.o, self.gate)

        y, s = do.ready(x, *self.in_cross)
        q = do.finished(self.cross_q(y), s, self.cross_q, norm=self.cross_norms[0])
        k = do.finished(self.cross_k(context[0]), context[1], self.cross_k, norm=self.cross_norms[1])
        v = do.finished(self.cross_v(context[0]), context[1], self.cross_v)
        y, s = do.ready(attention(*map(self._heads, (q, k, v))).view(tokens, DIM))
        do.added(x, self.cross_o(y), s, self.cross_o, self.whole)

        y, s = do.ready(x, *self.in_ffn)
        y, s = do.bent(self.up(y), s, self.up)
        do.added(x, self.down(y), s, self.down, self.gate_ffn)


assert HISTORY == CHUNK  # for the two halves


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
        self.swift = []
        if kernels.in_eight():
            for index, block in enumerate(self.blocks):
                self.swift.append(SwiftBlock(block, self.e0))
                self.blocks[index] = nn.Identity()  # its weights go before the next one's are turned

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
            if self.swift:
                rows, places, context = x[0].float().contiguous(), [part[0, :, 0] for part in places], kernels.in_eight().ready(context[0])
                for block, kept in zip(self.swift, cache):
                    block(rows, places, context, kept, h * w)
                x = rows[None]
            else:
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
