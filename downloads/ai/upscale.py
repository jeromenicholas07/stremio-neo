"""Makes a clean film larger, up to 4K: NVIDIA's Video Super Resolution, picture by picture.

Edges and fine lines get sharper than plain enlarging leaves them, and it stays close to the
film. For a film in 1080p its mode for good sources is used: what the others do against the
traces of strong compression takes grain and skin along. A smaller one has more of those than
grain, and its edges are steps: there the usual mode came closer to the real film.

Pictures go in and come out with 10 bits a color. Its usual way keeps 8 and cuts off the
rest: a night sky gets bands, and everything a touch darker.
"""

import sys

import torch


MUCH = 2.5  # times as large: from there on the usual mode
OPAQUE = -(1 << 30)  # the two bits above the three colors


def packed(x):
    """1,3,h,w from 0 to 1 as one number a pixel: red in the lowest 10 bits, then green and blue."""
    red, green, blue = x[0].mul(1023).round_().to(torch.int32)
    return (red | green << 10 | blue << 20 | OPAQUE).view(torch.uint32)


def unpacked(pixels):
    pixels = pixels.view(torch.int32)
    return torch.stack([pixels >> place & 1023 for place in (0, 10, 20)])[None].float().div_(1023)


class Upscaler:
    """`folder`: where unwrap.py put it. `height`, `width`: what it makes of every picture,
    `times` as large as that comes in."""

    def __init__(self, folder, height, width, times):
        sys.path.insert(0, folder)
        from nvvfx import VideoSuperRes

        level = VideoSuperRes.QualityLevel
        self.effect = VideoSuperRes(quality=level.HIGH if times > MUCH else level.HIGHBITRATE_ULTRA, image_encoding=VideoSuperRes.ImageEncoding.RGB10A2)
        self.effect.output_width, self.effect.output_height = width, height
        self.effect.load()

    def __call__(self, x):
        """1,3,h,w from 0 to 1, on the card; the same comes back, larger."""
        # What comes back lies in its own memory, where the next picture goes, too: `unpacked` copies it.
        return unpacked(torch.from_dlpack(self.effect.run(packed(x)).image))
