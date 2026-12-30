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
