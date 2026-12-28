"""RelayVSR, ready to use: loaded piece by piece, and given the full-size picture.

The usual loader maps its 10 GB file into the PC's memory several times over, which is
what froze a PC in the trials. Here each part goes straight from the disk to the card.

The big model looks at one frame in 35, the small one draws every frame. The big one is
made for a picture of the finished size but is usually given the small one blown up;
given the copy's real full-size picture, more true detail comes out for no extra time.
"""

import json
from itertools import count
from queue import SimpleQueue
from threading import Thread

import torch
import torch.nn.functional as F
from accelerate import init_empty_weights

from relay import backends
from relay.geometry import RelayGeometry
from relay.models.flash.model import FlashVSRConditionNet
from relay.models.wan.sampling import WanVSRPipeline
from relay.models.wan.transformer import WanTransformer3DModel
from relay.quant import quantize_module_linears_
from relay.runtime.streaming import CollaborativeFrameStream, InputFrame, TilingConfig

KINDS = {"BF16": torch.bfloat16, "F16": torch.float16, "F32": torch.float32}
EVERY = 35  # frames from one of the big model's pictures to the next
MEMORY = 2  # of its pictures it remembers: more took 2 GB and changed nothing
SCALE = 4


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
        self.config = json.loads(self.about["config"])
        # One place to read into: thousands of blocks of all sizes left the PC's memory
        # in pieces that never went back.
        self.room = bytearray(max(end - begin for begin, end in (part["data_offsets"] for part in self.parts.values())))

    def read(self, name, device, dtype):
        part = self.parts[name]
        begin, end = part["data_offsets"]
        self.file.seek(self.start + begin)
        if self.file.readinto(memoryview(self.room)[:end - begin]) != end - begin:
            raise ValueError("damaged model file")
        kind = KINDS[part["dtype"]]
        value = torch.frombuffer(self.room, dtype=kind, count=(end - begin) // kind.itemsize)
        return value.reshape(part["shape"]).to(device).to(dtype)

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


class Away:
    """Blocks of the big model that wait in a file until it is their turn.

    It works on one picture in 35, and there one block after the other, while all 30 of
    them lie on the card all the time: 5 GB of it, and as much of the PC's memory
    allowance. What is in a file counts for neither; Windows keeps it at hand in memory
    nobody else wants. Two have room on the card: while one works, the next comes in.
    """

    ROOMS = 2

    def __init__(self, path, device):
        self.path, self.device = path, device
        self.file = open(path, "wb")
        self.size, self.blocks = None, 0

    def send(self, block):
        """Writes a block away. They must be sent, and then used, in the model's order."""
        parts, begin = [], self.file.tell()
        for name, value in block.named_parameters():
            data = value.detach().cpu().contiguous().view(torch.uint8).numpy()
            parts.append((name, self.file.tell() - begin, data.nbytes, value.shape, value.dtype))
            self.file.write(data)
            self.file.write(bytes(-data.nbytes % 16))
        size = self.file.tell() - begin
        if self.size is None:
            self.size = size
            self.here = [torch.empty(size, dtype=torch.uint8, device=self.device) for _ in range(self.ROOMS)]
        if size != self.size:
            raise ValueError("blocks of different sizes")
        # Its place on the card never changes; what lies there does.
        number, self.blocks = self.blocks, self.blocks + 1
        for name, at, length, shape, kind in parts:
            put(block, name, self.here[number % self.ROOMS][at:at + length].view(kind).reshape(shape))
        block.register_forward_pre_hook(lambda *_: self.enter(number))
        block.register_forward_hook(lambda *_: self.leave())

    def begin(self):
        self.file.close()
        if self.blocks % self.ROOMS:
            raise ValueError("every block needs a room of its own")
        self.lane = torch.cuda.Stream(self.device)
        self.there, self.free = ([SimpleQueue() for _ in range(self.ROOMS)] for _ in range(2))
        self.turn = 0
        for room in range(self.ROOMS):
            Thread(target=self.keep_bringing, args=(room,), daemon=True).start()

    def keep_bringing(self, room):
        """Reads ahead for one of the two places, and fills it whenever it is free."""
        try:
            pinned = torch.empty(self.size, dtype=torch.uint8).pin_memory()
            with open(self.path, "rb", buffering=0) as file:
                for turn in count(room, self.ROOMS):
                    view, had = memoryview(pinned.numpy()), 0
                    file.seek(turn % self.blocks * self.size)
                    while had < self.size:
                        more = file.readinto(view[had:])
                        if not more:
                            raise ValueError("damaged model file")
                        had += more
                    free = self.free[room].get() if turn >= self.ROOMS else None
                    with torch.cuda.stream(self.lane):
                        if free is not None:
                            self.lane.wait_event(free)
                        self.here[room].copy_(pinned, non_blocking=True)
                        copied = self.lane.record_event()
                    copied.synchronize()  # before the next one is read into the same memory
                    self.there[room].put(None)
        except BaseException as error:
            self.there[room].put(error)

    def enter(self, number):
        if number != self.turn % self.blocks:
            raise ValueError("blocks used out of order")
        error = self.there[self.turn % self.ROOMS].get()
        if error is not None:
            raise error

    def leave(self):
        self.free[self.turn % self.ROOMS].put(torch.cuda.current_stream(self.device).record_event())
        self.turn += 1


class Model:
    @torch.no_grad()
    def __init__(self, wan_path, flash_path, away=0, away_path=None, device="cuda", dtype=torch.bfloat16):
        """`away`: how many of the big model's 30 blocks wait in the file `away_path`."""
        self.device, self.dtype = torch.device(device), dtype
        torch.backends.cuda.matmul.allow_bf16_reduced_precision_reduction = True
        torch.backends.cudnn.benchmark = True
        backends.force_backend(None)
        wan, flash = Weights(wan_path), Weights(flash_path)
        self.geometry = RelayGeometry(SCALE)
        config = dict(flash.config)
        with init_empty_weights():
            self.wan = WanTransformer3DModel.from_config({**wan.config, "temporal_context_frames": MEMORY})
            self.wan.lq_proj = self.wan.build_lq_proj(unshuffle=self.geometry.wan_unshuffle)
            self.wan.register_buffer("prompt_embeds", torch.empty(tuple(wan.parts["prompt_embeds"]["shape"])))
            self.flash = FlashVSRConditionNet.from_variant(config.pop("variant", "S"), **config)
        if set(self.wan.state_dict()) != set(wan.parts) or set(self.flash.state_dict()) != set(flash.parts):
            raise ValueError("not the model this was made for")
        for name in wan.parts:
            if not name.startswith("blocks."):
                put(self.wan, name, wan.read(name, self.device, dtype))
        self.away = Away(away_path, self.device) if away else None
        stay = len(self.wan.blocks) - away
        for i, block in enumerate(self.wan.blocks):
            for name in [name for name in wan.parts if name.startswith(f"blocks.{i}.")]:
                put(self.wan, name, wan.read(name, self.device, dtype))
            quantize_module_linears_(block, device=self.device, scale_dtype=dtype)
            if i >= stay:
                self.away.send(block)
            torch.cuda.empty_cache()
        for name in flash.parts:
            put(self.flash, name, flash.read(name, self.device, dtype))
        wan.close()
        flash.close()
        if self.away:
            self.away.begin()
        for module in (self.wan, self.flash):
            module.eval().requires_grad_(False)
            for name, value in list(module.named_buffers()):  # tables worked out at the start
                if value is not None and not value.is_meta and value.device != self.device:
                    put(module, name, value.to(self.device))
        torch.cuda.empty_cache()
        try:  # a fifth faster, where the compiler works
            for block in self.flash.backbone.blocks:
                block.feed_forward.compile(dynamic=False)
            for block in self.wan.blocks:
                block.ffn.compile(dynamic=False)
            torch._dynamo.config.suppress_errors = True
        except Exception:
            pass
        self.sampler = WanVSRPipeline(
            scheduler_config={"num_train_timesteps": 1000, "shift": 5.0},
            sampling={"execution_mode": "streaming", "num_inference_steps": 1, "timesteps": [1000], "guidance_scale": 1.0, "seed": 42,
                      "kv_cache_window_size": self.wan.temporal_context_frames},
        )
        self.sampler.prepare_streaming(model=self.wan, prompt_embeds=self.wan.prompt_embeds, device=self.device, compute_dtype=dtype)

    def stream(self):
        return Shot(wan_model=self.wan, flash_model=self.flash, wan_pipeline=self.sampler, prompt_embeds=self.wan.prompt_embeds,
                    device=self.device, compute_dtype=self.dtype, geometry=self.geometry, window_size=EVERY + 1, seed=42, tiling=TilingConfig())


class Shot(CollaborativeFrameStream):
    """One shot of the film. A new one is begun at every cut: carried over, faces of the
    scene before turned the next ones waxy."""

    def enhance(self, frames):
        """`frames`: (small, whole) pictures as uint8 3,h,w on the card, of one shot, in
        order; any number of them. Gives the finished ones as float 1,3,H,W, 0 to 1."""
        self.whole, self._tile_states = None, []

        def read():
            for index, (small, whole) in enumerate(frames):
                self.whole = whole
                yield InputFrame(index, small)

        try:
            for frame in self.frames(read()):
                yield frame.rgb.float().add_(1).mul_(0.5).clamp_(0, 1)
        finally:
            # What was remembered of this shot goes now, not whenever Python gets to it:
            # the next one would lie on the card beside it.
            for tile in self._tile_states:
                for cache in tile.wan_state.model_state.block_caches:
                    cache._storage = cache.key_value = None
            self._tile_states = []
            self.whole = None

    def _wan_latent(self, native, tiles, generator, height, width):
        # Asked for right after its frame was read, so `whole` is that frame's.
        h, w = self._shown[0] * SCALE, self._shown[1] * SCALE
        x = self.whole.unsqueeze(0).float() / 127.5 - 1
        if x.shape[-1] >= w:
            x = F.interpolate(x, size=(h, w), mode="area")
        else:
            x = F.interpolate(x, size=(h, w), mode="bicubic", align_corners=False).clamp(-1, 1)
        x = F.pad(x, (0, width * SCALE - w, 0, height * SCALE - h), mode="replicate").to(self.dtype)
        return self.pipeline.sample_streaming_latent_step(
            model=self.wan, lq_frame=x.unsqueeze(2), spatial_scale_factor=16, prompt_embeds=self.prompt, streaming_state=tiles[0].wan_state,
            generator=generator, device=self.device, compute_dtype=self.dtype)[:, :, 0].to(self.dtype)

    def prepare(self, height, width):
        self._shown = (height, width)
        super().prepare(height, width)
