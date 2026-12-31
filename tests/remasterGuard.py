"""The guard around Remaster's AI, tried with small and harmless programs in its place.

    python tests/remasterGuard.py

Not part of `pnpm test`: it needs Python, Windows and an NVIDIA card.
"""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

AI = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "downloads", "ai")
spec = importlib.util.spec_from_file_location("guard", os.path.join(AI, "guard.py"))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)

BIG = {"ram": 32.0, "allowance": 40.0, "card": 16.0}


class Choosing(unittest.TestCase):
    def free(self, **less):
        return {"ram": 20.0, "allowance": 24.0, "card": 14.0, **less}

    def test_every_level_runs_on_a_usual_pc(self):
        for level in guard.WAYS:
            for height in (800, 1080):
                self.assertIn("options", guard.choose(level, self.free(), BIG, 1920, height), (level, height))

    def test_with_less_room_it_takes_less(self):
        roomy, tight = (guard.choose("standard", self.free(allowance=allowance), BIG) for allowance in (24.0, 13.0))
        self.assertEqual((roomy["options"]["away"], tight["options"]["away"]), (0, 30))
        self.assertLess(tight["memory"], roomy["memory"] - 3)
        roomy, tight = (guard.choose("best", self.free(allowance=allowance), BIG) for allowance in (24.0, 12.5))
        self.assertEqual((roomy["options"]["rows"], tight["options"]["rows"]), (33, 17))

    def test_with_products_in_eight_bits_best_takes_less(self):
        for level in ("best", "ultra"):
            usual, less = (guard.choose(level, self.free(), BIG, eight=eight) for eight in (False, True))
            self.assertEqual(usual["options"], less["options"])
            self.assertAlmostEqual(usual["memory"] - less["memory"], 1.2)
            # Where the usual way had to be a smaller one, it is the full one.
            self.assertEqual([guard.choose(level, self.free(allowance=13.8), BIG, eight=eight)["options"]["rows"] for eight in (False, True)], [17, 33])
        self.assertEqual(guard.choose("standard", self.free(), BIG), guard.choose("standard", self.free(), BIG, eight=True))

    def test_waiting_blocks_have_two_rooms_in_turn(self):
        for level in ("quick", "standard"):
            for options, *_ in guard.WAYS[level]:
                self.assertEqual(options["away"] % 2, 0)

    def test_pictures_come_in_rows_the_ai_can_do(self):
        for options, *_ in guard.DETAILED:
            self.assertEqual((options["rows"] % 4, options["tile"] % 16), (1, 0))

    def test_what_is_kept_free_stays_free(self):
        for level in guard.WAYS:
            for allowance in range(6, 25):
                way = guard.choose(level, self.free(allowance=float(allowance)), BIG)
                if "options" in way:
                    self.assertGreaterEqual(allowance - way["memory"], 3.0)

    def test_too_little_is_said_and_not_tried(self):
        way = guard.choose("standard", self.free(allowance=8.0), BIG)
        self.assertGreater(way["short"]["allowance"], 0)
        self.assertFalse(way["never"])
        small = {**BIG, "card": 5.0}
        self.assertTrue(guard.choose("best", {**self.free(), "card": 4.5}, small)["never"])

    def test_every_level_fits_on_a_card_with_8_gb(self):
        for level in guard.WAYS:
            self.assertIn("options", guard.choose(level, self.free(card=7.0), {**BIG, "card": 8.0}), level)


class FullScreen(unittest.TestCase):
    """Something over the whole screen is a reason to stop, unless it is Neo itself with a film left paused."""

    def look(self, state, front):
        before = guard.screen, guard.in_front
        guard.screen, guard.in_front = (lambda: state), (lambda: front)
        try:
            return guard.full_screen()
        finally:
            guard.screen, guard.in_front = before

    def test_a_game_or_another_film(self):
        self.assertTrue(self.look(2, "dota2.exe"))
        self.assertTrue(self.look(3, "dota2.exe"))
        self.assertTrue(self.look(2, None))

    def test_nothing_full_screen(self):
        self.assertFalse(self.look(5, "dota2.exe"))
        self.assertFalse(self.look(1, None))

    def test_neo_says_itself_when_it_plays(self):
        self.assertFalse(self.look(2, "stremio-shell-ng.exe"))
        self.assertFalse(self.look(3, "Stremio-Shell-NG.exe"))
        self.assertTrue(self.look(4, "stremio-shell-ng.exe"))  # a presentation, whatever is in front

    def test_the_real_calls(self):
        self.assertIn(guard.screen(), range(0, 8))
        name = guard.in_front()
        self.assertTrue(name is None or name.lower().endswith(".exe"), name)


class Running(unittest.TestCase):
    """The real guard with another program for the worker, and small limits."""

    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="neo-guard-")
        with open(os.path.join(AI, "guard.py"), encoding="utf8") as file:
            source = file.read()
        # As it is, only with room for next to nothing.
        little = source.replace('"quick": relayed(4.9, 1.9)', '"quick": [({}, 0.1, 0, 0.4)]')
        self.assertNotEqual(source, little)
        # Whatever is on the screen, and whether Neo is remastering a film just now.
        alone = little.replace("StremioNeoRemaster", f"StremioNeoTests{os.getpid()}").replace("def full_screen():\n", "def full_screen():\n    return False\n")
        self.assertEqual(alone.count("StremioNeoTests") + alone.count("    return False\n"), 2 + little.count("    return False\n"))
        little = alone
        with open(os.path.join(self.folder, "guard.py"), "w", encoding="utf8") as file:
            file.write(little)
        self.job = os.path.join(self.folder, "job.json")
        with open(self.job, "w", encoding="utf8") as file:
            json.dump({"level": "quick", "width": 1920, "height": 1080}, file)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def start(self, worker, **patch):
        path = os.path.join(self.folder, "guard.py")
        with open(path, encoding="utf8") as file:
            source = file.read()
        self.assertEqual(source.count("def do(path):\n"), 1)
        with open(path, "w", encoding="utf8") as file:
            file.write(source.replace("def do(path):\n", "".join(f"{name} = {value}\n" for name, value in patch.items()) + "def do(path):\n"))
        with open(os.path.join(self.folder, "worker.py"), "w", encoding="utf8") as file:
            file.write(worker)
        return subprocess.Popen([sys.executable, "-B", os.path.join(self.folder, "guard.py"), self.job], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def lines(self, process):
        return [json.loads(line) for line in process.stdout.read().splitlines()]

    def test_passes_on_what_is_said_and_ends_well(self):
        process = self.start('import json\nprint(json.dumps({"at": 5, "of": 9}), flush=True)\nprint(json.dumps({"done": True}), flush=True)')
        said = self.lines(process)
        self.assertTrue(said[0]["started"])
        self.assertIn({"at": 5, "of": 9}, said)
        self.assertTrue(said[-1]["finished"])
        self.assertEqual(process.wait(), 0)

    def test_windows_refuses_memory_past_the_limit(self):
        before = guard.memory().allowance_free
        process = self.start("import time\nblocks = []\nwhile True:\n    blocks.append(bytearray(50 * 2**20))\n")
        said = self.lines(process)
        self.assertEqual(said[-1]["stopped"], "memory")
        self.assertLess(said[-1]["peak"], 0.7 + guard.IN_HAND)
        self.assertGreater(guard.memory().allowance_free, before - 1.0 * guard.GB)

    def test_everything_ends_when_neo_does(self):
        mark = os.path.join(self.folder, "alive")
        child = f"import time\nwhile True:\n    open({mark!r}, 'w').write(str(time.time()))\n    time.sleep(0.05)"
        process = self.start(f"import subprocess, sys, time\nsubprocess.Popen([sys.executable, '-c', {child!r}])\ntime.sleep(60)")
        for _ in range(100):
            if os.path.exists(mark):
                break
            time.sleep(0.05)
        process.stdin.close()
        self.assertEqual(self.lines(process)[-1]["stopped"], "asked")
        time.sleep(0.4)
        last = os.path.getmtime(mark)
        time.sleep(0.4)
        self.assertEqual(os.path.getmtime(mark), last)

    def test_also_when_the_guard_itself_is_killed(self):
        mark = os.path.join(self.folder, "alive")
        process = self.start(f"import time\nwhile True:\n    open({mark!r}, 'w').write('x')\n    time.sleep(0.05)")
        for _ in range(100):
            if os.path.exists(mark):
                break
            time.sleep(0.05)
        process.kill()
        time.sleep(0.6)
        last = os.path.getmtime(mark)
        time.sleep(0.4)
        self.assertEqual(os.path.getmtime(mark), last)

    def test_leaves_nothing_big_behind_when_stopped(self):
        mark = os.path.join(self.folder, "away.bin")
        process = self.start(f"import time\nfile = open({mark!r}, 'wb')\nfile.write(b'x' * 1000)\nfile.flush()\ntime.sleep(60)")
        for _ in range(100):
            if os.path.exists(mark):
                break
            time.sleep(0.05)
        process.stdin.close()
        self.assertEqual(self.lines(process)[-1]["stopped"], "asked")
        self.assertEqual(sorted(os.listdir(self.folder)), ["guard.py", "job.json", "worker.py"])

    def test_asked_to_stop_it_may_finish_what_it_is_at(self):
        mark = os.path.join(self.folder, "well")
        # The encoder is a program of its own, and gets to its end as well.
        child = f"import sys, time\nsys.stdin.buffer.read()\ntime.sleep(0.4)\nopen({mark!r}, 'w').close()"
        process = self.start(f"import subprocess, sys, time\nsys.path.insert(0, {AI!r})\nimport worker\nworker.listen()\nprint('{{}}', flush=True)\n"
                             f"encoder = subprocess.Popen([sys.executable, '-c', {child!r}], stdin=subprocess.PIPE)\n"
                             "try:\n    while True:\n        time.sleep(0.01)\nexcept KeyboardInterrupt:\n    encoder.stdin.close()")
        process.stdout.readline(), process.stdout.readline()
        time.sleep(0.4)
        process.stdin.close()
        self.assertEqual(self.lines(process)[-1]["stopped"], "asked")
        self.assertTrue(os.path.exists(mark))

    def test_but_not_for_long(self):
        process = self.start("import time\nprint('{}', flush=True)\ntime.sleep(60)")
        process.stdout.readline(), process.stdout.readline()
        before = time.time()
        process.stdin.close()
        self.assertEqual(self.lines(process)[-1]["stopped"], "asked")
        process.wait()
        self.assertLess(time.time() - before, guard.GRACE + 1)

    def test_an_ai_that_says_nothing_any_more_is_ended(self):
        process = self.start("import time\nfor _ in range(4):\n    print('{}', flush=True)\n    time.sleep(0.6)\ntime.sleep(60)", SILENT=1.5)
        before = time.time()
        said = self.lines(process)
        self.assertEqual(said[-1]["stopped"], "stalled")
        self.assertGreater(time.time() - before, 3)  # as long as it talked, it was left alone
        self.assertEqual(process.wait(), 4)

    @unittest.skipUnless(importlib.util.find_spec("torch"), "needs PyTorch")
    def test_the_ai_stops_where_it_is_when_told(self):
        """The AI's own program with its library, busy with something endless in place of a film."""
        with open(self.job, "w", encoding="utf8") as file:
            json.dump({"level": "quick", "width": 1920, "height": 1080, "work": self.folder}, file)
        with open(os.path.join(AI, "worker.py"), encoding="utf8") as file:
            source = file.read()
        endless = source.replace("(Upscaled if job[\"level\"] == UPSCALED else Remaster)(job).run(job.get(\"most\"))", "say(at=1)\n            while True:\n                sum(range(1000))").replace("sys.path.insert(0, HERE)", f"sys.path.insert(0, {AI!r})").replace("import torch\n\n        if not torch.cuda.is_available():", "import torch\n\n        if False:")
        self.assertEqual(endless.count("while True:\n                sum"), 1)
        process = self.start(endless, WAYS={"quick": [({}, 0.1, 0, 2.0)]}, SILENT=20)
        self.assertTrue(json.loads(process.stdout.readline())["started"])
        # Waiting for the word to stop must not keep it from loading anything.
        self.assertEqual(json.loads(process.stdout.readline()), {"at": 1})
        before = time.time()
        process.stdin.close()
        self.assertEqual(self.lines(process)[-1]["stopped"], "asked")
        self.assertLess(time.time() - before, 1.5)

    def test_one_at_a_time(self):
        first = self.start("import time\ntime.sleep(20)")
        time.sleep(1.5)
        second = self.start("import time\ntime.sleep(20)")
        self.assertEqual(self.lines(second)[-1]["stopped"], "running")
        first.stdin.close()
        first.wait()

    def test_it_runs_behind_everything_else(self):
        process = self.start("import ctypes, json\nk = ctypes.windll.kernel32\nk.GetCurrentProcess.restype = ctypes.c_void_p\nme = ctypes.c_void_p(k.GetCurrentProcess())\n"
                             "own, all_ = ctypes.c_size_t(), ctypes.c_size_t()\nk.GetProcessAffinityMask(me, ctypes.byref(own), ctypes.byref(all_))\n"
                             "print(json.dumps({'priority': k.GetPriorityClass(me), 'cores': bin(own.value).count('1')}), flush=True)")
        said = next(line for line in self.lines(process) if "priority" in line)
        self.assertEqual(said["priority"], guard.IDLE)
        self.assertLessEqual(said["cores"], max(2, os.cpu_count() // 2))


def worker():
    """The AI's own program, for its parts that need no card."""
    sys.path.insert(0, AI)
    import worker as module

    return module


def scene(seed, frames, speed=0.0, flash=None):
    """A made-up shot, 64 x 36: patches of color, the camera moving by `speed` a frame."""
    import torch
    import torch.nn.functional as F

    random = torch.Generator().manual_seed(seed)
    wide = 80 + int(abs(speed) * frames)
    wall = F.interpolate(torch.rand((1, 3, 6, wide // 7), generator=random), size=(36, wide), mode="bilinear", align_corners=False)[0] * 0.7 + 0.02
    shot = []
    for index in range(frames):
        x = round(index * speed)
        picture = wall[:, :, x:x + 64].clone()
        if index == flash:
            picture[:, 6:24, 10:40] += 0.5
        shot.append((picture + torch.randn((3, 36, 64), generator=random) * 0.01).clamp(0, 1))
    return shot


@unittest.skipUnless(importlib.util.find_spec("torch"), "needs PyTorch")
class FindingCuts(unittest.TestCase):
    """The AI must start anew at every cut, and nowhere else."""

    def found(self, *shots):
        cuts, answers = worker().Cuts(), []
        for small in (small for shot in shots for small in shot):
            cuts.add(small)
            if cuts.ahead > cuts.AHEAD:
                answers.append(cuts.is_cut())
        while cuts.ahead:
            answers.append(cuts.is_cut())
        return [i for i, cut in enumerate(answers) if cut]

    def test_a_cut_between_quiet_shots(self):
        self.assertEqual(self.found(scene(1, 30), scene(2, 30), scene(3, 30)), [0, 30, 60])

    def test_a_fast_moving_camera_is_no_cut(self):
        self.assertEqual(self.found(scene(1, 20), scene(4, 30, speed=9), scene(3, 20)), [0, 20, 50])

    def test_cuts_between_fast_shots(self):
        self.assertEqual(self.found(scene(5, 25, speed=8), scene(6, 25, speed=10), scene(7, 25, speed=7)), [0, 25, 50])

    def test_a_cut_between_dark_shots(self):
        dark = [[small * 0.12 for small in scene(seed, 30)] for seed in (8, 9)]
        self.assertEqual(self.found(*dark), [0, 30])

    def test_a_flash_is_no_cut(self):
        self.assertEqual(self.found(scene(1, 40, flash=18)), [0])

    def test_a_flash_just_before_a_cut(self):
        # Starting anew with the flash or with the frame after it: both are fine, twice is not.
        self.assertIn(self.found(scene(1, 40, flash=39), scene(2, 30)), ([0, 39], [0, 40]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
