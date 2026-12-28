"""Puts the libraries in place: `python unpack.py <list.json> <folder>`.

A library comes as a zip file (a "wheel"). The Python this runs on has no installer of
its own, and none is needed: they only have to lie in one folder it looks in.
"""

import glob
import json
import os
import sys
import zipfile


def unpack(wheel, folder):
    with zipfile.ZipFile(wheel) as file:
        for entry in file.infolist():
            parts = entry.filename.split("/")
            if parts[0].endswith(".data"):  # mostly programs to run by hand; some libraries keep files here
                if len(parts) < 3 or parts[1] not in ("purelib", "platlib"):
                    continue
                parts = parts[2:]
            target = os.path.abspath(os.path.join(folder, *parts))
            if not target.startswith(os.path.abspath(folder) + os.sep):
                raise ValueError("a file outside its folder")
            if entry.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with file.open(entry) as source, open(target, "wb") as out:
                while data := source.read(1 << 22):
                    out.write(data)


def main(listed, folder):
    with open(listed, encoding="utf8") as file:
        for wheel in json.load(file):
            unpack(wheel, folder)
    # This Python only looks where this file tells it to.
    for path in glob.glob(os.path.join(os.path.dirname(sys.executable), "python*._pth")):
        name = os.path.basename(path)[:-5]
        with open(path, "w", encoding="utf8") as file:
            file.write(f"{name}.zip\n.\nLib\\site-packages\n")


if __name__ == "__main__":
    main(*sys.argv[1:3])
