"""Makes one lean file of the second AI's four: `python convert.py <folder> <file>`.

Best and Ultra are drawn by VOVR (see NOTICE.md). Its authors' files keep the big model
in full precision with its last training as an add-on, and more than is needed here. This
folds the add-on in, halves the precision where the model computes at half anyway, and
leaves the rest out: 6.4 GB become 3. Tensor by tensor, so that it takes little memory.

PyTorch's files are zip files with a pickle in them. Only what describes tensors is
accepted from that pickle: nothing in such a file can run.
"""

import json
import os
import pickle
import struct
import sys
import zipfile
from collections import OrderedDict

import numpy as np

SOURCES = {"dit": "dit_g02_2k_ema.pt", "encoder": "tae_bi_ema.pt", "decoder": "lrdec_4k_ema.pt", "eye": "dinov2_vitb14_pretrain.pth"}
EYE_BLOCKS = 9
EYE_SIDE = 32
KINDS = {"FloatStorage": np.dtype("<f4"), "HalfStorage": np.dtype("<f2"), "LongStorage": np.dtype("<i8")}


class Tensors:
    """The tensors of a PyTorch file, read when asked for."""

    class Reader(pickle.Unpickler):
        def find_class(self, module, name):
            if (module, name) == ("collections", "OrderedDict"):
                return OrderedDict
            if (module, name) == ("torch._utils", "_rebuild_tensor_v2"):
                return lambda storage, offset, size, stride, *rest: (storage, offset, tuple(size), tuple(stride))
            if (module, name) == ("torch._utils", "_rebuild_parameter"):
                return lambda data, *rest: data
            if (module, name) == ("torch._tensor", "_rebuild_from_type_v2"):
                return lambda build, kind, args, state: build(*args)
            if (module, name) in (("torch", "Tensor"), ("torch.nn.parameter", "Parameter")):
                return name
            if module == "torch" and name in KINDS:
                return KINDS[name]
            raise pickle.UnpicklingError(f"{module}.{name} has no place here")

        def persistent_load(self, key):
            _, kind, name, _, count = key
            return kind, name, count

    def __init__(self, path):
        self.zip = zipfile.ZipFile(path)
        listed = next(name for name in self.zip.namelist() if name.endswith("/data.pkl"))
        self.folder = listed[:-len("data.pkl")]
        with self.zip.open(listed) as file:
            told = Tensors.Reader(file).load()
        self.entries = told["ema"] if "ema" in told else told

    def __contains__(self, name):
        return name in self.entries

    def __getitem__(self, name):
        (kind, file, count), offset, size, stride = self.entries[name]
        with self.zip.open(f"{self.folder}data/{file}") as source:
            data = np.frombuffer(source.read(), kind, count)
        steps, expected = [], 1
        for length in reversed(size):
            steps.insert(0, expected)
            expected *= length
        if tuple(stride) != tuple(steps) and expected > 1:
            return np.lib.stride_tricks.as_strided(data[offset:], size, [s * kind.itemsize for s in stride]).copy()
        return data[offset:offset + expected].reshape(size)


def half(x):
    """To bfloat16, rounded to the nearest, as its 16 bits."""
    bits = np.ascontiguousarray(x, np.float32).view(np.uint32)
    return ((bits + 0x7FFF + ((bits >> 16) & 1)) >> 16).astype(np.uint16)


def smaller_places(x):
    """The places DINOv2 knows, 37 x 37, for a grid of 32 x 32."""
    import torch

    side = round((x.shape[1] - 1) ** 0.5)
    grid = torch.from_numpy(x[:, 1:].copy()).view(1, side, side, -1).permute(0, 3, 1, 2)
    grid = torch.nn.functional.interpolate(grid, size=(EYE_SIDE, EYE_SIDE), mode="bicubic", antialias=True)
    return np.concatenate([x[:, :1], grid.permute(0, 2, 3, 1).reshape(1, EYE_SIDE * EYE_SIDE, -1).numpy()], 1)


def parts(folder):
    """(name, kind, size, values when asked) of all that is kept."""
    files = {part: Tensors(os.path.join(folder, name)) for part, name in SOURCES.items()}
    dit = files["dit"]
    for name, (_, _, size, _) in dit.entries.items():
        if ".lora_" in name:
            continue
        base = name[:-len("weight")] if name.endswith("weight") else None
        if base is not None and base + "lora_up.weight" in dit:
            # Its rank is as large as its scale: they cancel out.
            yield f"dit.{name}", "BF16", size, lambda n=name, b=base: half(dit[n] + dit[b + "lora_up.weight"] @ dit[b + "lora_down.weight"])
        elif name.endswith("bias") and name[:-len("bias")] + "lora_up.weight" in dit:
            yield f"dit.{name}", "BF16", size, lambda n=name: half(dit[n])
        else:
            yield f"dit.{name}", "F32", size, lambda n=name: dit[n]
    for part in ("encoder", "decoder"):
        for name, (_, _, size, _) in files[part].entries.items():
            if name.startswith((f"{part}.", "cond.", "latent_")):
                yield f"{part}.{name}", "F32", size, lambda p=part, n=name: files[p][n]
    eye = files["eye"]
    for name, (_, _, size, _) in eye.entries.items():
        if name == "pos_embed":
            yield "eye.pos_embed", "F32", (1, 1 + EYE_SIDE * EYE_SIDE, size[2]), lambda: smaller_places(eye["pos_embed"])
        elif name == "cls_token" or name.startswith("patch_embed.") or name.startswith("blocks.") and int(name.split(".")[1]) < EYE_BLOCKS:
            yield f"eye.{name}", "F32", size, lambda n=name: eye[n]


def convert(folder, target):
    kept = list(parts(folder))
    header, at = {}, 0
    for name, kind, size, _ in kept:
        length = int(np.prod(size, dtype=np.int64)) * (2 if kind == "BF16" else 4)
        header[name] = {"dtype": kind, "shape": list(size), "data_offsets": [at, at + length]}
        at += length
    text = json.dumps(header, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 8)
    with open(target + ".part", "wb") as out:
        out.write(struct.pack("<Q", len(text)) + text)
        for name, kind, size, values in kept:
            x = np.ascontiguousarray(values())
            if x.shape != tuple(size) or x.dtype.itemsize != (2 if kind == "BF16" else 4):
                raise ValueError(name)
            out.write(x.tobytes())
        out.flush()
        os.fsync(out.fileno())
    os.replace(target + ".part", target)


if __name__ == "__main__":
    convert(*sys.argv[1:3])
