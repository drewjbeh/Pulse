#!/usr/bin/env bash
# Spike S4: copies bench/codecs (fixtures, song references) and the seed songs into Pulse's
# internal storage on the connected phone, where the WebView can fetch them through Capacitor's
# local server (/_capacitor_file_/data/user/0/app.pulse.metronome/files/codecs/...).
# Not /sdcard/Android/data: a folder the adb shell creates there first is owned by the shell, and
# the app can't read it. Needs the debug APK (run-as). Songs are stored as song-N.mp3 (manifest ids).
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/env.sh
PKG=app.pulse.metronome
shopt -s nullglob
put() { adb exec-in "run-as $PKG sh -c 'cat > files/codecs/$2'" < "$1"; }
adb shell "run-as $PKG sh -c 'rm -rf files/codecs && mkdir -p files/codecs/personal files/codecs/songs'"
cd bench/codecs
for f in *.wav *.aiff *.aifc *.mp3 *.m4a *.aac *.ogg *.opus *.webm *.flac manifest.json songs/*.f32; do
  put "$f" "$f"
done
node -e "for (const s of require('./manifest.json').songs) console.log(s.id + '\t' + s.file)" |
  while IFS=$'\t' read -r id file; do put "../personal/$file" "personal/$id.mp3"; done
adb shell "run-as $PKG du -sh files/codecs"
# M1 error fixtures (scripts/decode-matrix/error-fixtures.mjs), if generated.
if [ -d errors ]; then
  adb shell "run-as $PKG sh -c 'mkdir -p files/codecs/errors'"
  for f in errors/*; do put "$f" "$f"; done
fi
