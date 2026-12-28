"""A model's weights, from the disk straight to the card.

The usual loaders map the whole file into the PC's memory, which counts as used memory
in Windows, up to several times over. That is what froze a PC in the trials.
"""

import json

import torch

KINDS = {"BF16": torch.bfloat16, "F16": torch.float16, "F32": torch.float32}


class Weights:
    """A .safetensors file, read one part at a time."""

    def __init__(self, path):
        self.file = open(path, "rb")
        size = int.from_bytes(self.file.read(8), "little")
        if size > 100 << 20:
            raise ValueError("damaged model file")
        self.parts = json.loads(self.file.read(size))
        self.start = 8 + size
        self.about = self.parts.pop("__metadata__", {})
        self.config = json.loads(self.about.get("config", "{}"))
        # One place to read into: thousands of blocks of all sizes left the PC's memory
        # in pieces that never went back.
        self.room = bytearray(max(end - begin for begin, end in (part["data_offsets"] for part in self.parts.values())))

    def read(self, name, device, dtype=None):
        part = self.parts[name]
        begin, end = part["data_offsets"]
        self.file.seek(self.start + begin)
        if self.file.readinto(memoryview(self.room)[:end - begin]) != end - begin:
            raise ValueError("damaged model file")
        kind = KINDS[part["dtype"]]
        value = torch.frombuffer(self.room, dtype=kind, count=(end - begin) // kind.itemsize)
        value = value.reshape(part["shape"]).to(device)
        return value if dtype is None else value.to(dtype)

    def close(self):
        self.file.close()
        self.room = None


def put(module, name, value):
    above, _, own = name.rpartition(".")
    owner = module.get_submodule(above) if above else module
    if own in owner._parameters:
        owner._parameters[own] = torch.nn.Parameter(value, requires_grad=False)
    else:
        owner._buffers[own] = value
