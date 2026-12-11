#!/usr/bin/env bash
# M2 benchmark data (SPEC §9.1), local only, into bench/datasets/data/ (git-ignored):
# - Ballroom audio from MTG (the official ISMIR 2004 archive, 1.45 GB, 698 excerpts);
# - GTZAN audio from the public Hugging Face copy marsyas/gtzan (the original is no longer
#   distributed; the user chose this copy, 2026-12-11);
# - beat and downbeat annotations for both from CPJKU/beat_this_annotations (pinned commit).
# Re-running skips what is already there.
set -euo pipefail
cd "$(dirname "$0")/data"
fetch() { [ -s "$2" ] || curl -fsSL -A "Mozilla/5.0" --retry 3 -o "$2.part" "$1" && { [ -s "$2" ] || mv "$2.part" "$2"; }; }

mkdir -p ballroom gtzan
fetch http://mtg.upf.edu/ismir2004/contest/tempoContest/data1.tar.gz ballroom/data1.tar.gz
[ -d ballroom/BallroomData ] || tar xzf ballroom/data1.tar.gz -C ballroom
fetch https://huggingface.co/datasets/marsyas/gtzan/resolve/main/data/genres.tar.gz gtzan/genres.tar.gz
[ -d gtzan/genres ] || tar xzf gtzan/genres.tar.gz -C gtzan

if [ ! -d annotations ]; then
  git clone --quiet --depth 1 https://github.com/CPJKU/beat_this_annotations annotations
fi
git -C annotations rev-parse HEAD > annotations.commit
echo "audio: $(find ballroom/BallroomData -name '*.wav' | wc -l) Ballroom, $(find gtzan/genres -name '*.au' -o -name '*.wav' | wc -l) GTZAN"
echo "annotations: $(cat annotations.commit)"
