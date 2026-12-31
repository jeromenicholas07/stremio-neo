"""Puts NVIDIA's upscaler in place: `python unwrap.py <downloads> <the file that shows it is there>`.

It is not among the other libraries: those are put in place anew with every new version of
Python, and this is only fetched where it is asked for. All of it stays together and
unchanged, its licenses included.
"""

import glob
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from unpack import unpack  # noqa: E402

WHEEL = "nvidia_vfx-*.whl"
PROOF = os.path.join("nvvfx", "libs", "nvngx_vsr.dll")


def main(downloads, proof):
    folder = os.path.abspath(proof)[: -len(PROOF) - 1]
    if os.path.join(folder, PROOF) != os.path.abspath(proof):
        raise ValueError(proof)
    (wheel,) = glob.glob(os.path.join(downloads, WHEEL))
    # Half unpacked it would look finished.
    part = folder + ".part"
    for old in (part, folder):
        shutil.rmtree(old, ignore_errors=True)
    unpack(wheel, part)
    os.rename(part, folder)


if __name__ == "__main__":
    main(*sys.argv[1:3])
