"""M2b: Beat This! reference (PyTorch, minimal postprocessing) on a benchmark dataset, written in
the format of bench/results/m2/<method>/<dataset>.json so bench/score.py scores it alike.

    bench/.venv-beatthis/bin/python bench/beatthis/run.py gtzan final0

GTZAN is a fair test of `final0`/`small0` (excluded from their training); Ballroom is not.
"""
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import soundfile as sf
from beat_this.inference import File2Beats

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "bench/datasets/data"
dataset, checkpoint = sys.argv[1], sys.argv[2]
# Optional third argument: frames per model call (the reference uses 1500 = 30 s).
chunk = int(sys.argv[3]) if len(sys.argv) > 3 else 1500
model = File2Beats(checkpoint_path=checkpoint, device="cpu", dbn=False)
if chunk != 1500:
    import beat_this.inference as inference
    original = inference.split_predict_aggregate
    inference.split_predict_aggregate = lambda spect, chunk_size, border_size, overlap_mode, model: original(
        spect, chunk, border_size, overlap_mode, model)
annotations = sorted((DATA / "annotations" / dataset / "annotations" / "beats").glob("*.beats"))
results, failures = [], []
for path in annotations:
    track_id = path.stem
    if dataset == "gtzan":
        _, genre, number = track_id.split("_")
        audio = DATA / "gtzan/genres" / genre / f"{genre}.{number}.wav"
    else:
        name = track_id.removeprefix("ballroom_")
        audio = next((DATA / "ballroom/BallroomData").glob(f"*/{name}.wav"), None)
        genre = audio.parent.name if audio else ""
    try:
        duration = sf.info(str(audio)).duration
        started = time.perf_counter()
        beats, downbeats = model(str(audio))
        ms = (time.perf_counter() - started) * 1000
    except Exception as error:  # a broken clip (GTZAN has one)
        failures.append({"id": track_id, "error": str(error)})
        continue
    beats = [round(float(t), 5) for t in beats]
    downbeats = [round(float(t), 5) for t in downbeats]
    bpm = 60 / float(np.median(np.diff(beats))) if len(beats) > 1 else 0.0
    # Beats per bar: the most common count of beats between downbeats.
    counts = [sum(1 for b in beats if d0 <= b < d1) for d0, d1 in zip(downbeats, downbeats[1:])]
    meter = max(set(counts), key=counts.count) if counts else None
    results.append({
        "id": track_id, "dataset": dataset, "genre": genre, "durationSec": duration,
        "sourceRate": sf.info(str(audio)).samplerate, "decodeMs": 0, "analyzeMs": round(ms),
        "postMs": {"pulseMs": 0, "meterMs": 0, "gridMs": 0}, "heapMB": 0,
        "raw": {"bpm": bpm, "confidence": None, "beats": beats},
        "map": {"globalBpm": round(bpm, 2), "bpmCandidates": [round(bpm, 2), round(2 * bpm, 2), round(bpm / 2, 2)],
                "beatsPerBar": meter, "meterConfidence": 1.0, "phaseConfidence": 1.0,
                "suggestedMode": "follow", "sections": 1, "follow": beats, "fixed": beats, "downbeats": downbeats},
    })
    if len(results) % 100 == 0:
        print(f"  {len(results)} done", flush=True)
suffix = "" if chunk == 1500 else f"-chunk{chunk}"
out = ROOT / "bench/results/m2" / f"beatthis-ref-{checkpoint}{suffix}" / f"{dataset}.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps({"dataset": dataset, "method": f"beatthis-ref-{checkpoint}{suffix}",
                           "date": datetime.now(timezone.utc).isoformat(), "results": results, "failures": failures}))
print(f"done: {len(results)} analyzed, {len(failures)} failed -> {out}")
