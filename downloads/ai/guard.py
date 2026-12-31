"""Runs the remaster worker so that it can never take the PC down with it.

    python guard.py <job.json>      do the job
    python guard.py --look          only say what this PC has

In the trials a test used up Windows' memory allowance (RAM and page file together;
what lies on the graphics card counts too) and the PC froze. So:
  - it starts only when the job fits, with a reserve left for everything else, in the
    fastest of the ways that do;
  - Windows itself refuses the worker anything past its limit, and the worker's own
    ceiling on the card gives it an error there, not the PC's memory;
  - it is stopped at once when the PC gets short of memory, the card gets hot, the
    power is unplugged, or something runs full screen (a game, a film);
  - it runs at the lowest priority, on half of the processor's cores;
  - it ends with this program, and this program ends with the one that started it.
A stop costs a minute of work at most (worker.py), and remaster.js tries again later.

Only Python's own library here, and nothing that could itself use much memory.
"""

import ctypes
import json
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
GB = 2**30

# How each level can run, the fastest first: what the worker is told, then GB on the card
# (so much whatever the picture, and so much for a full 1920 x 1080 one) and GB of the
# allowance besides, for the program itself and the two ffmpegs. Measured.
#   away: blocks of the big model, out of 30, that wait in a file (model.py)
#   rows, tile: pictures drawn in a row, and the largest side of a tile (redraw.py)
BLOCK, ROOMS = 0.1525, 0.35  # GB on the card for one block, and for the ones whose turn it is


def relayed(base, more):
    return [({"away": away}, base - (away * BLOCK - ROOMS if away else 0), more, 3.9 if away else 3.4) for away in (0, 14, 30)]


DETAILED = [({"rows": 33, "tile": 560}, 3.3, 2.0, 5.4), ({"rows": 17, "tile": 432}, 3.3, 1.3, 4.5)]
WAYS = {
    "quick": relayed(4.9, 1.9),
    "standard": relayed(5.0, 2.5),
    "best": DETAILED,
    "ultra": DETAILED,
    "sound": [({}, 2.4, 0, 3.4)],
}
# Best and Ultra once it is known that their AI multiplies in 8 bits here (kernels/eight.py):
# it needs an RTX 40 or 50, and Triton to work. remaster.js tells after the first run.
IN_EIGHT = [({"rows": 33, "tile": 560}, 2.1, 2.0, 5.4), ({"rows": 17, "tile": 432}, 2.1, 1.3, 4.5)]
# Its pictures are finished in 4K: four full ones.
WAYS["uhd"] = [({}, 1.5, 0.3, 3.6)]
EASE = 1.0  # GB more must be free for the ways that take more than they have to
# So many GB past what a way takes Windows refuses more. The figures above are what it
# comes to, within a tenth: with nothing in hand the AI ended itself every few minutes.
# It comes out of what stays free (reserves), which is watched all the time.
IN_HAND = 0.7
OWN = 0.6  # GB on the card that a program using it takes before anything else
HOT = 84
PRESENTATION = 4
FULL_SCREEN = (2, 3, PRESENTATION)  # an app over the whole screen, a game, a presentation
NEO = "stremio-shell-ng.exe"
FULL_SCREEN_FOR = 5  # seconds; a video opened for a moment is no reason to stop
SILENT = 15 * 60  # seconds; an AI that says nothing for so long hangs
LOOK = 0.2  # seconds between two looks at the PC
GRACE = 2.5  # seconds for the AI to end by itself; cut off while the card works for it, Windows notes a fault of the card


def reserves(ram, allowance, card):
    """What stays free for everything else, in GB."""
    return max(2.0, ram * 0.1), max(3.0, allowance * 0.075), max(1.0, card * 0.08)


def needs(way, width, height):
    """GB on the card and of the allowance for one way of doing a level."""
    _, base, more, besides = way
    card = base + more * width * height / (1920 * 1080)
    return round(card, 1), round(card + besides, 1)


def choose(level, free, total, width=1920, height=1080, eight=False):
    """The way to run a level: {"options", "card", "memory"}, or what it is short of.

    `free` and `total`: GB of "ram", "allowance" and "card".
    """
    ways = IN_EIGHT if eight and WAYS[level] is DETAILED else WAYS[level]
    keep_ram, keep_allowance, keep_card = reserves(total["ram"], total["allowance"], total["card"])
    short, possible = None, False
    for way in ways:
        card, memory = needs(way, width, height)
        ease = 0 if way is ways[-1] else EASE
        missing = {
            "card": round(card + OWN + keep_card + ease - free["card"], 1),
            "allowance": round(memory + keep_allowance + ease - free["allowance"], 1),
            "ram": round(memory - card + keep_ram - free["ram"], 1),
        }
        lacking = {name: value for name, value in missing.items() if value > 0}
        if not lacking:
            return {"options": way[0], "card": card, "memory": memory}
        # What is told is what the smallest of them lacks.
        if short is None or sum(lacking.values()) <= sum(short.values()):
            short = lacking
        possible = possible or total["card"] >= card + OWN + keep_card
    return {"short": short, "never": not possible}


# ── What the PC has, and how it is doing ────────────────────────────────────


class MemoryStatus(ctypes.Structure):
    _fields_ = [("size", ctypes.c_ulong), ("load", ctypes.c_ulong)] + [
        (name, ctypes.c_ulonglong) for name in ("ram", "ram_free", "allowance", "allowance_free", "space", "space_free", "extra")]


def memory():
    status = MemoryStatus()
    status.size = ctypes.sizeof(MemoryStatus)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    return status


class PowerStatus(ctypes.Structure):
    _fields_ = [("line", ctypes.c_byte), ("flag", ctypes.c_byte), ("percent", ctypes.c_byte), ("saver", ctypes.c_byte), ("left", ctypes.c_ulong), ("full", ctypes.c_ulong)]


def on_battery():
    status = PowerStatus()
    return bool(ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status))) and status.line == 0


def screen():
    state = ctypes.c_int(0)
    return state.value if ctypes.windll.shell32.SHQueryUserNotificationState(ctypes.byref(state)) == 0 else 0


def in_front():
    """The name of the program whose window is in front, None where Windows doesn't say."""
    user, kernel = ctypes.windll.user32, ctypes.windll.kernel32
    user.GetForegroundWindow.restype = kernel.OpenProcess.restype = ctypes.c_void_p
    pid = ctypes.c_ulong(0)
    user.GetWindowThreadProcessId(ctypes.c_void_p(user.GetForegroundWindow()), ctypes.byref(pid))
    process = ctypes.c_void_p(kernel.OpenProcess(0x1000, False, pid.value))
    if not process:
        return None
    name, size = ctypes.create_unicode_buffer(1024), ctypes.c_ulong(1024)
    known = kernel.QueryFullProcessImageNameW(process, 0, name, ctypes.byref(size))
    kernel.CloseHandle(process)
    return os.path.basename(name.value) if known else None


def full_screen():
    state = screen()
    if state not in FULL_SCREEN:
        return False
    # A film in Neo is no reason to stop: the card serves the player first.
    return state == PRESENTATION or (in_front() or "").lower() != NEO


class Card:
    """The NVIDIA card with the most memory, through the driver's own library."""

    class Memory(ctypes.Structure):
        _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]

    def __init__(self):
        self.nvml = ctypes.CDLL(os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "nvml.dll"))
        if self.nvml.nvmlInit_v2() != 0:
            raise OSError("no NVIDIA driver")
        count = ctypes.c_uint(0)
        self.nvml.nvmlDeviceGetCount_v2(ctypes.byref(count))
        found = []
        for index in range(count.value):
            handle = ctypes.c_void_p()
            if self.nvml.nvmlDeviceGetHandleByIndex_v2(index, ctypes.byref(handle)) == 0:
                found.append((self._memory(handle).total, -index, handle))
        if not found:
            raise OSError("no NVIDIA card")
        self.handle = max(found, key=lambda entry: entry[:2])[2]

    def _memory(self, handle):
        info = Card.Memory()
        self.nvml.nvmlDeviceGetMemoryInfo(handle, ctypes.byref(info))
        return info

    def _text(self, ask):
        text = ctypes.create_string_buffer(96)
        return text.value.decode("utf8", "replace") if ask(self.handle, text, 96) == 0 else ""

    def memory(self):
        return self._memory(self.handle)

    def heat(self):
        value = ctypes.c_uint(0)
        self.nvml.nvmlDeviceGetTemperature(self.handle, 0, ctypes.byref(value))
        return value.value

    def about(self):
        return {"name": self._text(self.nvml.nvmlDeviceGetName), "uuid": self._text(self.nvml.nvmlDeviceGetUUID), "driver": self._driver()}

    def _driver(self):
        text = ctypes.create_string_buffer(96)
        return text.value.decode() if self.nvml.nvmlSystemGetDriverVersion(text, 96) == 0 else ""


def free_and_total(card):
    m, c = memory(), card.memory()
    return ({"ram": m.ram_free / GB, "allowance": m.allowance_free / GB, "card": c.free / GB},
            {"ram": m.ram / GB, "allowance": m.allowance / GB, "card": c.total / GB})


# ── Hard limits, kept by Windows ────────────────────────────────────────────


class BasicLimits(ctypes.Structure):
    _fields_ = [("a", ctypes.c_int64), ("b", ctypes.c_int64), ("flags", ctypes.c_ulong), ("least", ctypes.c_size_t), ("most", ctypes.c_size_t), ("processes", ctypes.c_ulong),
                ("cores", ctypes.c_size_t), ("priority", ctypes.c_ulong), ("scheduling", ctypes.c_ulong)]


class Limits(ctypes.Structure):
    _fields_ = [("basic", BasicLimits), ("io", ctypes.c_uint64 * 6), ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t), ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]


class Counts(ctypes.Structure):
    _fields_ = [("times", ctypes.c_int64 * 4), ("faults", ctypes.c_ulong), ("all", ctypes.c_ulong), ("running", ctypes.c_ulong), ("ended", ctypes.c_ulong)]


MEMORY, ENDS_WITH_US, PRIORITY, CORES, QUIET_CRASH = 0x200, 0x2000, 0x20, 0x10, 0x400
IDLE, SUSPENDED, NO_WINDOW = 0x40, 0x4, 0x08000000


class Box:
    """A job object: everything started in it shares one memory limit, runs last, and
    is gone when this program is."""

    def __init__(self, gigabytes):
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.kernel.CreateJobObjectW.restype = ctypes.c_void_p
        self.job = ctypes.c_void_p(self.kernel.CreateJobObjectW(None, None))
        cores = os.cpu_count() or 4
        some = max(2, cores // 2)
        self.limits = Limits()
        self.limits.basic.flags = MEMORY | ENDS_WITH_US | PRIORITY | QUIET_CRASH | (CORES if cores <= 64 else 0)
        self.limits.basic.priority = IDLE
        self.limits.basic.cores = ((1 << some) - 1) << (cores - some) if cores <= 64 else 0
        self.limits.job_memory = int(gigabytes * GB)
        if not self.kernel.SetInformationJobObject(self.job, 9, ctypes.byref(self.limits), ctypes.sizeof(self.limits)):
            raise OSError("limits")

    def start(self, command, env):
        """Begins suspended: not one instruction runs outside the limits."""
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, creationflags=SUSPENDED | NO_WINDOW)
        handle = ctypes.c_void_p(int(process._handle))
        if not self.kernel.AssignProcessToJobObject(self.job, handle):
            process.kill()
            raise OSError("limits")
        ctypes.WinDLL("ntdll").NtResumeProcess(handle)
        return process

    def running(self):
        counts = Counts()
        self.kernel.QueryInformationJobObject(self.job, 1, ctypes.byref(counts), ctypes.sizeof(counts), None)
        return counts.running

    def end(self):
        self.kernel.TerminateJobObject(self.job, 9)

    def peak(self):
        self.kernel.QueryInformationJobObject(self.job, 9, ctypes.byref(self.limits), ctypes.sizeof(self.limits), None)
        return self.limits.peak_job / GB


# ── The job ─────────────────────────────────────────────────────────────────


def say(**line):
    print(json.dumps(line), flush=True)


def reason_to_wait(card):
    if on_battery():
        return "battery"
    if full_screen():
        return "busy"
    if card.heat() >= HOT - 10:
        return "hot"
    return None


def do(path):
    with open(path, encoding="utf8") as file:
        job = json.load(file)
    try:
        card = Card()
    except OSError:
        say(stopped="no-card")
        return 3
    # One at a time on this PC, whoever starts it.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW(None, True, "Local\\StremioNeoRemaster")
    if ctypes.get_last_error() == 183:
        say(stopped="running")
        return 10
    wait = reason_to_wait(card)
    if wait:
        say(stopped=wait)
        return 10
    free, total = free_and_total(card)
    way = choose(job.get("task") or job["level"], free, total, job.get("width", 1920), job.get("height", 1080), os.environ.get("NEO_EIGHT") == "1")
    if "short" in way:
        say(stopped="card" if way["never"] else "memory", short=way["short"])
        return 10
    job.update(way["options"])
    own = path + ".run"
    with open(own, "w", encoding="utf8") as file:
        json.dump(job, file)
    env = {**os.environ, "NEO_CARD_GB": str(way["card"]), "CUDA_VISIBLE_DEVICES": card.about()["uuid"], "CUDA_DEVICE_ORDER": "PCI_BUS_ID", "HF_HUB_OFFLINE": "1",
           "OMP_NUM_THREADS": "2", "TORCH_FORCE_WEIGHTS_ONLY_LOAD": "1"}
    for name in ("NEO_SECRET", "PYTHONPATH", "PYTHONHOME"):
        env.pop(name, None)
    # How the AI is told to stop. Not through its input: a program that waits
    # there for a word can't load libraries on Windows, and hangs.
    env["NEO_STOP"] = f"Local\\StremioNeoStop{os.getpid()}"
    kernel.CreateEventW.restype = ctypes.c_void_p
    stop = ctypes.c_void_p(kernel.CreateEventW(None, True, False, env["NEO_STOP"]))
    most = way["memory"] + IN_HAND
    box = Box(most)
    worker = box.start([sys.executable, "-I", "-B", "-X", "utf8", os.path.join(HERE, "worker.py"), own], env)
    say(started=True, **way["options"], card=way["card"], memory=way["memory"])
    # The PC must not go to sleep over it. The screen may.
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)

    gone = threading.Event()
    threading.Thread(target=lambda: (sys.stdin.buffer.read(), gone.set()), daemon=True).start()
    told = {}
    silent = [0]  # looks since it last said something; a clock would count the PC's sleep

    def relay():
        for line in worker.stdout:
            silent[0] = 0
            text = line.decode("utf8", "replace").strip()
            try:
                told.update({key: value for key, value in json.loads(text).items() if key in ("error", "done")})
            except ValueError:
                continue
            print(text, flush=True)

    def complain():
        for line in worker.stderr:
            sys.stderr.write(line.decode("utf8", "replace"))
            sys.stderr.flush()

    threads = [threading.Thread(target=target, daemon=True) for target in (relay, complain)]
    [thread.start() for thread in threads]

    keep_ram, keep_allowance, keep_card = reserves(total["ram"], total["allowance"], total["card"])
    low = dict(free)
    hottest, screen_since, rounds, why = 0, None, 0, None
    while worker.poll() is None:
        gone.wait(LOOK)
        rounds += 1
        silent[0] += 1
        status = memory()
        low["ram"], low["allowance"] = min(low["ram"], status.ram_free / GB), min(low["allowance"], status.allowance_free / GB)
        if gone.is_set():
            why = "asked"
        elif status.ram_free / GB < keep_ram * 0.7 or status.allowance_free / GB < keep_allowance * 0.7:
            why = "memory"
        elif silent[0] * LOOK > SILENT:
            why = "stalled"
        elif rounds % 5 == 0:
            left = card.memory().free / GB
            low["card"] = min(low["card"], left)
            heat = card.heat()
            hottest = max(hottest, heat)
            screen_since = (screen_since or time.time()) if full_screen() else None
            if left < keep_card * 0.4:
                why = "memory"
            elif heat >= HOT:
                why = "hot"
            elif on_battery():
                why = "battery"
            elif screen_since and time.time() - screen_since >= FULL_SCREEN_FOR:
                why = "busy"
        if why:
            # Memory has to be free at once.
            kernel.SetEvent(stop)
            until = time.time() + (0 if why == "memory" else GRACE)
            while box.running() and time.time() < until:
                time.sleep(0.05)
            box.end()
            worker.wait()
            break
    [thread.join(5) for thread in threads]
    # The blocks that waited (model.py) are 5 GB, and written anew at every start.
    for name in (own, os.path.join(job.get("work", os.path.dirname(path)), "away.bin")):
        try:
            os.remove(name)
        except OSError:
            pass
    ended = {"peak": round(box.peak(), 1), "low": {name: round(value, 1) for name, value in low.items()}, "heat": hottest}
    if why:
        say(stopped=why, **ended)
        return 4 if why == "stalled" else 10
    # Refused memory shows as an error of its own, or as a crash in some library.
    if not told.get("done"):
        full = told.get("error") == "memory" or box.peak() > most - 0.4
        say(stopped="memory" if full else told.get("error", "crashed"), code=worker.returncode, **ended)
        return 10 if full else 4
    say(finished=True, **ended)
    return 0


def look():
    try:
        card = Card()
    except OSError:
        say(card=None)
        return
    free, total = free_and_total(card)
    rounded = lambda values: {name: round(value, 1) for name, value in values.items()}
    say(card=card.about(), free=rounded(free), total=rounded(total),
        levels={level: choose(level, {**free, **total}, total) for level in WAYS})


if __name__ == "__main__":
    if sys.argv[1:] == ["--look"]:
        look()
        sys.exit(0)
    code = do(sys.argv[1])
    sys.stdout.flush()
    os._exit(code)  # a thread is still waiting for our starter's last word
