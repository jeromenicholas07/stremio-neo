"""The fast attention kernels of the small model come from Triton, which builds a little C
program around each. Its own compiler (tcc) is there for that, but Python's headers and
libraries are not: they don't come with the Python that Neo installs. Without them the AI
fell back to a method that is slower and takes more of the card than a level may have.
Here is what those programs need: Python.h, and the program library Python itself runs from."""

import functools
import os
import subprocess
import sys
import sysconfig


def ready():
    """To be called before the first kernel. What was built once is kept by Triton."""
    from triton import knobs

    knobs.build.impl = build


@functools.cache
def in_eight():
    """kernels/eight.py, or None: where Triton doesn't work, on cards from before the RTX 40,
    which have no products in 8 bits, and wherever a trial doesn't give what it should."""
    try:
        import torch

        from relay import backends

        ready()
        if torch.cuda.get_device_capability() >= (8, 9) and backends.triton_available():
            from kernels import eight

            return eight if eight.works() else None
    except Exception:
        pass  # slower, but it goes
    return None


def build(name, source, folder, library_dirs, include_dirs, libraries):
    import triton

    made = os.path.join(folder, name + sysconfig.get_config_var("EXT_SUFFIX"))
    here = os.path.dirname(os.path.abspath(__file__))
    subprocess.run([
        os.path.join(os.path.dirname(triton.__file__), "runtime", "tcc", "tcc.exe"), source, "-O3", "-shared", "-o", made,
        *(f"-l{library}" for library in [*libraries, f"python{sys.version_info.major}{sys.version_info.minor}"]),
        *(f"-L{place}" for place in [*library_dirs, sys.base_prefix]),
        *(f"-I{place}" for place in [*include_dirs, folder, here]),
    ], check=True, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
    return made
