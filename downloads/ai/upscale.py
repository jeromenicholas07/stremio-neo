"""Makes a clean film larger, up to 4K: NVIDIA's Video Super Resolution, picture by picture.

Edges and fine lines get sharper than plain enlarging leaves them, and it stays close to the
film. Its mode for good sources is used: what the others do against the traces of strong
compression takes grain and skin along.
"""

import sys

import torch


class Upscaler:
    """`folder`: where unwrap.py put it. `height`, `width`: what it makes of every picture."""

    def __init__(self, folder, height, width):
        sys.path.insert(0, folder)
        from nvvfx import VideoSuperRes

        self.effect = VideoSuperRes(quality=VideoSuperRes.QualityLevel.HIGHBITRATE_ULTRA)
        self.effect.output_width, self.effect.output_height = width, height
        self.effect.load()

    def __call__(self, x):
        """1,3,h,w from 0 to 1, on the card; the same comes back, larger."""
        made = torch.from_dlpack(self.effect.run(x[0].contiguous()).image)
        # The memory is its own, and the next picture goes there, too.
        return made.clone()[None]
