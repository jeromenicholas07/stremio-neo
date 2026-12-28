# What Remaster is built on

`relay/` is the inference code of **RelayVSR** by Xijun Wang, Xin Li, Zirui Lang, Suhang Yao,
Haoran Li and Zhibo Chen (<https://github.com/kopperx/RelayVSR>, Apache License 2.0), as
packaged and extended by **RelayVSR Studio** (<https://github.com/yunhyok/relayvsr-studio>,
Apache License 2.0). The Wan transformer in it is Copyright 2025 The Wan Team and The
HuggingFace Team; the fallback attention follows LightX2V. The license is in `relay/LICENSE`.

Changed for Neo: import paths; the keyframe model keeps only the picture before when its
memory is two pictures long (`models/wan/transformer.py`); a stream gives its memory back when
its shot ends (`runtime/streaming.py`). Everything outside `relay/` is Neo's own.

The model itself is not part of Neo. The setup downloads it from its authors' page
(`kopper/RelayVSR` on Hugging Face) and checks it against a fixed checksum.
