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
                self.assertIn("parts", guard.choose(level, self.free(), BIG, 1920, height), (level, height))

    def test_with_less_room_it_takes_less(self):
        roomy = guard.choose("high", self.free(), BIG)
        tight = guard.choose("high", self.free(allowance=12.0), BIG)
        tighter = guard.choose("best", self.free(allowance=13.0), BIG)
        self.assertEqual((roomy["parts"], roomy["away"]), (1, 0))
        self.assertEqual((tight["parts"], tight["away"]), (1, 30))
        self.assertGreater(tighter["parts"], 1)
        self.assertLess(tight["memory"], roomy["memory"] - 3)

    def test_waiting_blocks_have_two_rooms_in_turn(self):
        for ways in guard.WAYS.values():
            for _, _, away, *_ in ways:
                self.assertEqual(away % 2, 0)

    def test_what_is_kept_free_stays_free(self):
        for level in guard.WAYS:
            for allowance in range(6, 25):
                way = guard.choose(level, self.free(allowance=float(allowance)), BIG)
                if "parts" in way:
                    self.assertGreaterEqual(allowance - way["memory"], 3.0)

    def test_too_little_is_said_and_not_tried(self):
        way = guard.choose("standard", self.free(allowance=8.0), BIG)
        self.assertGreater(way["short"]["allowance"], 0)
        self.assertFalse(way["never"])
        small = {**BIG, "card": 5.0}
        self.assertTrue(guard.choose("best", {**self.free(), "card": 4.5}, small)["never"])

    def test_every_level_fits_on_a_card_with_8_gb(self):
        for level in guard.WAYS:
            self.assertIn("parts", guard.choose(level, self.free(card=7.0), {**BIG, "card": 8.0}, 1920, 804), level)


class Running(unittest.TestCase):
    """The real guard with another program for the worker, and small limits."""

    def setUp(self):
        self.folder = tempfile.mkdtemp(prefix="neo-guard-")
        with open(os.path.join(AI, "guard.py"), encoding="utf8") as file:
            source = file.read()
        # As it is, only with room for next to nothing.
        source = source.replace("BESIDES = 3.4", "BESIDES = 0.4").replace("(1, 0, 0, 4.9, 1.9)", "(1, 0, 0, 0.1, 0.0)")
        with open(os.path.join(self.folder, "guard.py"), "w", encoding="utf8") as file:
            file.write(source)
        self.job = os.path.join(self.folder, "job.json")
        with open(self.job, "w", encoding="utf8") as file:
            json.dump({"level": "quick", "width": 1920, "height": 1080}, file)

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def start(self, worker):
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
        self.assertLess(said[-1]["peak"], 0.7)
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


if __name__ == "__main__":
    unittest.main(verbosity=2)
