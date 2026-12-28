# TAE-bi of VOVR, MIT License, Copyright (c) 2026 VOVR Authors; from TAEHV, MIT License,
# Copyright (c) 2025 Ollin Boer Bohan. The copy's part in the decoder follows FastVR
# (Apache License 2.0). Modified for Neo: only the encoder and the decoder that are used,
# and only frame by frame.
"""Pictures to latents and back, a frame at a time.

One latent frame stands for the first picture, each one after that for four. Pictures
are [B, 3, H, W] from 0 to 1, latents [B, 16, H/8, W/8].
"""

import torch
import torch.nn as nn

LEAD = 3  # the first picture is seen this many times more


def conv(n_in, n_out, **kwargs):
    return nn.Conv2d(n_in, n_out, 3, padding=1, **kwargs)


class Memory(nn.Module):
    """Sees the frame before, and with `future` the one after it, too."""

    def __init__(self, n, future=False):
        super().__init__()
        self.future = future
        k = 3 if future else 2
        self.conv = nn.Sequential(conv(n * k, n), nn.ReLU(inplace=True), conv(n, n), nn.ReLU(inplace=True), conv(n, n))

    def forward(self, *frames):
        return torch.relu(self.conv(torch.cat(frames, 1)) + frames[0])


class WideMemory(nn.Module):
    def __init__(self, n, future=False):
        super().__init__()
        self.future = future
        k = 3 if future else 2
        self.conv = nn.Sequential(
            nn.Conv2d(n * k, n * k, 7, padding=3, groups=n * k, bias=False), nn.Conv2d(n * k, n * 4, 1), nn.ReLU(inplace=True), nn.Conv2d(n * 4, n, 1, bias=False))

    def forward(self, *frames):
        return self.conv(torch.cat(frames, 1)) + frames[0]


class Fewer(nn.Module):
    def __init__(self, n, stride):
        super().__init__()
        self.stride = stride
        self.conv = nn.Conv2d(n * stride, n, 1, bias=False)


class More(nn.Module):
    def __init__(self, n, stride):
        super().__init__()
        self.stride = stride
        self.conv = nn.Conv2d(n, n * stride, 1, bias=False)


class Stream:
    """A row of layers fed frame by frame; frames come out as soon as they can."""

    def __init__(self, layers, special=None):
        self.layers = list(layers)
        self.special = special or {}
        self.past, self.waiting = {}, {}

    def _through(self, start, frames):
        for index in range(start, len(self.layers)):
            if not frames:
                break
            frames = [out for frame in frames for out in self._step(index, frame)]
        return frames

    def _step(self, index, x):
        layer = self.layers[index]
        if index in self.special:
            return [self.special[index](x)]
        if isinstance(layer, (Memory, WideMemory)):
            if not layer.future:
                before = self.past.get(index)
                self.past[index] = x
                return [layer(x, torch.zeros_like(x) if before is None else before)]
            if index not in self.waiting:
                self.waiting[index] = x
                return []
            return [self._with_next(index, x)]
        if isinstance(layer, Fewer):
            kept = self.waiting.setdefault(index, [])
            kept.append(x)
            if len(kept) < layer.stride:
                return []
            self.waiting[index] = []
            return [layer.conv(torch.cat(kept, 1))]
        if isinstance(layer, More):
            return list(layer.conv(x).chunk(layer.stride, 1))
        return [layer(x)]

    def _with_next(self, index, after):
        x, before = self.waiting[index], self.past.get(index)
        self.past[index], self.waiting[index] = x, after
        return self.layers[index](x, torch.zeros_like(x) if before is None else before, after)

    def push(self, x):
        return self._through(0, [x])

    def finish(self):
        out = []
        for index, layer in enumerate(self.layers):
            if getattr(layer, "future", False) and index in self.waiting:
                last = self._with_next(index, torch.zeros_like(self.waiting[index]))
                out += self._through(index + 1, [last])
        return out


class Encoder(nn.Module):
    def __init__(self, future=(False,) * 9):
        super().__init__()
        layers = [conv(3, 64), nn.ReLU(inplace=True)]
        for stage, stride in enumerate((2, 2, 1)):
            layers += [Fewer(64, stride), conv(64, 64, stride=2, bias=False), *(Memory(64, future[3 * stage + i]) for i in range(3))]
        self.encoder = nn.Sequential(*layers, conv(64, 16))
        self.register_buffer("latent_mean", torch.zeros(16))
        self.register_buffer("latent_std", torch.ones(16))

    def forward(self, pictures):
        """Yields the latents of 4n + 1 pictures."""
        stream = Stream(self.encoder)
        for index, picture in enumerate(pictures):
            for _ in range(1 + LEAD if index == 0 else 1):
                for out in stream.push(picture):
                    yield self._raw(out)
        for out in stream.finish():
            yield self._raw(out)

    def _raw(self, x):
        return x * self.latent_std[:, None, None] + self.latent_mean[:, None, None]


# Where the copy itself comes in once more: layer -> (pictures at each step, how far folded).
COPY = {0: (4, 8), 4: (4, 8), 11: (4, 4), 18: (2, 2), 22: (1, 1)}


class Decoder(nn.Module):
    def __init__(self, future):
        super().__init__()
        size = [512, 256, 128, 64]
        layers = [nn.Conv2d(16, size[0], 1, bias=False)]
        for stage, stride in enumerate((1, 2, 2)):
            n = size[stage]
            layers += [*(WideMemory(n, future[3 * stage + i]) for i in range(3)), conv(n, size[stage + 1] * 4), nn.ReLU(inplace=True), nn.PixelShuffle(2), More(size[stage + 1], stride)]
        self.decoder = nn.Sequential(*layers, conv(size[3], 3))
        self.cond = nn.ModuleDict()
        for index, (count, fold) in COPY.items():
            layer = self.decoder[index]
            self.cond[str(index)] = nn.Conv2d(3 * count * fold * fold, layer.out_channels, layer.kernel_size, padding=layer.padding, bias=False)
        self.register_buffer("latent_mean", torch.zeros(16))
        self.register_buffer("latent_std", torch.ones(16))

    def forward(self, latents, copy):
        """Yields 4n - 3 pictures for n latents. `copy(i)`: picture i of the copy; it may be asked for ones after the last."""
        steps = dict.fromkeys(COPY, 0)

        def with_copy(index):
            count, fold = COPY[index]

            def layer(x):
                first = steps[index] * count
                steps[index] += 1
                frames = torch.stack([copy(max(first + i - LEAD, 0)) for i in range(count)], 1)
                b, t, c, h, w = frames.shape
                folded = frames.reshape(b, t, c, h // fold, fold, w // fold, fold).permute(0, 2, 1, 4, 6, 3, 5).reshape(b, c * t * fold * fold, h // fold, w // fold)
                return self.decoder[index](x) + self.cond[str(index)](folded)

            return layer

        stream = Stream(self.decoder, {index: with_copy(index) for index in COPY})
        made = 0
        for latent in latents:
            for picture in stream.push((latent - self.latent_mean[:, None, None]) / self.latent_std[:, None, None]):
                made += 1
                if made > LEAD:
                    yield picture.clamp(0, 1)
        for picture in stream.finish():
            made += 1
            if made > LEAD:
                yield picture.clamp(0, 1)
