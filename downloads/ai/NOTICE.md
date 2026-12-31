# What Remaster is built on

`relay/` is the inference code of **RelayVSR** by Xijun Wang, Xin Li, Zirui Lang, Suhang Yao,
Haoran Li and Zhibo Chen (<https://github.com/kopperx/RelayVSR>, Apache License 2.0), as
packaged and extended by **RelayVSR Studio** (<https://github.com/yunhyok/relayvsr-studio>,
Apache License 2.0). The Wan transformer in it is Copyright 2025 The Wan Team and The
HuggingFace Team; the fallback attention follows LightX2V. The license is in `relay/LICENSE`.

Changed for Neo: import paths; the keyframe model keeps only the picture before when its
memory is two pictures long (`models/wan/transformer.py`); a stream gives its memory back when
its shot ends (`runtime/streaming.py`). Everything outside `relay/` is Neo's own.

`vovr/` is made from the inference code of **VOVR** (<https://huggingface.co/VCLab-PolyU/VOVR>,
MIT License, Copyright (c) 2026 VOVR Authors; `vovr/LICENSE`). In it, the transformer
(`dit.py`) comes from **Wan** by the Alibaba Wan Team (Apache License 2.0), the encoder and
decoder (`codec.py`) from **TAEHV** (MIT License, Copyright (c) 2025 Ollin Boer Bohan), its
use of the copy in the decoder follows **FastVR** (Apache License 2.0), and `dino.py` is the
part it uses of **DINOv2** by Meta Platforms, Inc. and affiliates (Apache License 2.0).
Rewritten for Neo to only what is used, a chunk or a frame at a time; the pictures are the same.

`voice/` is made from the **Inworld Voice Isolator** (Copyright 2026 Inworld AI, Apache
License 2.0; `voice/LICENSE`), reduced to its network for speech. Its model was trained, among
others, on VocalSet and IndicVoices-R (CC BY 4.0) and VCTK (ODC-By 1.0).

The echo removal in `sound.py` is Neo's own form of Weighted Prediction Error (Nakatani et al.,
2010). The motion in `carry.py` is found by OpenCV (Apache License 2.0); the search for it in
`between.py` is Neo's own form of the method of Lucas and Kanade (1981).

**NVIDIA Video Effects** (`nvidia-vfx`, Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES), which
makes clean films larger, is not part of Neo either. It is proprietary: the setup downloads it from
NVIDIA (<https://pypi.nvidia.com/nvidia-vfx/>) to the PC it is used on, unchanged and only once it is asked for,
and there it is used under the
[NVIDIA Software License Agreement](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-software-license-agreement/),
which lies beside it with the notices of what it contains (`nvidia_vfx-*.dist-info/licenses`).

The models themselves are not part of Neo. The setup downloads them from their authors' pages
and checks them against fixed checksums (`setup.json`); `convert.py` makes one lean file of
VOVR's and DINOv2's.
