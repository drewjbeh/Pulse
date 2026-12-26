"""Gate B, step 2: scores the personal set (SPEC §9.1, §9.2) with mir_eval.

    node bench/build.mjs && node bench/dist/personal.js
    bench/.venv/bin/python -I bench/score_personal.py [bench/results/personal/songs.json] [--out FILE]

The reference is the clicks the user exported after correcting the song. Beat and downbeat F as in
score.py (±70 ms, the first 5 s trimmed). A song is usable if it needed at most one global fix:
- by the user's edits, where the export lists them; or
- because the clicks as found, or after one global fix, match the reference: beat F and (where the
  reference has bars) downbeat F of at least MATCH_F over the whole song, nothing trimmed.
"""

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "bench"))  # python -I leaves the script's folder out

from mir_eval.beat import f_measure  # noqa: E402

from score import acc, beat_scores, fmt, tempo_of  # noqa: E402

MATCH_F = 0.95
SONGS_WANTED = 40
GATES = {"beat F": 0.85, "downbeat F": 0.60, "usable": 0.90}


# In the labels of all edits that say where beat 1 is (src/app/editor/EditPanel.svelte, App.svelte).
BAR_EDITS = ("ownbeat", "eter", "beat 1", "Bars of ", "Later bars ")


def times(clicks, downbeats=False):
    return np.array([c["t"] for c in clicks if not downbeats or c["barPos"] == 1], dtype=float)


def f_of(ref, est):
    return float(f_measure(ref, est)) if len(ref) and len(est) else 0.0


def score_song(song):
    ref, ref_down = times(song["reference"]["clicks"]), times(song["reference"]["clicks"], True)
    found = song["found"]
    out = {"title": song["title"], "source": song["source"], "found": found}
    for name in ("follow", "fixed"):
        out[name] = beat_scores(ref, times(found[name]))["f"]
    down = times(found["follow"], True)
    out["down"] = beat_scores(ref_down, down)["f"] if len(ref_down) and len(down) else None
    out["bpm"] = tempo_of(ref)
    out["acc1"] = acc(found["globalBpm"], out["bpm"], (1,))
    out["acc2"] = acc(found["globalBpm"], out["bpm"], (1, 2, 0.5, 3, 1 / 3))
    out["ref_meter"] = song["reference"]["meter"]

    # Whole-song match of what was found and of each single fix: the weaker of beats and downbeats.
    matches = []
    for variant in song["variants"]:
        beat = f_of(ref, times(variant["clicks"]))
        bars = f_of(ref_down, times(variant["clicks"], True)) if len(ref_down) else 1.0
        matches.append((min(beat, bars), variant["fix"]))
    as_found = matches[0][0]
    best, fix = max(matches, key=lambda m: m[0])  # the first of equals: as found, if nothing beats it
    net = song["net"]
    by_edits = net is not None and not net["local"] and len(net["global"]) <= 1
    out["net"] = net
    out["as_found"], out["best"], out["fix"] = as_found, best, fix
    out["right"] = as_found >= MATCH_F or (by_edits and not net["global"])
    out["usable"] = out["right"] or by_edits or best >= MATCH_F
    # Bars Pulse wasn't sure of and the user left alone: the reference may never have been checked.
    out["unchecked"] = (
        song["edits"] is not None
        and len(ref_down) > 0
        and found["phaseConfidence"] < 0.5
        and not any(word in e for e in song["edits"] for word in BAR_EDITS)
    )
    return out


def why(row):
    net = row["net"]
    if row["right"]:
        made = net["global"] + net["local"] if net else []
        return "right as found" + (f" (within tolerance; your edits: {len(made)})" if made else "")
    if net and not net["local"] and len(net["global"]) == 1:
        return net["global"][0]
    if row["usable"]:
        return row["fix"]
    note = f"no single fix (best {row['fix']}: {row['best']:.2f})"
    if net:
        parts = net["global"] + ([f"{len(net['local'])} local edits"] if net["local"] else [])
        note += f"; you made {', '.join(parts)}"
    return note


def mean(values):
    values = [float(v) for v in values if v is not None]
    return sum(values) / len(values) if values else None


def report(data):
    rows = [score_song(song) for song in data["results"]]
    if not rows:
        return "No songs to score.\n"
    n = len(rows)
    bars = [r for r in rows if r["down"] is not None]
    with_bars = [r for r in rows if r["ref_meter"] is not None]
    results = {
        "beat F": (mean(r["follow"] for r in rows), f"Follow, {n} songs"),
        "downbeat F": (
            mean(r["down"] for r in bars),
            f"{len(bars)} of the {len(with_bars)} songs with bars; Pulse shows none on the others",
        ),
        "usable": (mean(r["usable"] for r in rows), f"{sum(r['usable'] for r in rows)} of {n} songs"),
    }
    lines = ["## Gate B (personal set, §9.2)", ""]
    if n < SONGS_WANTED:
        lines += [f"**Provisional:** {n} of about {SONGS_WANTED} songs.", ""]
    lines += ["| | result | needs | | over |", "|---|---|---|---|---|"]
    for name, needed in GATES.items():
        value, over = results[name]
        percent = name == "usable"
        verdict = "–" if value is None else "**pass**" if value >= needed else "**fail**"
        lines.append(f"| {name} | {fmt(value, percent)} | ≥ {fmt(needed, percent)} | {verdict} | {over} |")
    lines += [
        "",
        f"Right as found: {sum(r['right'] for r in rows)} of {n}. Beat F in Fixed mode: "
        f"{fmt(mean(r['fixed'] for r in rows))}. Tempo: Acc1 {fmt(mean(r['acc1'] for r in rows), True)}, "
        f"Acc2 {fmt(mean(r['acc2'] for r in rows), True)}.",
        "",
        "## Songs",
        "",
        "| song | BPM found → yours | meter found → yours | meter / phase confidence | beat F Follow | Fixed | downbeat F | usable | how |",
        "|---" * 9 + "|",
    ]
    for r in sorted(rows, key=lambda r: (r["usable"], r["best"])):
        found = r["found"]
        meter = lambda m: "none" if m is None else str(m)
        title = r["title"].replace("|", "\\|") + ("" if r["source"] == "export" else " †")
        lines.append(
            f"| {title} | {found['globalBpm']:.1f} → {r['bpm']:.1f} | {meter(found['meter'])} → {meter(r['ref_meter'])} "
            f"| {found['meterConfidence']:.2f} / {found['phaseConfidence']:.2f} | {fmt(r['follow'])} | {fmt(r['fixed'])} "
            f"| {fmt(r['down'])} | {'yes' if r['usable'] else '**no**'} | {why(r).replace('|', '/')} |"
        )
    if any(r["source"] == "rerun" for r in rows):
        lines += ["", "† Analyzed again here: the export doesn't hold what Pulse found, or --rerun was given."]
    unchecked = [r["title"] for r in rows if r["unchecked"]]
    if unchecked:
        lines += ["", "**Check beat 1:** Pulse was unsure of the downbeat and it wasn't edited, so the "
                  "reference may be wrong: " + "; ".join(unchecked) + "."]
    for key, heading in (("failures", "Failed"), ("skipped", "Skipped")):
        if data[key]:
            lines += ["", f"## {heading}", ""]
            lines += [f"- {x if isinstance(x, str) else x['file'] + ': ' + x['error']}" for x in data[key]]
    return "\n".join(lines) + "\n"


def main():
    args = sys.argv[1:]
    out = None
    if "--out" in args:
        at = args.index("--out")
        out = args[at + 1]
        del args[at : at + 2]
    path = Path(args[0]) if args else ROOT / "bench/results/personal/songs.json"
    text = report(json.loads(path.read_text()))
    if out:
        Path(out).write_text(text)
    print(text)


if __name__ == "__main__":
    main()
