"""Writes the parity fixture for Pulse's TypeScript log-mel spectrogram (M2b): Beat This!'s own
LogMelSpect on a deterministic 22.05 kHz test signal that the TS test generates the same way.

    bench/.venv-beatthis/bin/python bench/beatthis/fixture.py
"""
import json
from pathlib import Path

import numpy as np
import torch
from beat_this.preprocessing import LogMelSpect


def test_signal(n: int) -> np.ndarray:
    """Sines plus clicks plus Park–Miller noise (products stay exact in JS doubles), as in melspec.test.ts."""
    out = np.zeros(n, dtype=np.float64)
    state = 12345
    for i in range(n):
        state = (state * 48271) % 2147483647
        noise = state / 2147483647 * 2 - 1
        t = i / 22050
        click = 0.8 if i % 11025 < 40 else 0.0
        out[i] = 0.3 * np.sin(2 * np.pi * 220 * t) + 0.2 * np.sin(2 * np.pi * 3300 * t) + 0.05 * noise + click
    return out.astype(np.float32)


signal = test_signal(22050 * 3 + 123)
spect = LogMelSpect()(torch.from_numpy(signal)).numpy()
frames = [0, 1, 25, 77, 149, len(spect) - 1]
fixture = {"samples": len(signal), "frames": len(spect), "rows": {str(f): [round(float(v), 5) for v in spect[f]] for f in frames}}
out = Path(__file__).resolve().parents[2] / "src/core/analysis/beatthis/melspec.fixture.json"
out.write_text(json.dumps(fixture))
print(f"{len(spect)} frames, {len(frames)} rows -> {out}")
