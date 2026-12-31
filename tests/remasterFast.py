"""What makes the levels fast, against the plain way: the picture's slowest steps as kernels
(downloads/ai/kernels/colors.py), the AIs' products in 8 bits (kernels/eight.py), and the
frames that are not drawn (downloads/ai/between.py). By hand, with Neo's own Python on a PC with an
NVIDIA card: python tests/remasterFast.py"""

import os
import sys
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "downloads", "ai"))

import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

import between  # noqa: E402
import kernels  # noqa: E402
import picture  # noqa: E402
from relay.quant import quantize_linear  # noqa: E402
from vovr import dit  # noqa: E402

on_the_card = unittest.skipUnless(picture.kernels_here(), "needs an NVIDIA card, and Triton to work")


def scenery(height, width, seed=1):
    """Something of every size, in color, 1,3,h,w from 0 to 1."""
    torch.manual_seed(seed)
    x = 0
    for size, share in ((8, 0.5), (40, 0.25), (160, 0.15), (480, 0.1)):
        x = x + share * F.interpolate(torch.rand(1, 3, max(2, size * height // width), size, device="cuda"), size=(height, width), mode="bicubic", align_corners=False)
    return x.clamp(0, 1)


def both(step):
    """What a step gives with the kernels, and without."""
    with_them, here = step(), picture.kernels_here
    picture.kernels_here = lambda: None
    try:
        return with_them, step()
    finally:
        picture.kernels_here = here


@unittest.skipUnless(kernels.in_eight(), "needs an RTX 40 or 50, and Triton to work")
class InEightBits(unittest.TestCase):
    def off(self, plain, fast):
        self.assertEqual(plain.shape, fast.shape)
        return float((plain.float() - fast.float()).pow(2).mean().sqrt() / plain.float().pow(2).mean().sqrt())

    @torch.no_grad()
    def test_a_block_of_the_drawing_ai(self):
        """A row of five latent frames: a chunk, one that sees it, and a last one of half the length."""
        torch.manual_seed(3)
        block = dit.Block().cuda().to(torch.bfloat16)
        block.modulation.data.normal_(0, 0.3)
        time, frame = torch.randn(1, 6, dit.DIM, device="cuda") * 0.3, 27 * 32
        context = torch.randn(1, 1024, dit.DIM, device="cuda", dtype=torch.bfloat16)
        swift, places, caches = dit.SwiftBlock(block, time), dit.Places("cuda"), ({}, {})
        ready = kernels.in_eight().ready(context[0])
        for first, frames in ((0, 2), (2, 2), (4, 2), (6, 1)):
            x = torch.randn(1, frames * frame, dit.DIM, device="cuda")
            where = places.of((frames, 27, 32), first)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                plain = block(x, time, where, context, caches[0], frame)
                fast = x[0].clone()
                swift(fast, [part[0, :, 0] for part in where], ready, caches[1], frame)
            with self.subTest(first=first):
                # What it adds, by itself. On random numbers 8 bits alone are 5 % off: in a
                # picture most of that cancels out. Anything done wrong is off by far more.
                self.assertLess(self.off(plain[0] - x[0], fast - x[0]), 0.08)

    @torch.no_grad()
    def test_numbers_that_lie_crosswise_in_memory(self):
        do = kernels.in_eight()
        torch.manual_seed(6)
        x = torch.randn(1536, 300, device="cuda").t()
        self.assertFalse(x.is_contiguous())
        for one, other in zip(do.ready(x), do.ready(x.contiguous())):
            self.assertTrue(torch.equal(one, other))
        # Changed in place, it can't be put in order first.
        layer = do.Matrix.of(torch.nn.Linear(1536, 1536, device="cuda"))
        y, s = do.ready(x)
        with self.assertRaises(ValueError):
            do.added(x, layer(y), s, layer, torch.ones(1536, device="cuda"))

    @torch.no_grad()
    def test_the_drawing_ai_as_a_whole(self):
        """Its blocks as they are put together there: what comes in lies crosswise."""
        before, dit.LAYERS = dit.LAYERS, 2
        try:
            torch.manual_seed(7)
            plain = dit.Redrawer().cuda()
            for block in plain.blocks:
                block.modulation.data.normal_(0, 0.3)
            fast = dit.Redrawer().cuda()
            fast.load_state_dict(plain.state_dict())
        finally:
            dit.LAYERS = before
        here = kernels.in_eight
        fast.prepare()
        kernels.in_eight = lambda: None
        try:
            plain.prepare()
            caches, seen = (plain.new_cache(), fast.new_cache()), torch.randn(1, 1024, 768, device="cuda")
            for first, frames in ((0, 2), (2, 2), (4, 1)):
                x = torch.randn(1, 32, frames, 54, 64, device="cuda")
                kernels.in_eight = lambda: None
                one = plain(x, seen, caches[0], first)
                kernels.in_eight = here
                with self.subTest(first=first):
                    self.assertLess(self.off(one, fast(x, seen, caches[1], first)), 0.06)
        finally:
            kernels.in_eight = here

    @torch.no_grad()
    def test_a_layer_of_the_big_ai(self):
        torch.manual_seed(4)
        layer = quantize_linear(torch.nn.Linear(3072, 14336, device="cuda", dtype=torch.bfloat16), device=torch.device("cuda"))
        x = torch.randn(2, 500, 3072, device="cuda", dtype=torch.bfloat16)
        fast, here = layer(x), kernels.in_eight
        kernels.in_eight = lambda: None
        try:
            plain = layer(x)
        finally:
            kernels.in_eight = here
        self.assertLess(self.off(plain, fast), 0.08)

    def test_attention(self):
        torch.manual_seed(5)
        q, k, v = (torch.randn(1, n, 12, 128, device="cuda", dtype=torch.bfloat16) for n in (864, 2592, 2592))
        fast, here = dit.attention(q, k, v), kernels.in_eight
        kernels.in_eight = lambda: None
        try:
            plain = dit.attention(q, k, v)
        finally:
            kernels.in_eight = here
        self.assertLess(self.off(plain, fast), 0.01)


@on_the_card
class SamePicture(unittest.TestCase):
    def alike(self, step, mean, most):
        fast, plain = both(step)
        self.assertEqual(fast.shape, plain.shape)
        off = (fast.float() - plain.float()).abs() * 255
        self.assertLess(float(off.mean()), mean)
        self.assertLess(float(off.max()), most)

    def test_color_noise(self):
        light = scenery(364, 960)[:, :1]
        uv = scenery(364, 960, 2)[:, :2] - 0.5 + 0.03 * torch.randn(1, 2, 364, 960, device="cuda")
        self.alike(lambda: picture.clean_color(uv, light, 0.8), 0.05, 2)

    def test_noise_in_the_dark(self):
        x = (scenery(728, 1920) * 0.2 + 0.02 * torch.randn(1, 3, 728, 1920, device="cuda")).clamp(0, 1)
        self.alike(lambda: picture.alike(x, picture.luma(x), 1 / 0.08**2), 0.01, 0.2)

    def test_own_detail(self):
        # Sizes that a quarter and a blur don't go into evenly, too.
        for height, width in ((728, 1920), (1080, 1920), (542, 1282)):
            with self.subTest(height=height, width=width):
                copy = scenery(height, width)
                made = picture.blur_all(copy, 1.5) + 0.01 * torch.randn_like(copy)
                self.alike(lambda: picture.own_detail(made, copy), 0.02, 2)

    def test_glow_veil_and_colors(self):
        noisy = (scenery(728, 1920) * 0.7 + 0.1 + 0.02 * torch.randn(1, 3, 728, 1920, device="cuda")).clamp(0, 1)
        clean = scenery(728, 1920) * 0.7 + 0.1
        plain = {"white": [1, 1, 1], "range": 1, "gamma": [1, 1, 1], "saturation": 1}
        colors = {"white": [0.95, 0.9, 1], "range": 0.85, "gamma": [1.1, 1, 0.95], "saturation": 1.2}
        for x in (noisy, clean):
            for scatter, cut in ((0, 0), (0.12, 0.01)):
                for color in (plain, colors):
                    with self.subTest(noisy=x is noisy, scatter=scatter, colors=color is colors):
                        study = {"look": {"need": 1}, "grade": {"scatter": scatter, "cut": cut, "veil": {"most": 0.05, "share": 0.9}, **color}}

                        def step():
                            correction = picture.Correction(study, 728, 1920, "cuda")
                            correction(x * 0.9)
                            return correction(x)

                        self.alike(step, 0.1, 3)


class Way:
    """Stands in for between.Way: whether it works is said beforehand."""

    answers = iter(())

    def __init__(self, here, before, after):
        self.between = here.frame, before.frame, after.frame

    def works(self):
        return next(self.answers)


class Order(unittest.TestCase):
    def setUp(self):
        self.real, between.Way = between.Way, Way

    def tearDown(self):
        between.Way = self.real

    def test_every_frame_comes_once_and_in_its_place(self):
        kinds = {"always": lambda n: True, "never": lambda n: False, "every other": lambda n: n % 2 == 0, "seldom": lambda n: n % 7 == 6}
        for name, works in kinds.items():
            for count in (*range(1, 12), 60, 61):
                with self.subTest(name=name, count=count):
                    Way.answers = (works(n) for n in range(1000))
                    out, last, left_out = [], None, 0
                    for frame, way in between.choose(range(count)):
                        if way:
                            here, before, after = way.between
                            self.assertEqual((before, after), (last, frame))
                            out.append(here)
                            left_out += 1
                        out.append(frame)
                        last = frame
                    self.assertEqual(out, list(range(count)))
                    if name == "always":
                        self.assertEqual(left_out, (count - 1) // 2)
                    if name == "never":
                        self.assertEqual(left_out, 0)

    def test_where_it_is_no_use_it_is_seldom_tried(self):
        tried = []
        Way.answers = (tried.append(n) or False for n in range(1000))
        list(between.choose(range(400)))
        self.assertLess(len(tried), 110)
        self.assertGreater(len(tried), 60)


@on_the_card
class Motion(unittest.TestCase):
    def frames(self, across, down, height=728, width=1920):
        """Three frames of a camera that moves so many pixels a frame, 3,h,w from 0 to 1."""
        wide = scenery(height + 200, width + 200)
        return [wide[0, :, 100 + down * n:100 + down * n + height, 100 + across * n:100 + across * n + width] for n in (-1, 0, 1)]

    def way(self, frames):
        before, here, after = (between.Seen((x * 255).round().to(torch.uint8)) for x in frames)
        return between.Way(here, before, after)

    def test_a_camera_that_moves(self):
        for across, down in ((0, 0), (3, 1), (17, -6), (40, 12)):
            with self.subTest(across=across, down=down):
                before, here, after = frames = self.frames(across, down)
                way = self.way(frames)
                self.assertTrue(way.works())
                out = between.carry(before[None], after[None], way)
                self.assertEqual(out.shape, (1, 3, 728, 1920))
                off = (out[0] - here)[:, 60:-60, 60:-60].square().mean()
                self.assertGreater(float(-10 * torch.log10(off + 1e-12)), 40)

    def test_what_neither_neighbor_shows_is_drawn(self):
        frames = self.frames(3, 1)
        frames[1] = frames[1].clone()
        frames[1][:, 300:420, 800:960] = scenery(120, 160, 5)[0]  # there for one frame only
        self.assertFalse(self.way(frames).works())

    def test_another_scene_is_drawn(self):
        before, here, _ = self.frames(3, 1)
        other = scenery(728, 1920, 9)[0]
        self.assertFalse(self.way([other, here, scenery(728, 1920, 7)[0]]).works())

    def test_light_that_changes(self):
        # A little of it is made up for. Much of it hides the motion: that is drawn.
        for change, works in ((0.01, True), (0.04, False)):
            with self.subTest(change=change):
                before, here, after = (x * light for x, light in zip(self.frames(3, 1), (0.9 - change, 0.9, 0.9 + change)))
                way = self.way([before, here, after])
                self.assertEqual(way.works(), works)
                if works:
                    out = between.carry(before[None], after[None], way)[0]
                    self.assertLess(float((out - here)[:, 60:-60, 60:-60].abs().mean()) * 255, 1)


if __name__ == "__main__":
    unittest.main()
