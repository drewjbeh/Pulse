"""M2b: exports Beat This! (CPJKU) checkpoints to ONNX and checks them against PyTorch.

    bench/.venv-beatthis/bin/python bench/beatthis/export.py [final0 small0 ...]

The model maps a log-mel spectrogram chunk (1, T, 128), T ≤ 1500 frames at 50 fps, to beat and
downbeat logits (1, T). Writes bench/beatthis/models/<name>.onnx (git-ignored) and prints size,
parity and speed.
"""
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
from beat_this.inference import load_model

OUT = Path(__file__).resolve().parent / "models"
OUT.mkdir(exist_ok=True)


class Wrapper(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, spect):
        out = self.model(spect)
        return out["beat"], out["downbeat"]


for name in sys.argv[1:] or ["final0", "small0"]:
    model = Wrapper(load_model(name, "cpu")).eval()
    params = sum(p.numel() for p in model.parameters())
    example = torch.randn(1, 1500, 128)
    path = OUT / f"{name}.onnx"
    torch.onnx.export(
        model,
        (example,),
        str(path),
        input_names=["spect"],
        output_names=["beat", "downbeat"],
        dynamic_axes={"spect": {1: "frames"}, "beat": {1: "frames"}, "downbeat": {1: "frames"}},
        opset_version=17,
        dynamo=False,
    )
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    worst = 0.0
    for frames in (1500, 777, 300):
        x = torch.randn(1, frames, 128) * 2 + 3
        with torch.inference_mode():
            beat, down = model(x)
        ob, od = session.run(None, {"spect": x.numpy()})
        worst = max(worst, float(np.abs(ob - beat.numpy()).max()), float(np.abs(od - down.numpy()).max()))
    started = time.perf_counter()
    for _ in range(3):
        session.run(None, {"spect": example.numpy()})
    ms = (time.perf_counter() - started) / 3 * 1000
    print(f"{name}: {params / 1e6:.1f} M parameters, {path.stat().st_size / 1e6:.1f} MB, "
          f"max |ONNX − torch| {worst:.2e} logits, {ms:.0f} ms per 30 s chunk (desktop CPU)")
