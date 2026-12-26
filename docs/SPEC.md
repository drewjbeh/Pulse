# Pulse — Technical Specification

**Status:** v0.23 · 2026-12-26 · ready for implementation; see [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
**Scope:** Offline smart metronome for practicing musicians. It detects tempo, beats and downbeats in an audio file, builds a click track that follows them, lets you practice with it (loop, slow down, count-in), and exports the click alone or mixed with the original audio.

> Items tagged **[D#]** are confirmed decisions; **[Q#]** are still open. See §12.

### Changelog
- **v0.23:** Beat 1 by hand (FR-E8): single beats can be made beat 1 or no longer, regular bars counted from any beat on, and all later bars shifted, for songs where the analysis finds bars of the wrong length. The other edits now keep uneven bars. "Open with Pulse" and sharing are specified (FR-I1). Drum removal is planned for a later release ([DRUM_REMOVAL.md](DRUM_REMOVAL.md)).
- **v0.22:** Interface (M6b, §8). Songs, practice, edit and export are views of their own instead of one long page, next to each other where there is room; a stage view shows the beat in large. The loop's ends can be dragged in the waveform (FR-P1). The screen stays on while a song plays. The export panel says how long and large the file will be. Fonts (Barlow) are bundled.
- **v0.21:** Full export (M5, §4.6, §6.5). MP3 (**D10 decided:** wasm-media-encoders), 24-bit WAV, sample rates, the loop as range, count-in, practice speed, MIDI, CSV and Audacity labels. One file per export: the *extras* are formats of their own, with the same range, speed and count-in, so a MIDI file lines up with the audio (§7). Every export is placed by the code of practice playback and equals it to the sample. A look-ahead limiter at −1 dBFS replaces scaling the whole file down (FR-X6). Slowed-down exports are stretched in up to four workers whose segments join bit for bit (FR-X5): 3.6 s instead of 14.3 s for four minutes at 50% on the desktop; 12.7 s on the Pixel, saving included (NFR-4: 15 s). The save dialog comes before rendering, because browsers show one only shortly after a click (FR-X7). The default volumes are now music −3 dB, click 0 dB (FR-E2).
- **v0.20:** Practice playback (M4, §4.4, §6.5). The music, the click, the loop and the count-in play in one AudioWorklet; a new speed, loop or position takes over without a gap, because a second stretcher is primed while the first plays on. At 100% the song plays unprocessed. The loop the user chose is kept as chosen and snapped to the bars anew after every edit (FR-P1, §7). With a count-in, playback starts on a bar (FR-P3). Rubber Band's early onsets (−7 ms at 50% on synthetic drums) are **not** corrected: on six real songs the median was 0–2 ms, so a correction would add an error. On the Pixel: no underruns while playing at 50–125% (one is possible in the first seconds after opening a song, §11), and a 15-minute song stays within NFR-6.
- **v0.19:** Changes from the Pixel check of saved songs. A song is saved a quarter of a second after the first unsaved change, so a run of quick edits can't put the save off (FR-S1). In the APK a picked file is read once into Pulse's own memory: another app's document costs about 50 ms per read, 50 s for a 15-minute WAV. Re-analysis uses Pulse's copy of the audio, so the file may be deleted. The storage display counts the audio copies and the device's free space, which WebView leaves out (FR-S3). The engine is warmed up on the home screen only when there are no saved songs, to keep reopening a long song within NFR-6. Back in the APK closes the song instead of the app.
- **v0.18:** Saved songs (M6, FR-S1–S3), built before M4 so corrections for gate B can't be lost. A session is saved a quarter of a second after a change, and at once when the page is hidden or closed. Safari drops the database writes of a closing page, so what isn't saved by then also goes to localStorage, and from there to the database at the next start. It keeps the analysis too, so reopening a song only decodes it again. A failed save is tried again until it succeeds, and a song whose edits can't be saved stays open until the user chooses to leave without saving. A file Pulse knows (by its size and a hash of both ends and 32 pieces in between) continues its session; that is also how a song whose audio copy is missing is relinked. A song can be open in one tab at a time. §7's session model updated to what is stored.
- **v0.17:** Editing on the phone (first hands-on pass). A touch on the waveform moves the playhead unless *Edit beats* is chosen: in a whole-song view the beats lie a few pixels apart, and a tap meant for the playhead grabbed a beat (FR-E4). Each section has its own downbeat shift and ×½ ×2, for a bar that moves after a break (FR-E5).
- **v0.16:** Re-tracking for Beat This! (M3, `docs/bench/2026-12-13-m3-retrack.md`). Its peak picking clicked two or three times within a beat where the model was unsure, and its downbeats came and went (*Nomad*, *Laid to Rest*). Pulse now re-tracks on the model's frame activations: dynamic programming over the beat activation plus a drum-onset envelope, and a bar tracker over the downbeat activation (FR-A3, FR-A9). GTZAN: Acc2 96.2% (gate A passes), beat F 0.890, downbeat F 0.771. The phase confidence is now the downbeat clarity, so the accent starts on less often (75% of GTZAN), but when it is on it is more often right. The tap-tempo hint also picks ×2/3 or ×3/2 of the model's level (FR-A6): triplet feel can make the model count quarter-note triplets, and choosing that level from the drums broke more songs than it fixed. The ×2/3 and ×3/2 tempo chips re-track the same way, instantly (FR-E3).
- **v0.15:** Beat This! memory work (`docs/bench/2026-12-11-m2b-beat-this.md`): 1000-frame chunks and ONNX Runtime's `simple` buffer cache cut the app process's GPU peak from 2.1 to about 1.0 GB for a 4-minute song, for 0.002 of beat F (GTZAN 0.883). **Q16 decided: NFR-6 restated** as a measured budget on the Pixel 6 Pro, < 1.2 GB renderer and < 1.1 GB app process for 15 minutes (measured 1 100 / 1 041 MB). Memory now counts the app process too, where WebView's GPU work runs on Android.
- **v0.14:** **D5 changed: Beat This! `small0`** is the beat engine (M2/M2b; `docs/bench/2026-12-11-m2-gate-a.md`, `docs/bench/2026-12-11-m2b-beat-this.md`), run with ONNX Runtime's native WebGPU backend in the analysis worker; Essentia `degara` where there is no WebGPU. GTZAN beat F 0.885 (Essentia 0.80–0.81), downbeat F 0.77 (0.42–0.44); about 12–13 s for a 4-minute song on the Pixel. Its downbeats are used directly; two-beat bars read as 4/4 with Pulse's heuristic choosing beat 1 (FR-A3, Q15). **Open: memory** (850–930 MB on the Pixel against NFR-6's 600, §11).
- **v0.13:** **Q15 decided:** separate meter and phase confidences. A clear 4/4 with an unclear downbeat (beat 1 against beat 3) keeps its bars with the accent off by default, instead of falling back to beats only (FR-A3, FR-A7, FR-C5, §7). On the seed songs: bars on 4 of 6 (was 2). Features are now floored relative to each frame's level and weighted by how much they vary, so a track without rhythm can't produce a confident meter.
- **v0.12:** M1 post-processing (`core/analysis/post/`): pulse-level consistency, downbeats and meter, tempo sections, mode suggestion and tempo candidates, run in the analysis worker. Meters 3 and 4 are compared, and 2/4 reads as 4/4 (FR-A3). The BeatMap keeps the FR-A9 alternatives (§7).
- **v0.11:** Changes from the M1 streaming-decode prototype (see `docs/spikes/2026-12-10-m1-streaming-decode.md`):
  - **D9 decided: hybrid decode.** Long compressed files (Opus from 3 minutes, AAC/M4A from 4, others from 5; on WebKit everything WebCodecs decodes) stream through Mediabunny + WebCodecs into the analysis and playback copies. 15-minute files peak at +360 to +460 MB above the page's baseline on the Pixel (550–660 MB in all, §11). Shorter files use `decodeAudioData`, which is 2–4× faster there (§6.3, §12);
  - the streaming path trims priming and padding from the container's own gapless information, because Mediabunny keeps end padding, assumes FFmpeg's MP3 decoder delay and halves HE-AAC priming. It then matches `decodeAudioData` and ffmpeg to the sample (§6.3);
  - the playback copy is 16-bit at the source rate, one or two channels (§6.3).
- **v0.10:** Changes from spike S5 (MP3 encoders in Chrome, WebKit and the Pixel 6 Pro; see `docs/spikes/2026-12-10-s5-mp3.md`):
  - MP3 export uses **wasm-media-encoders** (LAME 3.100 in WASM) in the export worker, proposed as D10 (FR-X2, §6.2, §12);
  - no browser LAME build writes a correct gapless tag, so Pulse writes its own (`mp3-tag.ts`). Its MP3s then decode exact in Chromium and WebKit, matching the tag the `lame` CLI writes (FR-X2);
  - WebKit puts about 1 in 170 MP3s one frame early, from any encoder including `lame`. The cause is known: padding over a frame plus a frame count one past a multiple of about 2 s. The export avoids it with up to 12 ms of trailing silence (FR-X2). That also explains S4's unexplained WebKit shift (§6.3).
- **v0.9:** Changes from spike S4 (codec matrix on desktop Chrome, WebKit and the Pixel 6 Pro; see `docs/spikes/2026-12-08-s4-codecs.md`):
  - all FR-I2 formats decode everywhere except AIFF (Chrome, WebView, Firefox) and ALAC (all but Safari). Pulse reads WAV and AIFF itself; ALAC gets a named error; every error names the format from Pulse's own sniffing, because the platforms only say `EncodingError` (FR-I2);
  - `decodeAudioData` of a 15-minute file peaks at +640 to +1 480 MB on the Pixel, which fails NFR-6. Long files get a streaming decode, WebCodecs plus a demuxer, proposed as D9 and decided in M1 (§6.3, §12);
  - the length limit is checked before decoding and again after; a decode that comes back short or never finishes is reported (FR-I3, §6.3);
  - new risks: WebKit decodes long AAC files in roughly quadratic time; decoder timing offsets affect beat-data exports (§11).
- **v0.8:** Changes from spike S2 (time-stretch on desktop and the Pixel 6 Pro; see `docs/spikes/2026-12-08-s2-time-stretch.md`):
  - **D6 decided: Rubber Band R2** (rubberband-wasm, GPL) in our own AudioWorklet processor. The user's listening test preferred it clearly, especially at 50%. Signalsmith Stretch is the fallback (§6.2, §12);
  - the same processor synthesizes the click; practice playback uses the `'playback'` latency setting; Rubber Band is primed step by step during a lead-in (§6.5);
  - the song held in the worklet counts against NFR-6 (§6.5);
  - new risks: practice-speed export misses NFR-4 with one worker, and a dropout early in playback was seen on the Pixel (§11).
- **v0.7:** Changes from spike S1 (Essentia.js on desktop and the Pixel 6 Pro; see `docs/spikes/2026-12-07-s1-essentia.md`):
  - fast tempos are reached by doubling Essentia's half-tempo beats, not by raising `maxTempo`. With the default range Essentia counts drums at half tempo from about 165 BPM, and nothing tracks a pulse above about 200 BPM (FR-A8);
  - the tap-tempo hint targets half the tapped tempo above 200 BPM (FR-A6);
  - Essentia's parameter limits (including a 20 BPM minimum range), and a "no tempo" result for silence and degenerate output (§6.4);
  - the memory finding: multifeature needs about 1.08 GB for a 15-minute song, so it fails NFR-6 until M2's optimization. The worker is terminated after each analysis (§6.4). NFR-6's MB are decimal (10⁶ bytes);
  - an early read on the speed and memory gate (§9.2).
- **v0.6:** Changes from the M0 scaffold review and the first Pixel 6 Pro run:
  - NFR-1 now states what the CSP covers, and that the e2e test enforces the rest;
  - the accessibility requirement is back (NFR-10);
  - engine confidence may be missing (`null`), in which case Pulse computes its own (§6.4);
  - Essentia must run in a URL-loaded worker (§6.4);
  - playback stretches inside the AudioWorklet, without SharedArrayBuffer, because the Android app can't be cross-origin isolated (§6.5).
- **v0.5:** Changes for your genres (rock, metal including death, groove and deathcore, indie, britrock, punk):
  - a wider tempo range (FR-A8);
  - pulse-level consistency, so half-time and double-time passages don't flip the click (FR-A9);
  - automatic tempo sections in Fixed mode;
  - ×½ and ×2 on a selected range;
  - a snare-backbeat feature in the downbeat heuristic;
  - personal test set composition and annotation rules (§9.1), with results reported per genre (§9.2).
- **v0.4:** Added a **downbeat accent on/off** switch (FR-C5) and a **beats-only** meter for songs whose bar structure isn't known (FR-A7). The detected meter now has its own confidence, which sets the accent default. A weak downbeat result no longer forces the ONNX path (§9.2).
- **v0.3:** Engine: Essentia.js runs the whole v1 pipeline. A benchmark gate (§9.2) decides whether to optimize it or add an ONNX model. Downbeat and meter detection is our own heuristic, because Essentia has none. The analysis copy is 44.1 kHz, because Essentia requires it. Svelte chosen. Export at practice speed confirmed. Live mic confirmed for v2. Performance targets set against a Google Pixel 6 Pro.
- **v0.2:** Confirmed: web app + Android APK from one codebase; personal use, so licenses are no longer a constraint; Fixed and Follow tempo modes; drummer/musician practice as the primary use case; per-beat editing in v1; loop, slow-down and count-in in v1; MP3, MIDI and marker exports; saved sessions; songs up to 15 min. Removed from v1: import of audio from video, FLAC export.
- **v0.1:** Initial draft.

---

## 1. Goals

| # | Goal |
|---|------|
| G1 | Import a local audio file and estimate its **tempo (BPM)**, **beat positions**, **downbeats / meter**, and a **confidence** score. |
| G2 | Generate a **click track** aligned to those beats, with an accented downbeat and optional subdivisions. |
| G3 | Let the user **audition and correct** the result, from global fixes down to single beats. |
| G4 | **Practice:** loop a section, slow it down without changing pitch, and add a count-in. |
| G5 | **Export** the click alone, the click mixed with the original, or a split stereo file, plus MIDI and beat markers. |
| G6 | Run **fully offline**: after installation, no network access. No accounts and no telemetry. |
| G7 | Run on **desktop browsers and Android** from a single codebase. |

## 2. Non-goals (v1)

- Real-time beat tracking from a live microphone (**v2**).
- Warping or quantizing the original audio to a fixed grid. Slowing it down uniformly for practice *is* in scope (§4.4).
- Importing audio from video files (MP4, MOV, MKV) and exotic formats (WMA, AC3). Moved to v2 because it needs ffmpeg.wasm.
- FLAC export.
- Stem separation (planned after v1, drums first: [DRUM_REMOVAL.md](DRUM_REMOVAL.md)), chord or key detection, cloud sync, accounts, and an iOS-native build.
- Public distribution. Pulse is for personal use, so app-store compliance and license auditing are out of scope.

## 3. Users

**Primary:** a drummer or musician practicing. They load a song, get a click that follows it, and practice sections with the click, slowed down when needed.
**Secondary, supported at low extra cost:** performers who want a split-stereo in-ear file; DAW users who want MIDI and markers.

## 4. Functional requirements

### 4.1 Import
- **FR-I1** Import with a file picker, drag-and-drop (desktop), or the Android "Open with Pulse" / share target (APK). A file from another app is copied into Pulse's cache before it is opened, because the other app may take it back. It opens at once if nothing goes on; during an export, an analysis or the opening of another song, or if it took a while to arrive, Pulse asks first. If several arrive, the latest counts. A file that arrives incomplete is refused, as far as the other app tells its size or an error.
- **FR-I2** Formats: **WAV, MP3, AAC/M4A, OGG Vorbis, Opus, FLAC, AIFF**. Compressed formats are decoded by the platform (§6.3); Pulse parses WAV and AIFF/AIFF-C itself (integer, float and G.711 µ-law/A-law samples), because Chrome and the WebView can't decode AIFF (S4). ALAC (Apple Lossless in M4A) is accepted only where the platform decodes it (Safari). Supported formats are tested on each platform (`scripts/codec-matrix/`). An unsupported or broken file shows a clear error that names the format, which Pulse recognizes from the file's first bytes: the platforms report every failure as the same `EncodingError`. Files that aren't audio say what they are ("This is a MIDI file …"); a file cut short (an MP3 whose tag promises more, an M4A without its index) is reported as incomplete.
- **FR-I3** Maximum length **15 minutes**. Longer files are rejected with a message before decoding (from the file header or an `<audio>` element's metadata), and the decoded length is checked again afterwards.
- **FR-I4** Show the file's metadata (duration, sample rate, channels) and a waveform overview.

### 4.2 Analysis
- **FR-A1** Output a **BeatMap** (§7): beat times, downbeat flags, beat-in-bar index, tempo and meter sections, global BPM and confidence.
- **FR-A2** **[D2] Two tempo modes.** The user can switch between them at any time.
  - **Fixed grid:** one constant BPM plus a phase offset (least-squares fit to the detected beats). If the tempo changes in steps (e.g. a slower middle section or a tempo change into a breakdown), change-point detection on the beat intervals splits the song into **tempo sections**, each with its own constant BPM and phase. Each section must last at least 8 bars, and its tempo must differ from its neighbours by at least 3%.
  - **Follow:** beat-by-beat timing that tracks drift and rubato.
  - **Auto-suggest:** if the beat-to-beat tempo deviation stays below a threshold (e.g. a standard deviation of ≤ 1.5% of the inter-beat interval), suggest Fixed; otherwise suggest Follow.
- **FR-A3** Detect the meter, at least telling 3/4 from 4/4, using Pulse's downbeat heuristic (§6.4). It compares 3 and 4 beats per bar; 2/4 reads as 4/4, because in a duple meter beats 1 and 3 differ only by bar-level cues, which is what the 4/4 phase decides (M1). Odd meters (5/4, 7/8, …) and compound meters (6/8, 12/8) are never detected; you set those by hand. The result includes two confidences (0–1): the **meter confidence**, how clearly the best meter beats the other one, and the **phase confidence**, how clearly the downbeat beats the other placements in that meter (usually beat 1 against beat 3 in 4/4, which dense mixes often leave unclear) **[Q15 — decided 2026-12-11]**. With Beat This! (D5), the bars come from its downbeat activation instead (§6.4). A Viterbi path over meter 3 or 4 and position in the bar keeps a bar running unless the evidence outweighs breaking it, so a stray downbeat is ignored and a lasting change is followed. The meter confidence is the share of beats in the main meter; the phase confidence is beat 1's mean activation against the strongest other position.
- **FR-A7** **Beats-only meter:** the meter can be set to *none*, which means beats without bars. It is used automatically when the meter confidence is below a threshold (initially 0.5, tuned in the benchmark); an unclear downbeat alone keeps the bars, and can be chosen by hand at any time, for example for odd-meter songs you don't want to annotate. With beats only:
  - the ruler shows beat numbers instead of bar numbers, and loops snap to beats instead of bars;
  - count-in is given in beats (4 or 8) instead of bars;
  - MIDI export writes no time-signature event, so DAWs assume 4/4, and the CSV `bar` column is left empty.
- **FR-A4** Offer **alternative tempo candidates** (×½, ×2, ×⅔, ×3⁄2) as one-tap fixes.
- **FR-A5** Analysis runs in a Web Worker and shows its current stage. It can be cancelled (the worker is terminated).
- **FR-A6** Optional tap-tempo hint: re-analyze with the tempo range narrowed to ±15% of the tapped BPM. Essentia follows such a hint directly up to 200 BPM (spike S1). Above 200 BPM it can't track the tapped tempo at all (FR-A8), so the hint narrows the range around half the tapped tempo, and Pulse doubles the result. Every range is widened to at least 20 BPM, Essentia's minimum (§6.4). Beat This! takes no range: its result moves to the level nearest the hint, i.e. ×1, ×2/3 or ×3/2 of its own tempo (re-tracked there, with the drums placing the beat), then ×2 or ×½ (M3). The model's own level stays as an alternative (FR-E3).
- **FR-A8** **Tempo range 40–260 BPM** at the counted (quarter-note) pulse. Fast punk, thrash and blast-beat passages go beyond what Essentia tracks by default. Spike S1 found this on synthetic drums:
  - with the default range of 40–208 BPM, Essentia mostly counts tempos from about 165 BPM at half tempo;
  - a tap-tempo hint that raises `minTempo` tracks directly up to 200 BPM (FR-A6);
  - above about 200 BPM nothing tracks directly. Raising `maxTempo` (it accepts up to 250) doesn't help, so it stays at Essentia's default of 208.

  The half-tempo beats are exact, so **×2** works by inserting a beat midway between each pair of tracked beats, the same interpolation FR-A9 uses. From 165 to 260 BPM this restores every beat (F ≥ 0.99). A half-tempo result (about 82–130 BPM) looks like an ordinary song, and tempo alone can't tell a 90 BPM song from a 180 BPM one counted in half. So ×2 is always a one-tap candidate chip (FR-A4). M2 checks on real fast songs whether a cue such as onset density can make it the suggestion.
- **FR-A9** **Pulse-level consistency.** Beat trackers tend to jump between metrical levels within a song, e.g. counting a half-time breakdown at half speed, or blast beats at double speed. After tracking, Pulse finds runs of beats where the interval suddenly changes by ×2 or ×½ (or ×3⁄2 / ×⅔) and re-expresses them at the song's dominant pulse level: beats are interpolated or dropped, never invented from nothing. Each change is kept as an *alternative* the user can accept for that range in one tap (FR-E3). Default: keep the dominant pulse throughout **[Q14 — decided]**. With Beat This!, the beats are then re-tracked on its activation, one beat per local period, so tracking slips (double and triple clicks) don't reach the click (§6.4, M3).

### 4.3 Review and edit
- **FR-E1** A zoomable waveform with beat markers, downbeats emphasized, and a bar-number ruler.
- **FR-E2** Playback of the original, the click, or both, with independent volumes and sample-accurate sync. A new song starts with the music at −3 dB and the click at 0 dB, so that the click stands out; changed volumes are saved with the song.
- **FR-E3** **Global fixes:** nudge the offset (±1 ms steps), set BPM directly, ×½ or ×2, shift the downbeat by ±1 beat, change the meter, re-analyze. **×½, ×2 and downbeat shift also work on a selected range or section**, e.g. to switch only a breakdown to half time. With Beat This!, a ×2/3 or ×3/2 tempo chip re-tracks the song at that level, like re-analysis with that hint (FR-A6) but without running the model again; with Essentia it sets a Fixed grid.
- **FR-E4** **Per-beat editing:** drag a beat, add a beat, delete a beat, and select a range to re-fit it as a fixed grid. A touch on the waveform moves the playhead by default; the user chooses *Edit beats* (Follow mode) or *Select range* for the other two, so a tap between closely spaced beats can't move one by mistake.
- **FR-E5** **Sections:** split the timeline at a point, and give each section its own meter, downbeat shift (±1 beat) and ×½ ×2, and, in Fixed mode, its own BPM. A section runs to the next one, so a change from a point on is a split there and an edit of the new section.
- **FR-E6** Edited beats are flagged `userEdited` and kept through re-analysis of other regions.
- **FR-E7** Undo and redo (command stack, at least 100 steps).
- **FR-E8** **Beat 1 by hand,** for songs where the analysis finds bars of the wrong length (2/4 for 4/4, or an odd bar at a change of section). A bar runs from one beat 1 to the next, so bars can have any number of beats.
  - **Beat 1 on or off** for a single beat: by tapping it in the waveform (touch mode *Beat 1*, which also shows each beat's number), with a button for the selected beat or the one at the playhead (while the song plays, the one at the moment of the press), or with the key 1. Only the bars next to it change; every other beat 1 stays.
  - **Regular bars** from a beat on, in a meter to choose, to the end of the selection, section or song. A meter other than the section's makes the stretch a section of its own; beats before the song's first bar (a pickup) just take it on.
  - **Shift the later bars** by ±1 beat: every beat 1 from a beat on, the bars keeping their lengths.
  - **Uneven bars** (not as long as the meter says) are marked in the ruler, counted, and can be stepped through.
  - It works in both tempo modes. In Fixed mode they work on the grid's clicks. A click takes its place in the bar from the nearest tracked beat; where there is none, the bars are counted on from the tracked beats around it, and beat 1 can't be set.
  - Setting beat 1 switches the accent on (FR-C5). Other edits keep uneven bars: shifting the downbeat moves every beat 1, ×2 keeps them, and an added or deleted beat never changes earlier bars: regular bars after it move along, uneven ones stay. Deleting the song's first beat leaves a pickup. Choosing a meter counts the bars anew, and so does ×½.
  - Beats set by hand are kept through re-analysis like other edited beats (FR-E6).

### 4.4 Practice
- **FR-P1** **Loop:** select a region and loop playback seamlessly, click included. The loop snaps to bars (to beats where there are none, FR-A7), one at least. Without a selection it takes the last loop, or 4 bars from the playhead; "4 bars from here" moves it without a pointer. Its ends are handles in the waveform: dragged, they snap when released. A loop too short to grab is zoomed in on when it is set. While the loop is on, playback stays in it: a position outside moves to its start. Turned off, it is remembered until a tap elsewhere in the waveform clears it; the next loop then begins at that place.
- **FR-P2** **Slow down:** playback speed from 50% to 125% in 5% steps, also while playing, **pitch preserved**, using a time-stretch engine running in an AudioWorklet.
  - The **click is never time-stretched**, because stretching smears its transient. Clicks are re-scheduled at the scaled beat times (`t / speed`), so they stay crisp.
- **FR-P3** **Count-in:** 0, 1 or 2 bars of click before playback starts, at the current speed and in the loop's meter. With a beats-only meter it is 0, 4 or 8 beats (FR-A7).
  - Playback then starts on the bar (or beat) at the playhead, so that the count leads into beat 1. Before the song's first beat, or in a break without beats, the count leads into the next beat, over the music if that is further away than the count is long.
- **FR-P4** Keyboard and on-screen shortcuts: play/pause (Space), loop on/off (L), speed ±5% (`,` and `.`, as `+` and `−` zoom the waveform).

### 4.5 Click generation
- **FR-C1** At least 4 built-in click sounds (woodblock, beep, sidestick, cowbell), each with separate accent and normal samples.
- **FR-C2** Separate levels for downbeat, beat and subdivision clicks.
- **FR-C3** Subdivisions: none, 8ths, triplets, 16ths. Subdivision clicks are interpolated between the detected beats, so they follow drift.
- **FR-C4** Clicks are rendered sample-accurately (a sample placed at an exact sample offset, not scheduled through timers).
- **FR-C5** **Downbeat accent on/off.** When on, beat 1 of each bar uses the accent sample and the downbeat level. When off, every beat uses the normal sample and level; subdivisions are unaffected.
  - **Default after analysis:** on if both the meter and the phase confidence are at or above the threshold. Off otherwise: with an unclear meter the song is beats only (FR-A7); with a clear meter but an unclear downbeat the bars stay, the accent starts off (so it doesn't land on beat 3 half the time), and the UI says the downbeat is uncertain and can be shifted.
  - Setting a meter by hand switches the accent on, since you then know where the bars are. You can still turn it off.
  - The setting applies everywhere the click is used: playback, count-in, audio export and MIDI (with the accent off, every click note has the same velocity).
  - It is saved per session, and the click panel shows it as one large switch.

### 4.6 Export
- **FR-X1** Export modes: **click only**, **mix** (with a level balance), and **split stereo** (click left, music right, or the reverse).
- **FR-X2** Audio formats: **WAV** (16 or 24-bit, built-in encoder) and **MP3** (LAME compiled to WASM; 128, 192, 256 or 320 kbps). MP3s carry a gapless tag (Xing/Info + LAME extension, written by Pulse) with the real encoder delay and padding, so they decode sample-exact against the WAV in Chromium, WebKit and ffmpeg (S5). When WebKit would play the file one frame early (padding over one frame and the last frame alone in WebKit's ~2 s decode block), up to 528 samples of silence are appended before encoding (`webkitShiftTail`, S5).
- **FR-X3** Data formats: **MIDI** (Type 1: a tempo map plus a click track on GM channel 10, accents as velocity; a loop ends on a bar line, and a longer bar that is counted through is one bar), **CSV** (time, bar, beat), **Audacity label track**, **JSON** BeatMap.
  - MIDI: the tempo map puts every beat on a beat of the DAW's grid (within 0.3 ms) and every downbeat on a bar line. A steady song keeps one tempo. A break is filled with the beats that fit, a short bar gets its own time signature, and what comes before the first downbeat becomes a short first bar. The count-in is part of the click.
  - CSV and labels hold the song's beats without the count-in, with the ruler's bar numbers.
  - JSON is the ground truth for the benchmark (§9.1): always the whole song at 100%, whatever the other settings.
- **FR-X4** Export range: the whole song or the current loop region. Count-in is optional: 1 or 2 bars (4 or 8 beats without bars), placed as in playback (FR-P3). It starts the file, or lies over the intro if that is longer than the count. An exported loop without a count-in repeats without a seam in a player that loops the file: it is rendered from a moment before the loop's end, as if already playing (§6.5).
- **FR-X5** **Export at practice speed.** When the speed isn't 100%, the export sheet offers "Export at N% speed" (on by default when the speed is below 100%). The music is time-stretched offline in a worker with the same engine and quality settings as playback, so it sounds the same. The click is rendered at the scaled beat times (`t / speed`) and is never stretched. It is stretched in segments by up to four workers at once (§6.5). MIDI and marker exports use the same scaled timing and tempo map (BPM × speed). The file name carries the speed, e.g. `Song – click mix – 75%.mp3`.
- **FR-X6** Exports are peak-limited at −1 dBFS so they never clip: 5 ms look-ahead, 50 ms release, and unchanged samples where nothing exceeds it. In a split file each side has its own limiter, so the click doesn't duck the music. The sample rate is the source's or 44.1/48 kHz. MP3 has only 32, 44.1 and 48 kHz: other source rates become 44.1 or 48 kHz.
- **FR-X7** Saving: desktop uses the File System Access API where available and a download otherwise. The dialog comes first, then the export is rendered with progress and Cancel, which also works while the file is written. A cancelled or failed export removes its empty file where the browser allows it. Closing the song ends its export, and closing the page during one asks first. The APK writes the file to its cache with binary messages (base64 over Capacitor's bridge was slower than rendering) and opens the Android share sheet.

### 4.7 Sessions
- **FR-S1** Analyzed songs are saved automatically as sessions: the BeatMap, edits, click, practice and export settings, and a copy of the audio in OPFS so the session reopens without the original file. Opening a file that already has a session continues it. A song with edits that can't be saved isn't closed without asking. If the audio can't be kept (not enough storage), the edits still are, and opening the file again brings the song back. Undo starts empty in a reopened session; the list of edits (for the beats export) goes on.
- **FR-S2** A session list on the home screen showing title, BPM, meter and last opened. Sessions can be renamed and deleted.
- **FR-S3** A storage-usage display, with a warning when the browser or device quota gets close.

## 5. Non-functional requirements

| ID | Requirement | Target |
|----|-------------|--------|
| NFR-1 | **Offline** | No network requests after install. Enforced by an end-to-end test that fails on any request to another origin (page, workers and service worker). The CSP `<meta>` tag (`connect-src 'self'`) adds protection for the document, blob: workers and AudioWorklets only: URL-loaded workers and the service worker don't inherit it. |
| NFR-2 | **Privacy** | Audio never leaves the device. No analytics. |
| NFR-3 | Analysis speed, 4-minute song | ≤ 5 s on a desktop (Apple M-series class), ≤ 15 s on the **Pixel 6 Pro** (APK WebView). |
| NFR-4 | Export speed, 4-minute WAV mix at 100% | ≤ 3 s desktop, ≤ 8 s Pixel 6 Pro. At practice speed (stretching included): ≤ 15 s on the Pixel 6 Pro. |
| NFR-5 | Playback | No dropouts at 50% speed with the click on the Pixel 6 Pro. Click-to-music sync error ≤ 5 ms. |
| NFR-6 | Peak memory, 15-minute song | On the Pixel 6 Pro (12 GB RAM): **< 1.2 GB in the WebView renderer and < 1.1 GB in the app process** (where WebView's GPU work runs), decimal MB, page baseline included. Analyze a mono copy and render the export in chunks. Restated 2026-12-11 (Q16): the original < 600 MB was not reachable even with Essentia (765 MB for 15 minutes: page baseline plus the song's two copies come to about 500 MB), and Beat This! adds its runtime and GPU memory. Measured with the M2b defaults: 1 100 / 1 041 MB for 15 minutes, 920 / 1 018 MB for 4 minutes (`scripts/memory-pixel.mjs`). |
| NFR-7 | Accuracy | Beat F-measure (±70 ms) ≥ 0.85; tempo Acc2 ≥ 95% on the evaluation set (§9). |
| NFR-8 | Install size | App < 25 MB including the model. |
| NFR-9 | Platforms | Desktop Chrome, Edge, Firefox and Safari 17+; Android 10+ with Chrome or WebView 120+ (APK). **Reference device: Google Pixel 6 Pro** (Tensor G1, 12 GB RAM). Every performance target is measured on it. |
| NFR-10 | Accessibility | Keyboard-operable; screen-reader labels and live regions for status changes; no meaning carried by colour alone (beat markers, status indicators). |

## 6. Architecture

### 6.1 Platform **[D4 — decided]**
One **TypeScript web app**, delivered two ways:
1. **Installable PWA**: a service worker precaches all assets, including WASM modules and the model, so it runs offline.
2. **Android APK** through **Capacitor**: the same bundle in a native WebView shell. It adds "Open with" / share intents, native file saving, and offline use from the first launch. It is sideloaded, not published on the Play Store.

### 6.2 Tech stack
- **UI:** **Svelte 5** + TypeScript + Vite, built as a static single-page app (no server). Waveform drawn on Canvas.
- **Beat engine (v1):** **Essentia.js** (WASM) running in a Web Worker, behind a `BeatEngine` interface (§6.4).
- **Audio playback:** Web Audio API with one AudioWorklet processor of our own that time-stretches the music and synthesizes the click (§6.5).
- **Own DSP:** TypeScript first (resampling, downbeat and meter heuristic, Fixed-grid fit, click renderer, WAV encoder). Hot paths move to Rust compiled to WASM only if profiling shows a need.
- **Time-stretch:** **[D6]** **Rubber Band R2** (the "faster" engine, real-time mode) via **rubberband-wasm**: Rubber Band 3 compiled to WASM behind its plain C API, GPL (acceptable for personal use). It sounded distinctly better than Signalsmith Stretch in the user's listening test, especially at 50%. It plays without dropouts on the Pixel 6 Pro with `'playback'` buffers, at 5.7% of real time (spike S2). Fallback: **Signalsmith Stretch** (MIT) with `splitComputation: true`. Rubber Band R3 is too heavy for the phone for now.
- **ML inference (conditional):** ONNX Runtime Web is added only if Essentia fails the benchmark gate (§9.2).
- **MP3:** **[D10]** wasm-media-encoders (LAME 3.100 in WASM) in the export worker, plus Pulse's own gapless tag writer (spike S5).
- **Workers:** decoding, analysis and export run in Web Workers. Buffers move between threads as transferable ArrayBuffers.
- **Storage:** IndexedDB for session metadata and BeatMaps, OPFS for audio.
- **Testing:** Vitest (unit), Playwright (end-to-end, including the offline check), and the accuracy and speed benchmark harness (§9).

### 6.3 Pipeline

```
File ─► Decode ─► Downmix + resample (mono analysis copy, 44.1 kHz, which Essentia requires)
          │                         │
          │                         ▼
          │                Essentia RhythmExtractor2013  ◄── [D5] BeatEngine
          │                (bpm, beat ticks, confidence, bpm estimates, intervals)
          │                         │
          │                         ▼
          │                Pulse post-processing: tempo candidates (×½, ×2, …),
          │                downbeat/meter heuristic, Fixed-grid fit, mode suggestion
          │                         │
          │                         ▼
          │                      BeatMap ◄──► Editor (edit commands, undo)
          │                         │
          ▼                         ▼
   Full-res audio (OPFS) ──┬─► Live playback: AudioWorklet (stretch music + click at t/speed, loop)
                           └─► Export renderer (click synth + mix + count-in + limiter, chunked)
                                         │
                                         ▼
                               WAV / MP3 encoder + MIDI / CSV / labels / JSON
```

**Decoding (S4, D9 proposed).** `decodeAudioData` returns the whole song as 32-bit float stereo at the context rate, and on the Pixel its peak for a 15-minute file is 640–1 480 MB above the page's baseline. AAC and 96 kHz files are the worst. That breaks NFR-6 before analysis even starts. So:
- **Long files** **[D9]** stream: Mediabunny demuxes and WebCodecs `AudioDecoder` decodes in a worker (`decode.worker.ts`). Each chunk goes into a `DecodeSink`, which mixes it to the mono 44.1 kHz analysis copy (streaming resampler, no added delay) and appends it to the **playback copy (16-bit, the first two channels, at the source rate)**. The float stereo song never exists. "Long" means Opus from 3 minutes, AAC/M4A from 4 and other compressed formats from 5 (measured on the Pixel in M1: `decodeAudioData` plus the copies grow about 75 MB a minute for MP3 and FLAC, 100 for Opus and 77 for AAC, against about 400 MB of room above the page's baseline). On WebKit everything its WebCodecs decodes streams, whatever the length, because WebKit's `decodeAudioData` is quadratic for AAC (S4), puts some MP3s a frame early (S5) and ignores mono MP3 tags; its streaming path is exact (M1). The integrated import re-measures the thresholds on the Pixel. Streaming a 15-minute file peaks at +360 to +460 MB above the page's baseline of about 180–210 MB on the Pixel (+566 MB for 24-bit 96 kHz FLAC): about 550–660 MB in all, so NFR-6 holds for WAV, M4A and 16-bit FLAC and is missed by 5–60 MB for MP3 and Opus (more for 48 and 96 kHz sources). The floor is the baseline plus the two copies (318 MB at 44.1 kHz). See §11.
- **Trimming** follows the container's own gapless information, because Mediabunny trims only the start:
  - the end comes from the MP3 LAME/Xing tag, the iTunes `iTunSMPB` comment or the last Ogg granule (`gapless.ts`);
  - tagged MP3s are corrected for the platform's MP3 decoder delay, measured once per worker with a 1 KB embedded MP3 (FFmpeg 529 samples, Apple 0; Mediabunny assumes 529);
  - HE-AAC's `iTunSMPB` values are doubled (core-rate samples).

  The result matches `decodeAudioData` to the sample on every S4 fixture in Chromium and the WebView (WebM Opus: 1.5 ms long), is more correct than WebKit's own `decodeAudioData`, and matches ffmpeg exactly on the seed songs everywhere.
- **Short files** in Chromium, and formats a platform's WebCodecs lacks (ALAC in Safari), use `decodeAudioData`; the AudioBuffer is then fed into the same sink channel by channel and released. **WAV and AIFF** are parsed by Pulse and streamed into the sink.
- **Checks after decoding:** Chromium resolves `decodeAudioData` with whatever it decoded before an error, so a result more than 1% shorter than the expected length is reported as truncated. A decode that hasn't finished after a time limit fails with a message (a Firefox report).
- **Timing:** analysis and playback use the same decoded samples, so decoder offsets never move the click against the music. They only shift exported beat data against another program's decode of the same file. Usually 0 (the seed songs are exact everywhere); up to ±26 ms in some cases: MP3s without a gapless header and HE-AAC in Chromium (HE-AAC matches ffmpeg, not Apple), ffmpeg-made mono MP3s and, one frame early, about 1 in 170 MP3s from any encoder in WebKit (S5 found the rule; Pulse's own exports avoid it), raw ADTS in both, and Vorbis −2.9 ms in WebKit (S4).

### 6.4 Beat-tracking engine **[D5 — decided: Essentia.js first]**

**v1 engine: Essentia.js `RhythmExtractor2013`.** It returns the BPM, beat ticks, a confidence score, BPM estimates and beat intervals. Pulse adds its own post-processing on top:

| Step | Source | Notes |
|---|---|---|
| Beats and global BPM | Essentia | Default method `multifeature`, default range 40–208 BPM. Benchmark it against `degara`, which is about 6× faster and needs about 4.5× less memory, but reports no confidence (S1) |
| Tempo candidates (×½, ×2, ×⅔, ×3⁄2) | Pulse | Scored from Essentia's `estimates` histogram and the beat-interval regularity |
| **Downbeats and meter** | **Pulse heuristic** | Essentia has no downbeat tracker. For each meter M ∈ {2, 3, 4} and each phase p < M, score the beat-synchronous features on candidate downbeats against the other beats:
  - low-band energy (kick and bass). This feature is down-weighted automatically when the kick is on nearly every beat or subdivision, e.g. double-bass passages;
  - **snare backbeat**: mid-band, noise-like onsets on beats 2 and 4. This is a strong cue in rock, punk and indie;
  - onset strength;
  - chroma change (harmony and riffs tend to change on downbeats).
  Feature weights are tuned on the personal set. The best (M, p) wins; 6/8 and 12/8 are set by hand. M1 implementation (`core/analysis/post/downbeat.ts`): robust standard scores per feature (10th–90th percentile scale), trimmed-mean contrasts, M ∈ {3, 4}; the low band is weighted by its spread across beats. This is expected to be the weakest part, which is why one-tap downbeat shift and meter change exist |
| Fixed-grid fit and mode suggestion | Pulse | Least-squares line through the beat times, with a tempo-deviation threshold (FR-A2) |
| Tap-tempo hint | Pulse → Essentia | Narrows `minTempo` / `maxTempo` to ±15% of the tapped BPM (at least 20 BPM wide) and re-runs. Above 200 BPM it uses half the tapped BPM, then doubles (FR-A6) |
| Pulse-level consistency (FR-A9) | Pulse | Detects ×2, ×½ and ×3⁄2 jumps in the beat intervals and normalizes them to the dominant level |
| Re-tracking (Beat This!, M3) | Pulse | Dynamic programming (Ellis 2007) over the beat activation plus a drum-onset envelope from the model's mel spectrogram (snare/guitar and cymbal bands). The local period comes from the model's steady stretches, at the hinted level if any (FR-A6). Bars come from a Viterbi path over the downbeat activation at the beats, meters 3 and 4 (FR-A3). `core/analysis/post/retrack.ts`, `bars.ts` |
| Tempo change points (FR-A2) | Pulse | Segments the beat intervals into piecewise-constant tempo sections for Fixed mode |

**Engine abstraction.** This keeps a later swap cheap:

```ts
interface BeatEngine {
  id: string;                                   // "essentia-multifeature", "essentia-degara", "onnx-beatthis", …
  analyze(mono44k: Float32Array, opts: {
    minBpm?: number; maxBpm?: number;
    signal: AbortSignal;
  }): Promise<RawBeats>;
}
interface RawBeats {
  beats: number[];                              // seconds
  bpm: number;
  bpmCandidates: { bpm: number; score: number }[];
  confidence: number | null;                    // normalized 0..1; null if the engine has none (e.g. degara)
  downbeats?: number[];                         // only if the engine provides them; otherwise the Pulse heuristic runs
}
```

**Constraints of Essentia:**
- The input must be 44.1 kHz, so the analysis copy is resampled to 44.1 kHz mono.
- Analysis is one blocking call, so progress shows stages ("Decoding → Detecting beats → Finding downbeats") rather than a percentage.
- Cancelling terminates the worker and starts a new one.
- Essentia's Emscripten/embind glue generates code at runtime (`new Function`). The CSP forbids that in the document, blob: workers and worklets. So Essentia must run in a **URL-loaded module worker**: never an inline (`?worker&inline`) or blob: worker, and never on the main thread.
- `degara` reports no confidence. When the engine returns `confidence: null`, Pulse computes `BeatMap.confidence` from beat-interval regularity.
- `minTempo` accepts 40–180 and `maxTempo` 60–250, and `maxTempo − minTempo` must be at least 20. Values outside these limits, and NaN, throw a raw C++ exception (a number, not an `Error`) and leak WASM memory. So the engine first turns any request into an accepted range: non-finite bounds fall back to the defaults, narrow ranges are widened around their centre, and both ends are clamped.
- On digital silence, and when a hint range excludes every tempo it can track, Essentia returns a degenerate tempo of about 738 BPM. The engine reports **no tempo** instead (empty beats, BPM 0, confidence 0). It does that for silent input (peak below −80 dBFS) and for any result more than 5% outside the requested range. The UI then says no beat was found.
- The whole signal and Essentia's working buffers sit in the WASM heap. Multifeature needs about 70 MB per minute of audio: **1.08 GB for a 15-minute song**, which fails NFR-6. degara needs 238 MB (S1). M2 fixes this, preferably with windowed analysis (§9.2).
- WASM memory never shrinks, so **the worker is terminated after each analysis**, and a new one is started for the next.

**Fallback path, triggered only by the benchmark gate (§9.2):** a neural model (e.g. *Beat This!*) exported to ONNX and run with ONNX Runtime Web, implemented as another `BeatEngine`. It would also provide real downbeats.

### 6.5 Rendering and playback
- **Export:** the music is read (and stretched) by the same code as in playback, the clicks are mixed straight into Float32 buffers at sample positions, so no OfflineAudioContext is needed. Then come the conversion to the export's rate and the limiter. Rendering is deterministic and works in 10 s chunks that stream into the encoder. WAV chunks go to the browser's blob store one by one.
  - **Stretching in parallel:** segments of 20 s are stretched apart and joined. Rubber Band R2 works in hops and starts its phases anew at every attack, so a stretcher that starts a whole number of hop patterns into the song (`floor(hop × speed)` frames times the speed's numerator over 20; the hop is 256 frames up to 48 kHz and doubles above 48 and 96 kHz, halves at 24 kHz and below) gives the same samples as a run from the start, from the next attack on. Each segment therefore starts 3 s early, and both sides of a seam are compared. On six real songs at 50, 75 and 95% all seams were bit-identical. Where they differ (3 s without an attack), 1024 frames are crossfaded. Above 100% one worker does it.
  - **Loops that repeat:** rendering starts up to 0.3 s before the loop's end, at a whole number of frames in the song, at its speed and at the file's rate. That moment is cut off, and the file's last 10 ms fade into it, so the end leads into the start with stretcher, limiter and ringing clicks already under way.
- **Playback:** time-stretching runs **inside an AudioWorklet**, which holds the whole song. The Android app can't be cross-origin isolated (Capacitor's local server sends no COOP/COEP; measured on the Pixel 6 Pro), so SharedArrayBuffer ring buffers between a worker and the worklet aren't available. Worklet modules must load from same-origin URLs, because the CSP blocks blob: and data: modules.
  - **Clock and click:** one processor of our own runs Rubber Band and synthesizes the click from the BeatMap scaled by `1/speed`, in the same `process()` call and on the same frame count. The click stays sample-accurate and is never stretched. Source position p is heard at `at + (p − p₀) / speed`. Rubber Band's latency is compensated by priming: its start pad goes in and its start delay is dropped before `at`. Loops wrap inside the input feed, so the stretcher never restarts at a loop boundary.
  - **Priming:** starting or seeking primes Rubber Band: the start pad plus a few feeds (2–5 for R2). In one block that took 28–49 ms of audio-thread time on the Pixel (R2; R3 over 100 ms), long enough to drop out. So the steps are paced across a short silent lead-in, one every few render quanta, never in one block (S2).
  - **Changes while playing:** a new speed, loop or position is a new run, primed on a second stretcher while the first plays on; then they are crossfaded over 4 ms. The worklet reports when each run sounds, and the page moves the playhead by the same timeline (`core/practice/timeline.ts`).
  - **100% speed** bypasses Rubber Band: the original samples play. The loop's seam is a 4 ms crossfade in the input, at any speed.
  - **Latency setting:** the AudioContext uses `latencyHint: 'playback'`. On the Pixel 6 Pro the 2.7 ms buffers of `'interactive'` drop out with most engines. The larger buffers only delay Play, Stop and seeking (about 190 ms on the Pixel), not the click's alignment with the music.
  - **Sample rate:** the song's own.
  - **Memory:** the worklet holds its own copy of the song as 16-bit samples (159 MB for 15 minutes of stereo at 44.1 kHz), converted per block. It is made at the first play and freed at once before a re-analysis. Measured on the Pixel with a 15-minute MP3: at most 1 115 MB in the renderer and 1 049 MB in the app process, both while analyzing; 562 MB and 334 MB while playing (NFR-6 allows 1 200 and 1 100).
- **Mix bus:** music gain, click gain, split-stereo routing, and a final peak limiter.

## 7. Data model

```ts
// A session is three IndexedDB records and an audio file (core/session/session.ts), so the list
// stays quick to read and an edit rewrites only the first two.
interface SessionSummary {      // the list's row
  id: string;                   // also the audio copy's name in OPFS (songs/<id>)
  title: string;
  file: { name: string; type: string; size: number; fingerprint: string };
  format: string; durationSec: number;
  audio: boolean;               // whether Pulse has a copy of the audio
  createdAt: number; openedAt: number;
  bpm: number; meter: { num: number; den: number } | null;
}

interface SessionBody {
  id: string;
  beatMap: BeatMap;
  original: BeatMap;            // what the analysis found
  edits: string[];              // the edits since, by label
  click: ClickSettings;
  export: Partial<ExportSettings>;   // songs saved before M5 have mode, side and volumes only
  practice?: PracticeSettings;  // missing in songs saved before M4
}

interface SessionAnalysis {     // about 2 KB per second of audio
  id: string; engine: string;
  raw: RawBeats;                // with Beat This!'s activations, for the tempo chips (FR-E3)
  peaks: Peaks;                 // the waveform
}

interface BeatMap {
  version: 1;
  sourceSampleRate: number;
  duration: number;            // seconds
  mode: "fixed" | "follow";
  suggestedMode: "fixed" | "follow";
  engine: string;              // BeatEngine id, e.g. "essentia-multifeature"
  globalBpm: number;
  bpmCandidates: { bpm: number; score: number }[];
  sections: {
    start: number;             // seconds
    meter: { num: number; den: number } | null;   // null = beats only (FR-A7)
    bpm?: number;              // fixed mode
    offset?: number;           // fixed mode phase, seconds
  }[];
  beats: { t: number; barPos: number | null; confidence?: number; userEdited?: boolean; barEdited?: boolean }[]; // barPos null when beats only; barEdited: beat 1 set or removed by hand (FR-E8)
  offsetMs: number;            // global nudge
  confidence: number;          // 0..1, beat tracking (from the engine, or computed by Pulse if it has none)
  meterConfidence: number;     // 0..1, meter (beats per bar) clarity (FR-A3); < 0.5: beats only (FR-A7)
  phaseConfidence: number;     // 0..1, downbeat placement clarity (FR-A3); < 0.5: accent starts off (FR-C5)
  alternatives?: { start: number; end: number; factor: number; tracked: number[] }[];
                               // ranges counted at another pulse level, re-expressed (FR-A9); restorable (FR-E3)
}

interface ClickSettings {
  sound: "woodblock" | "beep" | "sidestick" | "cowbell";
  levels: { downbeat: number; beat: number; subdivision: number }; // dB
  subdivision: 1 | 2 | 3 | 4;
  accentDownbeat: boolean;     // FR-C5; default from meterConfidence
}

interface PracticeSettings {
  loop?: { start: number; end: number };   // seconds, as chosen; what plays is snapped to bars
  loopOn: boolean;
  speed: number;                           // 0.5 – 1.25
  countInBars: 0 | 1 | 2;                  // without bars: 4 beats each
}

interface ExportSettings {
  mode: "click" | "mix" | "split";
  splitClickSide: "L" | "R";
  musicGainDb: number; clickGainDb: number;   // the volumes of playback
  format: "wav16" | "wav24" | "mp3" | "midi" | "csv" | "audacity";  // one file per export
  mp3Kbps: 128 | 192 | 256 | 320;
  range: "full" | "loop";
  applySpeed: boolean | null;              // [Q11]; null: not chosen, on below 100%
  sampleRate: "source" | 44100 | 48000;
  countInBars: 0 | 1 | 2;                  // without bars: 4 beats each
}
```

## 8. UI

Chosen by the user from three drafts on 2026-12-25: *Console* for the app, *Stage* as its full-screen view. Dark, large touch targets: buttons at least 56 px for practice, 44 px elsewhere, and sliders 44 px.

- **Phone:** one view at a time.
  1. **Songs:** the saved songs with their tempo, "Open audio file" at the bottom, the system check behind an icon.
  2. **Practice** (where a song opens): tempo at the current speed, bar and time; the waveform with the loop and its handles; one lamp per beat of the bar; loop, play, count-in, speed, and the two volumes. A button leads to the click sound (sound, subdivision, accent), another to the stage view.
  3. **Edit:** the waveform with what a touch does (playhead, edit beats, select range), and the tools in five parts: tempo, bars, beats, sections, analysis.
  4. **Export:** content, format, range and settings, with the length and size the file will have.
- **With more room** (from 960 × 480 px) the songs, practice, and Edit, Export or Sound show next to each other. A phone on its side shows the waveform and the controls next to each other.
- **Stage view:** the number of the beat as large as the screen allows (the count-in in the accent color), bar, tempo, speed, play, loop and count-in, to read and hit from the drum stool. Without bars a dot blinks instead of the number.
- The screen stays on while a song plays.
- Back (Android) leaves what is on top first: the system check, the stage view, another view than practice, the song, the app. In the APK a drag that begins on the waveform at the screen's side belongs to the waveform, not to Android's Back gesture (its upper 200 dp, all that Android allows); elsewhere the gesture works as usual.
- Nothing is told by color alone; every view works by keyboard. Lamps and the beat number aren't announced to screen readers: the click says the same.

## 9. Evaluation and benchmark

### 9.1 Metrics and data
- **Metrics:** beat F-measure (±70 ms), CMLt/AMLt; tempo Acc1 (±4%) and Acc2 (octave errors allowed); downbeat F-measure. Use `mir_eval` definitions.
- **Public data:** Ballroom, GTZAN-Rhythm, Hainsworth and SMC (SMC is deliberately hard: expressive, classical, rubato). Used locally only.
- **Personal set:** ~40 songs you actually play. Ground truth comes from correcting Pulse's output in the editor and exporting it as JSON, so the editor doubles as the annotation tool. The export also holds what the analysis found and the list of edits since, for the usability criterion (§9.2). The audio stays local in `bench/personal/`, which is gitignored and never committed.
  - **Target mix:**

    | Slice | Share | Why |
    |---|---|---|
    | Metal: groove, death, deathcore | ~35% | Dense, distorted mixes; double bass; blast beats; half-time breakdowns. The hardest case for an onset-based tracker |
    | Rock / britrock / indie | ~30% | Live-feel drums, often recorded without a click, so they test Follow mode |
    | Punk | ~15% | Fast tempos (FR-A8), where octave errors are likely |
    | Prog / odd meter / tempo changes | ~20% | Meter changes and tempo sections. Tests beats-only and auto-sections |

  - **Seed songs:**

    | Song | Slice | What it stresses |
    |---|---|---|
    | Lamb of God – *Laid to Rest* | groove metal | Dense mix, double bass, riff-driven downbeats |
    | Lamb of God – *Ruin* | groove metal | Same, plus feel changes |
    | Protest the Hero – *Bloodmeat* | prog / technical metal | Frequent meter and tempo changes: the worst case for meter detection and the beats-only fallback |
    | Arctic Monkeys – *Still Take You Home* | indie / britrock | Fast, driving, live-feel drums |
    | Death From Above – *Nomad* | dance-punk / noise rock | Drums plus distorted bass only, no guitar, so harmonic cues are weaker |
    | Metallica – *Master of Puppets* | thrash | Long song, meter changes in the riffs, slower clean middle section, no click: tests tempo sections and Follow mode |

  - **Annotation rule:** the reference beat is **the pulse you would want the click on** (the quarter note you count). Half-time passages are annotated at whatever level you want to practice with, and that choice is noted per song. Meter-change passages may be annotated beats-only.
- **Regression gate:** after the decision, CI runs the chosen engine on a fixed subset and fails if accuracy drops by more than 1 pp.

### 9.2 Prototype benchmark and engine decision gate
The benchmark runs once the end-to-end prototype works (import → Essentia → click → playback → export).

**Harness**
- **Accuracy:** a Node script runs the *same* worker code (Essentia.js + Pulse post-processing) over the datasets and writes JSON. A Python script scores it with `mir_eval` and produces a report broken down by dataset and genre. It compares `multifeature` and `degara`.
- **Speed and memory:** a separate `bench.html` page in the app build analyzes synthetic tracks and chosen files (1, 4, 8 and 15 minutes). It exposes `window.__pulseBench` so Playwright and the WebView DevTools protocol can run it. It is run in the **APK on the Pixel 6 Pro**, and the results are read with `chrome://inspect`. It records the time per stage, peak WASM heap and JS heap, and the export time at 100% and 75% speed.

**Gate (Essentia passes if all hold)**

| Criterion | Threshold |
|---|---|
| Beat F-measure: Ballroom + GTZAN | ≥ 0.85 |
| Beat F-measure: personal set | ≥ 0.85 |
| Tempo Acc2: all sets except SMC | ≥ 95% |
| Downbeat F-measure (heuristic): personal set | ≥ 0.60 |
| Usability: personal set songs that are right as-is or after ≤ 1 global fix | ≥ 90% |
| 4-minute analysis on the Pixel 6 Pro | ≤ 15 s |
| 15-minute song on the Pixel 6 Pro | completes, peak memory < 600 MB |

SMC is reported but not gated. It shows how Follow mode copes with rubato.

**Early read from spike S1** (Essentia only, synthetic drums, Pixel 6 Pro):
- 4-minute song: multifeature 10.9 s ✅, degara 1.8 s.
- 15-minute song: completes ✅. Memory: multifeature 1.08 GB ❌, degara 238 MB ✅.
- Desktop Chromium: 4-minute multifeature takes 4.96 s, right at NFR-3's 5 s, before any post-processing.

Personal-set results are also **reported per slice** (metal, rock/indie, punk, prog). The gate applies to the set as a whole, but a slice below 0.80 beat F gets its own investigation before an engine decision is made. Metal is the most likely place for Essentia to struggle, and the most likely reason to try ONNX.

**Outcomes**

| Result | Next step |
|---|---|
| All pass | Ship Essentia. Optimize opportunistically |
| Accuracy passes, speed or memory fails | **Optimize first:** analyze in overlapping windows (the first choice for memory, after S1), try `degara` (at least for long songs), a SIMD Essentia build, and lower-cost post-processing features. Then re-benchmark |
| Beats pass, downbeats fail | Improve the heuristic once. If it still fails, lean on the accent switch and the beats-only fallback (FR-C5, FR-A7) and tune the confidence threshold so that wrong meters fall back to beats-only. The ONNX spike for downbeats becomes optional, done only if the wrong accents bother you in practice |
| Beat accuracy or Acc2 fails | **ONNX spike:** export the model, measure it the same way, and adopt it if it passes |

## 10. Dependencies

| Component | Role | License |
|---|---|---|
| Svelte 5 + Vite | UI and build | MIT |
| Essentia.js | v1 beat engine | AGPL-3.0 (OK for personal use) |
| Rubber Band (rubberband-wasm) | time-stretch (playback and practice-speed export) | GPL |
| LAME 3.100 (wasm-media-encoders) | MP3 export (D10) | LGPL / MIT |
| Mediabunny | demuxing and WebCodecs decoding for the streaming decode (D9) | MPL-2.0 |
| Barlow, Barlow Condensed (Fontsource) | fonts, bundled | OFL-1.1 |
| Capacitor | Android shell | MIT |
| ONNX Runtime Web + model | **only if the gate fails** | MIT / per model |
| mir_eval (Python, dev only) | scoring | MIT |
| Click samples | self-made or CC0 | — |

## 11. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Beat accuracy too low on your music | Wrong click | M2: Essentia failed gate A (beat F 0.80); Beat This! adopted (0.885 on GTZAN). Gate B on the personal set (M3) |
| Beat This! memory on the Pixel | NFR-6 (Q16 budget) exceeded on long songs or crashes under memory pressure | M2b: 1000-frame chunks and the `simple` buffer cache (15 minutes: 1 100 MB renderer, 1 041 MB app process, about 5% under the app-process budget). Further options: drop the 44.1 kHz analysis copy once the 22.05 kHz signal exists, a lower-rate analysis copy, Essentia `degara` for very long songs |
| Downbeat heuristic is weak | Accents on the wrong beat | One-tap downbeat shift and meter change; ONNX for downbeats if the gate fails |
| Essentia takes whole-signal input, so long songs use a lot of memory | Crash or slowness on 15-minute songs | Measured in the benchmark. Windowed analysis if needed |
| Time-stretch CPU load causes dropouts on the Pixel 6 Pro | Playback glitches at < 100% speed | Measured in S2: the live audio thread is about 10× slower than an offline render. Mitigations: Signalsmith with split computation, `'playback'` buffers, e2e alignment guard; judge any engine change by live underruns on the Pixel |
| A dropout early in playback on the Pixel (S2: mostly Rubber Band's priming in one block, now spread out; Signalsmith showed a few too) | One 20–40 ms gap shortly after pressing Play | **Retested in M4:** starting playback causes none any more. What is left comes from the WebView: any AudioWorklet, even an idle one, brings 1–3 underruns of 21 ms when it first runs. Pulse therefore sets it up before the audio starts and starts the audio in silence as a song opens: they then fell within the first second in 6 of 8 openings (2 of 14 before). Play pressed within about 4 s of opening can still catch one |
| Practice-speed export is slower than NFR-4 (one worker renders at about 17.5× real time on the Pixel: a 4-minute song takes ~27 s at 50%) | Waiting for exports at slow speeds | Built: up to four workers stretch segments that join bit for bit (§6.5); 4× faster on the desktop. **Measured on the Pixel:** 12.7 s for a 4-minute song at 50%, saving included, and 957 MB in the renderer for a 15-minute song. With the song playing meanwhile it takes 16.8 s |
| Click and music drift apart at reduced speed | Wrong practice feel | Click scheduled in the worklet from the BeatMap with latency compensation; automated sync test |
| Octave errors (½ or 2× tempo) | Wrong click | Candidate chips, tap-tempo hint, ×2 by midpoint interpolation for fast songs, which Essentia counts at half tempo from about 165 BPM (FR-A8) |
| Dense metal mixes (distorted guitars, double bass, blasts) blur onsets | Beat accuracy drops in your main genre | Per-slice reporting; pulse-level consistency (FR-A9); ONNX branch if the metal slice fails |
| The tracker jumps between half time and double time within a song | Click flips speed mid-song | FR-A9 normalization plus range ×½ / ×2 |
| Codec gaps (S4: AIFF in Chrome/WebView/Firefox, ALAC everywhere but Safari, AAC in Firefox on Linux) | Import fails | Pulse parses WAV/AIFF itself; errors name the format from Pulse's own sniffing; ffmpeg.wasm in v2 |
| Decoding a long song with `decodeAudioData` takes too much memory (S4: +640 to +1 480 MB on the Pixel for 15 minutes) | Crash or NFR-6 failure on long songs | Streaming decode for long files (D9, §6.3). M1: still 550–660 MB in all for 15 minutes (MP3, Opus over NFR-6 by up to 60 MB; 48/96 kHz sources more), because the page's baseline (~190 MB) plus the two copies (318 MB) leave little room. NFR-6 was restated as a measured budget (Q16); Beat This! replaced Essentia (D5) |
| WebKit decodes AAC in roughly quadratic time (S4: about 73 s for 15 minutes on an M-series Mac) | Long M4A imports hang in Safari | The streaming decode (WebKit's WebCodecs has AAC); until then a warning |
| Decoders place sample 0 differently (S4: up to ±26 ms for some MP3s, HE-AAC and raw ADTS) | Exported beat data off against a DAW's decode | Document; correct known cases in the exports if needed (M5/M6). Pulse's own MP3 exports are exact (S5) |
| OPFS quota on Android | Sessions can't be saved | Show usage, allow saving without audio (relink the file on open) |

## 12. Decisions and open questions

| ID | Topic | Decision / default | Status |
|----|-------|--------------------|--------|
| D1 | ffmpeg.wasm and video import | Not in v1 | **decided** |
| D2 | Tempo modes | Fixed + Follow, auto-suggest | **decided** |
| D3 | Export formats | WAV, MP3, MIDI, CSV, Audacity labels, JSON | **decided** |
| D4 | Platform | PWA + Capacitor APK, one TS codebase | **decided** |
| D5 | Beat engine | Beat This! `small0` (ONNX, native WebGPU backend) in the analysis worker; Essentia `degara` without WebGPU; Pulse's post-processing on top (M2: Essentia failed gate A's accuracy, M2b) | **decided** 2026-12-11 (memory open) |
| D6 | Time-stretch library | Rubber Band R2 via rubberband-wasm in our own worklet; Signalsmith Stretch as fallback (S2) | **decided** |
| D7 | UI framework | Svelte 5 | **decided** |
| D8 | Downbeat accent | Switchable; default from meter confidence; beats-only fallback | **decided** |
| D9 | Decode path | Hybrid: streaming decode (Mediabunny + WebCodecs into the analysis and playback copies) for Opus from 3 min, AAC/M4A from 4, other compressed formats from 5, and on WebKit for everything its WebCodecs decodes; `decodeAudioData` below that; WAV/AIFF parsed by Pulse (S4, M1) | **decided** (M1, thresholds measured on the Pixel) |
| D10 | MP3 encoder | wasm-media-encoders + Pulse's gapless tag (S5: 31× real time on the Pixel). Not Mediabunny's (43×): it needs an encoder worker of its own and an asynchronous API, to save about 2 s per 4 minutes | **decided** (M5) |
| Q1 | Primary user | Practicing drummer or musician | **decided** |
| Q3 | Distribution | Personal use | **decided** |
| Q5 | Editing depth | Global + per-beat + sections | **decided** |
| Q6 | Live microphone mode | v2 | **decided** |
| Q7/Q8 | Length and sessions | ≤ 15 min, saved sessions | **decided** |
| Q10 | Genres / personal test songs | Rock, metal (groove/death/deathcore), indie, britrock, punk; seed songs in §9.1 | **decided** |
| Q14 | Half-time breakdowns: click level by default | Keep the song's main pulse; one tap to halve a range | **decided** |
| Q11 | Export at practice speed | Yes (FR-X5) | **decided** |
| Q12 | Reference device | Google Pixel 6 Pro | **decided** |
| Q13 | Gate thresholds (§9.2) | As proposed | **decided** |
| Q15 | Unclear downbeat in a clear meter | Keep the bars, accent off by default, UI says the downbeat is uncertain (separate phase confidence) | **decided** 2026-12-11 |
| Q17–Q19 | Drum removal after v1: time per song, delivery of the model, online fallback | See [DRUM_REMOVAL.md](DRUM_REMOVAL.md) §7 | open |
| Q16 | Memory budget (NFR-6) | A measured budget on the Pixel 6 Pro: < 1.2 GB renderer, < 1.1 GB app process for 15 minutes (was < 600 MB, unreachable even with Essentia) | **decided** 2026-12-11 |
