"""What is done to the picture before and after the AI (downloads/ai/picture.py): light and
black. By hand, with a Python that has torch: python tests/remasterPicture.py"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
DOWNLOADS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "downloads").replace("\\", "/")
sys.path.insert(0, DOWNLOADS + "/ai")

import torch  # noqa: E402

import picture  # noqa: E402


def stage(height=214, width=480):
    """A black stage with a lamp, a window and a small bright spot."""
    x = torch.zeros(1, 3, height, width)
    x[:, :, 60:100, 200:260] = 0.95
    x[:, :, 120:200, 20:90] = 0.5
    x[:, :, 30:34, 400:404] = 1
    return x


def study(**grade):
    return {"look": {"need": 1}, "grade": {"scatter": 0, "cut": 0, "veil": {"most": 0.05, "share": 1}, "white": [1, 1, 1], "range": 1, "gamma": [1, 1, 1], "saturation": 1, **grade}}


def filmed(x, amount):
    light = x**picture.LIGHT
    return ((1 - amount) * light + amount * picture.around(light)) ** (1 / picture.LIGHT)


class Glow(unittest.TestCase):
    def test_the_study_and_the_card_mean_the_same(self):
        x = torch.rand(1, 1, 100, 240) ** 4 * 0.3
        x[:, :, 30:50, 100:130] = 0.98
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "light.json").replace("\\", "/")
            with open(path, "w") as file:
                json.dump(x.flatten().tolist(), file)
            code = f"const {{ around }} = require('{DOWNLOADS}/scatter'); console.log(JSON.stringify([...around(Float32Array.from(require('{path}')), 240, 100)]));"
            there = torch.tensor(json.loads(subprocess.run(["node", "-e", code], capture_output=True, text=True, check=True).stdout))
        self.assertLess(float((there - picture.around(x).flatten()).abs().max()), 1e-3)

    def test_beside_a_light_it_is_black_again(self):
        x, seen = stage(), filmed(stage(), 0.15)
        beside = (slice(None), slice(None), slice(60, 100), slice(270, 300))
        self.assertGreater(float(seen[beside].mean()), 0.03)
        out = picture.Correction(study(scatter=0.15), *x.shape[-2:], "cpu")(seen)
        self.assertLess(float(out[beside].mean()), 0.005)
        lamp = (slice(None), slice(None), slice(70, 90), slice(215, 245))
        self.assertLess(float((out[lamp] - x[lamp]).abs().mean()), 0.06)

    def test_what_was_cut_off_goes_back(self):
        x = stage()
        x[:, :, 110:200, 200:460] = 0.12  # something dark near the lamp
        light = (filmed(x, 0.15) ** picture.LIGHT - 0.012).clamp_min(0)
        out = picture.Correction(study(scatter=0.15, cut=0.012), *x.shape[-2:], "cpu")(light ** (1 / picture.LIGHT))
        self.assertGreater(float(out[:, :, 130:180, 230:400].mean()), 0.06)

    def test_a_good_copy_stays_as_it_is(self):
        x = stage()
        plain = {"look": {"need": 0}, "grade": {"scatter": 0, "cut": 0, "veil": {"most": 0.01, "share": 0}, "white": [1, 1, 1], "range": 1, "gamma": [1, 1, 1], "saturation": 1}}
        self.assertTrue(torch.equal(picture.Correction(plain, *x.shape[-2:], "cpu")(x), x))


class FineLines(unittest.TestCase):
    def test_an_old_screen_in_the_film_gets_no_stripes(self):
        height, width, size = 728, 1920, (182, 480)
        y, x = torch.meshgrid(torch.arange(height), torch.arange(width), indexing="ij")
        whole = torch.full((1, 3, height, width), 120.0)
        # Fine lines, not quite level, over a part of the picture.
        whole[:, :, 100:600, 200:1100] += 40 * torch.sin((y + 0.03 * x) * 2 * torch.pi / 3.7)[100:600, 200:1100]
        whole[:, :, 300:500, 1400:1405] = 250  # an edge
        plain = torch.nn.functional.interpolate(whole, size=size, mode="area")
        where, without = picture.fine_lines(whole, size)
        small = torch.nn.functional.interpolate(without, size=size, mode="area")
        inside, outside = (slice(None), slice(None), slice(40, 140), slice(70, 260)), (slice(None), slice(None), slice(None), slice(320, 480))
        self.assertGreater(float(plain[inside].std()), 2)  # the stripes
        self.assertLess(float(small[inside].std()), 0.4)
        self.assertLess(float(without[:, :, 160:540, 300:1000].std()), 3)  # 28 before
        self.assertTrue(torch.equal(without[:, :, :, 1300:], whole[:, :, :, 1300:]))
        self.assertEqual(float(where[outside].max()), 0)
        # And afterwards the lines are the copy's.
        made = torch.full_like(whole, 120 / 255) + 0.1 * torch.sin((x + y) / 9)
        out = picture.with_lines(made, whole / 255, where, 4)
        at = (slice(None), slice(None), slice(200, 500), slice(400, 900))
        fine = lambda z: (z - picture.blur_all(z, 2.2))[at].flatten()
        self.assertGreater(float(torch.corrcoef(torch.stack([fine(out), fine(whole)]))[0, 1]), 0.99)
        self.assertTrue(torch.equal(out[:, :, :, 1300:], made[:, :, :, 1300:]))


class White(unittest.TestCase):
    def test_what_is_bright_keeps_its_drawing(self):
        x = torch.linspace(0, 1, 512).expand(1, 3, 64, 512).clone()
        out = picture.Correction(study(white=[0.9, 0.9, 0.9], range=0.85), 64, 512, "cpu").correct(x)[0, 0, 0]
        self.assertTrue(bool((out[1:] >= out[:-1]).all()))
        self.assertGreater(float(out[460] - out[420]), 0.02)
        self.assertGreater(float(out[470]), 0.95)
        self.assertLess(float(out[380]), 0.95)


class AfterTheAi(unittest.TestCase):
    def test_black_is_the_copys(self):
        copy = stage(640, 1440)
        lifted = copy * 0.97 + 0.02  # as the fast AI does
        made = picture.own_color(lifted, copy)
        dark = (slice(None), slice(None), slice(300, 600), slice(700, 1300))
        self.assertGreater(float(lifted[dark].mean()), 0.019)
        self.assertLess(float(made[dark].mean().abs()), 0.002)


if __name__ == "__main__":
    unittest.main()
