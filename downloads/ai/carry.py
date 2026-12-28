"""Detail drawn in one frame, carried along the motion to the frames around it.

The motion comes from the copy itself: found on the processor (OpenCV's DIS) at half the
size, there and back, from a frame to the drawn ones before and after it. Everything else
happens on the card. Where the copy can't be followed (too fast, just come into view),
the copy's own picture stays: a few in a hundred of all, in moving parts.
"""

import threading
from concurrent.futures import ThreadPoolExecutor

import torch
import torch.nn.functional as F

from picture import blur, luma

FINE = ((0, 1.2), (1.2, 2.6))  # two sizes of detail, whose strength is kept
TOLD_APART = 9  # of 255: more of a difference than this, and it isn't the same spot


def soft(x, sigma):
    """A wide blur, worked out at a quarter of the size."""
    small = F.avg_pool2d(x, 4, ceil_mode=True, count_include_pad=False)
    return F.interpolate(blur_all(small, sigma / 4), size=x.shape[-2:], mode="bilinear", align_corners=False)


def blur_all(x, sigma):
    b, c, h, w = x.shape
    return blur(x.reshape(b * c, 1, h, w), sigma).view(b, c, h, w)


def details(x):
    return [(x if low == 0 else blur_all(x, low)) - blur_all(x, high) for low, high in FINE]


def strengths(x):
    return torch.cat([soft(luma(part) ** 2, 12) for part in details(x)], 1)


def own_color(drawn, copy):
    """The AI drifts in color, most of all in fast scenes: broadly, color and light are the copy's."""
    off = copy - drawn
    light = luma(off)
    broad = F.avg_pool2d(light, 16, ceil_mode=True, count_include_pad=False)
    broad = F.interpolate(blur_all(broad, 2.5), size=light.shape[-2:], mode="bilinear", align_corners=False)
    return (drawn + soft(off - light, 12) + broad).clamp(0, 255)


class Motion:
    """Finds where every spot of one frame is in another, on several cores at once."""

    def __init__(self, threads):
        import cv2

        cv2.setNumThreads(1)
        self.cv2 = cv2
        self.own = threading.local()
        self.pool = ThreadPoolExecutor(threads)

    @staticmethod
    def small(frame):
        """uint8 [3, H, W] on the card -> what motion is looked for in, on the processor."""
        half = F.interpolate(luma(frame.unsqueeze(0).float()), scale_factor=0.5, mode="area")
        return blur(half, 1.0).round_().clamp_(0, 255).to(torch.uint8)[0, 0].cpu().numpy()

    def _find(self, here, there):
        if not hasattr(self.own, "dis"):
            create = getattr(self.cv2, "DISOpticalFlow_create", None) or self.cv2.DISOpticalFlow.create
            self.own.dis = create(self.cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
        return self.own.dis.calc(here, there, None)

    def between(self, here, there):
        """Both ways, when it is ready."""
        return self.pool.submit(lambda: (self._find(here, there), self._find(there, here)))

    def close(self):
        self.pool.shutdown(wait=False, cancel_futures=True)


class Carrier:
    def __init__(self, height, width):
        self.size = (height, width)
        down, across = torch.meshgrid(torch.arange(height, device="cuda", dtype=torch.float32), torch.arange(width, device="cuda", dtype=torch.float32), indexing="ij")
        self.down, self.across = down, across

    def _flow(self, found):
        flow = torch.from_numpy(found).cuda().permute(2, 0, 1).unsqueeze(0)
        return F.interpolate(flow, size=self.size, mode="bilinear", align_corners=False) * 2

    def _moved(self, x, flow, mode="bilinear"):
        height, width = self.size
        grid = torch.stack([(self.across + flow[0, 0]) * 2 / (width - 1) - 1, (self.down + flow[0, 1]) * 2 / (height - 1) - 1], -1)
        return F.grid_sample(x, grid.unsqueeze(0), mode=mode, padding_mode="border", align_corners=True)

    def _follows(self, copy, other, there, back):
        """How sure it is, from 0 to 1, that a spot of `copy` is the one found in `other`; and `other`, moved."""
        moved = self._moved(other, there)
        off = blur((blur_all(moved, 2.5) - blur_all(copy, 2.5)).abs().amax(1, True), 3.0)
        loop = ((there + self._moved(back, there)) ** 2).sum(1, True).sqrt()
        allowed = 1.5 + 0.05 * (there ** 2).sum(1, True).sqrt()
        return torch.exp(-(off / TOLD_APART) ** 2) * torch.exp(-(blur(loop, 2.0) / (2 * allowed)) ** 2), moved

    def lost(self, copy, sides):
        """How much of a frame couldn't be carried, 0 to 1. `sides`: (the copy at a drawn frame, how near, motion)."""
        best = max(near for _, near, _ in sides)
        sure = [self._follows(copy, other, *map(self._flow, motion))[0] * near for other, near, motion in sides]
        return float(1 - self._trust(torch.stack(sure), best).mean())

    @staticmethod
    def _trust(sure, best):
        return ((sure.amax(0) / best - 0.25) / 0.35).clamp(0, 1)

    def frame(self, copy, sides):
        """`copy`: the frame as the copy has it. `sides`: for the drawn frames before and after it
        (drawn, copy there, strength of its details, how near from 0 to 1, motion). All from 0 to 255."""
        sure, moved, strong = [], [], []
        for drawn, other, detail, near, motion in sides:
            there, back = map(self._flow, motion)
            follows, there_copy = self._follows(copy, other, there, back)
            sure.append(follows * near + 1e-6)
            moved.append(self._moved(drawn, there, "bicubic") + soft(copy - there_copy, 12))
            strong.append(self._moved(detail, there))
        sure = torch.stack(sure)
        trust = blur(self._trust(sure, max(side[3] for side in sides)), 2.0)
        share = sure ** 3
        share = share / share.sum(0)
        x, want = (share * torch.stack(moved)).sum(0), (share * torch.stack(strong)).sum(0)
        # Made of two, fine detail gets weaker: it gets back what each of them had.
        for index, (low, high) in enumerate(FINE):
            part = (x if low == 0 else blur_all(x, low)) - blur_all(x, high)
            x = x + part * (((want[:, index:index + 1] + 0.05) / (soft(luma(part) ** 2, 12) + 0.05)).clamp(1, 3).sqrt() - 1)
        return x * trust + copy * (1 - trust)
