"""The AI behind Best and Ultra: invents believable detail where the copy has none.

VOVR (vovr/, see NOTICE.md) redraws a row of pictures in one step. It was made for
squares of 512, so a picture is done in tiles of about that size that fade into each
other, each tile through the whole row before the next one.
"""

import math

import torch
import torch.nn.functional as F

from vovr.codec import Decoder, Encoder
from vovr.dino import Eye
from vovr.dit import Redrawer, chunks, seen_from
from weights import Weights, put

LAP = 32  # tiles share this much at least
STRIP, MARGIN = 640, 64  # what the encoder takes at once, and sees on either side of it
# What the latents are scaled by, from the model's own settings.
MEAN = (1.3068, -0.0326, -0.2221, 0.1064, -0.0892, 0.02, 0.0685, -0.0698, 0.0314, -0.1548, 0.0853, -0.0282, 0.0981, -1.0086, -0.0086, -0.0877)
STD = (4.9462, 1.2425, 2.0584, 1.3359, 1.5224, 1.0824, 1.294, 1.178, 1.5164, 1.8825, 1.4508, 1.0559, 1.2388, 3.7429, 1.2615, 3.0022)
FUTURE = (False,) * 6 + (True,) * 3


class Tiles:
    """Along one side: where each tile begins, and how much of each pixel it gives."""

    def __init__(self, length, most):
        count = 1 if length <= most else math.ceil((length - LAP) / (most - LAP))
        self.size = min(length, math.ceil((length + (count - 1) * LAP) / count / 16) * 16)
        self.starts = [round(i * (length - self.size) / max(count - 1, 1) / 16) * 16 for i in range(count)]
        weights = []
        for index, start in enumerate(self.starts):
            weight = torch.zeros(length)
            weight[start:start + self.size] = 1
            if index > 0:
                lap = self.starts[index - 1] + self.size - start
                weight[start:start + lap] = self._rise(lap)
            if index + 1 < count:
                lap = start + self.size - self.starts[index + 1]
                weight[start + self.size - lap:start + self.size] = self._rise(lap).flip(0)
            weights.append(weight)
        whole = sum(weights)
        self.weights = [(weight / whole)[start:start + self.size] for weight, start in zip(weights, self.starts)]
        coarse = [weight[4::8] for weight in weights]
        self.coarse = [(weight / sum(coarse))[start // 8:(start + self.size) // 8] for weight, start in zip(coarse, self.starts)]

    @staticmethod
    def _rise(length):
        return 0.5 - 0.5 * torch.cos(torch.linspace(0, math.pi, length + 2)[1:-1])


class Detail:
    def __init__(self, path, tile=560):
        """`tile`: the largest side of one, a multiple of 16."""
        self.tile = tile
        with torch.device("meta"):
            self.dit, self.encoder, self.decoder, self.eye = Redrawer(), Encoder(FUTURE), Decoder(FUTURE), Eye()
        file = Weights(path)
        for part in ("dit", "encoder", "decoder", "eye"):
            module = getattr(self, part)
            for name in {name for name, _ in [*module.named_parameters(), *module.named_buffers()]} - {"mean", "std"}:
                put(module, name, file.read(f"{part}.{name}", "cuda"))
        file.close()
        for name, values in (("mean", (0.485, 0.456, 0.406)), ("std", (0.229, 0.224, 0.225))):
            setattr(self.eye, name, torch.tensor(values, device="cuda").view(3, 1, 1))
        for module in (self.dit, self.encoder, self.decoder, self.eye):
            module.eval().requires_grad_(False)
        for module in (self.encoder, self.decoder):
            module.to(memory_format=torch.channels_last)  # a fifth faster
        for module in (self.encoder, self.decoder, self.eye):
            for part in module.modules():  # else autocast turns them anew at every step
                if isinstance(part, (torch.nn.Conv2d, torch.nn.Linear)):
                    part.to(dtype=torch.bfloat16)
        self.dit.prepare()
        self.mean, self.std = (torch.tensor(v, device="cuda").view(1, 16, 1, 1, 1) for v in (MEAN, STD))
        self.tiles = {}

    def _tiles(self, length):
        if length not in self.tiles:
            self.tiles[length] = Tiles(length, self.tile)
        return self.tiles[length]

    def _encoded(self, copy, latents, height, width):
        """The copy's latents, made in upright strips: whole pictures took more memory than all the rest."""
        out = torch.empty((1, 16, latents, height // 8, width // 8), device="cuda")
        for left in range(0, width, STRIP):
            right = min(left + STRIP, width)
            begin, end = max(0, left - MARGIN), min(width, right + MARGIN)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                for index, latent in enumerate(self.encoder(copy(i)[..., begin:end] for i in range(4 * latents - 3))):
                    out[:, :, index, :, left // 8:right // 8] = latent[..., (left - begin) // 8:(right - begin) // 8]
        return out

    @torch.no_grad()
    def draw(self, pictures):
        """`pictures`: a row of them, best 4n + 1, uint8 [3, H, W] on the card. The same ones
        redrawn: uint8 [count, 3, H, W], on the card, too."""
        count, height, width = len(pictures), *pictures[0].shape[1:]
        rows, columns = self._tiles(-(-height // 16) * 16), self._tiles(-(-width // 16) * 16)
        whole = (rows.starts[-1] + rows.size, columns.starts[-1] + columns.size)
        latents = 1 + -(-(count - 1) // 4)

        def copy(index):
            x = pictures[min(index, count - 1)].unsqueeze(0).float() / 255
            return F.pad(x, (0, whole[1] - width, 0, whole[0] - height), mode="reflect")

        seen = (self._encoded(copy, latents, *whole) - self.mean) / self.std
        noise = torch.randn(seen.shape, device="cuda", generator=torch.Generator("cuda").manual_seed(0))

        made = torch.zeros_like(seen)
        places = [(i, j, y, x) for i, y in enumerate(rows.starts) for j, x in enumerate(columns.starts)]
        look = [0] + [4 * k - 3 for k in range(1, latents)]
        for i, j, y, x in places:
            at = (..., slice(y // 8, (y + rows.size) // 8), slice(x // 8, (x + columns.size) // 8))
            eyes = torch.stack([self.eye(copy(index)[..., y:y + rows.size, x:x + columns.size])[0] for index in look])
            weight = rows.coarse[i].cuda()[:, None] * columns.coarse[j].cuda()
            cache = self.dit.new_cache()
            for first, end in chunks(latents):
                start = noise[at][:, :, first:end]
                way = self.dit(torch.cat([seen[at][:, :, first:end], start], 1), eyes[seen_from(first):end].mean(0, keepdim=True), cache, first)
                made[at][:, :, first:end] += (start - way) * weight
            del cache
        del seen, noise
        made = made * self.std + self.mean

        out = torch.zeros((count, 3, *whole), device="cuda", dtype=torch.float16)
        for i, j, y, x in places:
            tile = made[..., y // 8:(y + rows.size) // 8, x // 8:(x + columns.size) // 8]
            weight = (rows.weights[i].cuda()[:, None] * columns.weights[j].cuda()).half()
            with torch.autocast("cuda", dtype=torch.bfloat16):
                drawn = self.decoder((tile[:, :, k] for k in range(latents)), lambda index: copy(index)[..., y:y + rows.size, x:x + columns.size])
                for index, picture in enumerate(drawn):
                    if index < count:
                        out[index, :, y:y + rows.size, x:x + columns.size] += picture[0].half() * weight
        return torch.stack([(picture[:, :height, :width].float() * 255).round_().clamp_(0, 255).to(torch.uint8) for picture in out])
