"""Scores M2 benchmark results (SPEC §9.1, §9.2) with mir_eval.

    bench/.venv/bin/python bench/score.py bench/results/m2/<method>/<dataset>.json ... [--out FILE]

Per track, against the annotations (bench/datasets/data/annotations, CPJKU beat_this_annotations):
- beats: F-measure (±70 ms), CMLt and AMLt, after mir_eval's usual trimming of the first 5 s, for
  Essentia's raw beats and Pulse's Follow (normalized tracked beats) and Fixed (section grids);
- tempo: Acc1 (±4%) and Acc2 (also ×2, ×½, ×3, ×⅓), against the median annotated interval;
- downbeats: F-measure, and meter accuracy (3 against 4 beats per bar) where Pulse shows bars.
Prints a Markdown report by dataset and genre, with gate A (§9.2) marked.
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

import mir_eval
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
ANNOTATIONS = ROOT / "bench/datasets/data/annotations"
GATE_BEAT_F = 0.85
GATE_ACC2 = 0.95


def reference(dataset: str, track_id: str):
    path = ANNOTATIONS / dataset / "annotations" / "beats" / f"{track_id}.beats"
    rows = [line.split() for line in path.read_text().splitlines() if line.strip()]
    beats = np.array([float(r[0]) for r in rows])
    positions = [int(float(r[1])) for r in rows if len(r) > 1]
    downbeats = np.array([float(r[0]) for r in rows if len(r) > 1 and int(float(r[1])) == 1])
    # Beats per bar: the most common bar length (highest position before each downbeat).
    lengths = []
    for i, p in enumerate(positions[1:], 1):
        if p == 1 and positions[i - 1] > 1:
            lengths.append(positions[i - 1])
    meter = max(set(lengths), key=lengths.count) if lengths else None
    return beats, downbeats, meter


def tempo_of(beats: np.ndarray) -> float:
    return 60 / float(np.median(np.diff(beats))) if len(beats) > 1 else 0.0


def acc(estimate: float, ref: float, factors) -> bool:
    return ref > 0 and any(abs(estimate / (ref * f) - 1) <= 0.04 for f in factors)


def beat_scores(ref: np.ndarray, est: list) -> dict:
    ref_t = mir_eval.beat.trim_beats(ref)
    est_t = mir_eval.beat.trim_beats(np.array(est, dtype=float))
    f = mir_eval.beat.f_measure(ref_t, est_t)
    _, cmlt, _, amlt = mir_eval.beat.continuity(ref_t, est_t)
    return {"f": f, "cmlt": cmlt, "amlt": amlt}


def score_track(r: dict) -> dict:
    ref, ref_down, ref_meter = reference(r["dataset"], r["id"])
    ref_tempo = tempo_of(ref)
    m = r["map"]
    out = {"dataset": r["dataset"], "genre": r["genre"], "minutes": r["durationSec"] / 60}
    for name, est in (("raw", r["raw"]["beats"]), ("follow", m["follow"]), ("fixed", m["fixed"])):
        for key, value in beat_scores(ref, est).items():
            out[f"{name}_{key}"] = value
    out["acc1"] = acc(m["globalBpm"], ref_tempo, (1,))
    out["acc2"] = acc(m["globalBpm"], ref_tempo, (1, 2, 0.5, 3, 1 / 3))
    out["raw_acc1"] = acc(r["raw"]["bpm"], ref_tempo, (1,))
    # FR-A4: the right tempo is among the one-tap candidates.
    out["candidate_hit"] = any(acc(c, ref_tempo, (1,)) for c in m["bpmCandidates"])
    out["bars"] = m["beatsPerBar"] is not None
    out["accent"] = out["bars"] and m["phaseConfidence"] >= 0.5
    out["meter_ok"] = m["beatsPerBar"] == ref_meter if out["bars"] and ref_meter else None
    out["down_f"] = (
        mir_eval.beat.f_measure(mir_eval.beat.trim_beats(ref_down), mir_eval.beat.trim_beats(np.array(m["downbeats"])))
        if len(ref_down) and out["bars"]
        else None
    )
    out["fixed_suggested"] = m["suggestedMode"] == "fixed"
    out["analyze_s_per_min"] = r["analyzeMs"] / 1000 / max(out["minutes"], 1e-9)
    out["post_ms"] = sum(r["postMs"].values())
    return out


def mean(rows, key):
    values = [row[key] for row in rows if row[key] is not None]
    return (sum(float(v) for v in values) / len(values), len(values)) if values else (None, 0)


def fmt(value, percent=False):
    if value is None:
        return "–"
    return f"{100 * value:.1f}%" if percent else f"{value:.3f}"


COLUMNS = [
    ("tracks", None),
    ("beat F raw", "raw_f"),
    ("beat F Follow", "follow_f"),
    ("beat F Fixed", "fixed_f"),
    ("CMLt", "follow_cmlt"),
    ("AMLt", "follow_amlt"),
    ("Acc1", "acc1"),
    ("Acc2", "acc2"),
    ("tempo in chips", "candidate_hit"),
    ("bars shown", "bars"),
    ("meter right", "meter_ok"),
    ("downbeat F", "down_f"),
    ("accent on", "accent"),
    ("Fixed suggested", "fixed_suggested"),
]
PERCENT = {"acc1", "acc2", "candidate_hit", "bars", "meter_ok", "accent", "fixed_suggested"}


def table(groups: dict) -> list:
    lines = ["| | " + " | ".join(c for c, _ in COLUMNS) + " |", "|---" * (len(COLUMNS) + 1) + "|"]
    for name, rows in groups.items():
        cells = []
        for _, key in COLUMNS:
            if key is None:
                cells.append(str(len(rows)))
                continue
            value, n = mean(rows, key)
            cell = fmt(value, key in PERCENT)
            if key == "meter_ok" and n:
                cell += f" ({n})"
            cells.append(cell)
        lines.append(f"| {name} | " + " | ".join(cells) + " |")
    return lines


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    out_path = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    if out_path:
        args = [a for a in args if a != out_path]
    report = []
    gate_rows = defaultdict(list)
    for path in args:
        data = json.loads(Path(path).read_text())
        rows = [score_track(r) for r in data["results"]]
        method = data["method"]
        gate_rows[method] += rows
        by_genre = defaultdict(list)
        for row in rows:
            by_genre[row["genre"]].append(row)
        report += [f"## {data['dataset']}, {method} ({len(rows)} tracks, {len(data['failures'])} failed)", ""]
        report += table({"**all**": rows, **dict(sorted(by_genre.items()))})
        speed, _ = mean(rows, "analyze_s_per_min")
        post, _ = mean(rows, "post_ms")
        report += ["", f"Essentia: {speed:.2f} s per minute of audio (one thread). Post-processing: {post:.0f} ms per track.", ""]
    report += ["## Gate A (beats and tempo, §9.2)", ""]
    for method, rows in gate_rows.items():
        f, _ = mean(rows, "follow_f")
        acc2, _ = mean(rows, "acc2")
        verdict = lambda ok: "**pass**" if ok else "**fail**"
        report.append(
            f"- {method}: beat F {fmt(f)} (needs ≥ {GATE_BEAT_F}: {verdict(f >= GATE_BEAT_F)}), "
            f"Acc2 {fmt(acc2, True)} (needs ≥ {GATE_ACC2:.0%}: {verdict(acc2 >= GATE_ACC2)}), over {len(rows)} tracks"
        )
    text = "\n".join(report) + "\n"
    if out_path:
        Path(out_path).write_text(text)
    print(text)


if __name__ == "__main__":
    main()
