# M1: streaming decode prototype, D9 (2026-12-10)

**Question (plan M1, first import item):** can Pulse decode long songs chunk by chunk, writing the mono 44.1 kHz analysis copy and a 16-bit playback copy, so that a 15-minute song stays under NFR-6 (600 MB) on the Pixel? Does the result match `decodeAudioData` to the sample on the S4 fixtures, and ffmpeg on the seed songs? Then decide D9 and the length threshold.

**Short answer:**
- **Much better on memory, but not quite NFR-6:** 15-minute files peak at **+390 to +475 MB** above the page's baseline on the Pixel, against S4's `decodeAudioData` at +640 to +1 480. *Correction (same day): the baseline is about 180–210 MB and NFR-6 counts it (as S4 did), so that is about 570–690 MB in all, see "Integrated import on the Pixel" below.*
- **Yes on timing**, once Pulse corrects what Mediabunny doesn't handle (below):
  - **the six seed songs** decode identically to ffmpeg, to the sample, in Chrome, WebKit and the Pixel's WebView;
  - **Chrome and the Pixel:** every S4 fixture both paths can decode is identical to `decodeAudioData`, except WebM Opus, which is 67 samples (1.5 ms) longer at the end;
  - **WebKit:** the streaming path is *more* correct than WebKit's own `decodeAudioData`. It avoids that decoder's one-frame MP3 shift (S5), its Vorbis offset and its untrimmed AAC padding, and it decodes the 15-minute WAV and 96 kHz FLAC that WebKit's `decodeAudioData` couldn't read.
- **But it is slower:** on the Pixel, a 4-minute MP3 takes about 2.5 s (`decodeAudioData`: 0.7 s), and a 15-minute one 6.5–9.5 s. Opus is the slowest, about 21 s for 15 minutes. Most of the time is Mediabunny and WebCodecs at about 0.2 ms per packet. Converting, mixing and resampling (Pulse's code) takes 1.9 s per 15 minutes at 44.1 kHz and 5.8 s at 48 kHz.
- **D9 decided: hybrid.** `decodeAudioData` for short files, where it is fast and fits in memory; the streaming decode from about **4 minutes for AAC/M4A and 6 minutes for other compressed formats**, and always for AAC on WebKit (quadratic there, S4). WAV and AIFF are read by Pulse's own parser (the next M1 item).

## What was built

- **`src/workers/decode.worker.ts`:** Mediabunny (`Input`, `AudioSampleSink`) demuxes, and WebCodecs `AudioDecoder` decodes. Each decoded chunk goes straight into the sink and is dropped. One worker per decode, terminated afterwards.
- **`src/core/decode/sink.ts` (`DecodeSink`):**
  - places each chunk by its timestamp. Frames before 0 are the encoder's priming and are dropped; frames from the true end on are padding and are cut. Gaps in the timestamps are filled with silence and overlaps dropped (both counted; never seen in practice);
  - mixes every channel to mono and resamples to 44.1 kHz: the analysis copy (Float32);
  - keeps the first two channels at the source rate as 16-bit: the playback copy (159 MB for 15 minutes of 44.1 kHz stereo).
- **`src/core/audio/resample.ts` (`StreamResampler`):** polyphase windowed-sinc (Kaiser), linear phase, centred on each output's exact input position, so it adds no delay and no drift. Flat to 17 kHz, −3 dB near 19 kHz at 48 → 44.1 kHz, aliases ≥ 70 dB down. Streaming gives exactly the same output as one call. About 36 ns per output sample in Node on an M-series Mac.
- **`src/core/decode/gapless.ts`:** the true length of a song from the file's own gapless information, which Mediabunny doesn't apply at the end:
  - MP3: the LAME/Xing tag (`mp3-tag.ts` from S5);
  - iTunes/Apple MP4: `iTunSMPB`;
  - Ogg Vorbis and Opus: the last page's granule position (minus Opus pre-skip).
- **`src/app/decode-client.ts` (`streamDecode`):** the main-thread call. It fails if the worker reports nothing for 30 s (SPEC §6.3's decode time limit).
- **Harness:**
  - `streamProbe` and `compareSongStream` on the S4 page (`codecs.html`);
  - `scripts/decode-matrix/desktop.mjs` and `pixel.mjs` run every S4 fixture and seed song;
  - `compare.mjs` compares the two paths, and `truth.mjs` compares the stream path against the known marker times and lengths.
- **Tests:** 23 new unit tests: resampler 8, sink 6, gapless readers and the delay measurement 9.

## What Mediabunny gets wrong, and the fixes

| Problem | Effect without the fix | Fix |
|---|---|---|
| End padding is never trimmed (`computeDuration` and the samples run to the last decoded frame) | MP3 up to 1 151 samples long (padding − 529), iTunes AAC +688, Vorbis +471 to +704, Opus +648 | The true length from the container (`gapless.ts`), passed to the sink as its end |
| It trims tagged MP3s for FFmpeg's 529-sample decoder delay, but Apple's MP3 decoder (WebKit) has none | Every tagged MP3 is 529 samples (12 ms) early in WebKit | Pulse measures the platform's delay once per worker by decoding a 1 KB embedded MP3 with a chirp at a known sample (`mp3-calibration.ts`), and shifts by the difference. No browser sniffing |
| HE-AAC: `iTunSMPB` counts core-rate samples (half the output rate), and Mediabunny's edit-list priming is half the real one | +47.9 ms late, and the length cut in half | iTunes priming and length scaled by 2 when the iTunes length is half the decoded one. Mediabunny reports this file as plain `mp4a.40.2` (implicit SBR), so the codec string can't tell |

Remaining differences, all properties of the file and identical to Chromium's `decodeAudioData`:
- an MP3 without a gapless tag (+25 ms in Chromium, +13 ms in WebKit, its decoder's delay);
- raw ADTS (+23.2 ms);
- the Apple-encoded AAC fixture (752 samples longer than its source; both paths agree);
- 44.1 kHz Vorbis (48 samples);
- WebM Opus (−0.5 ms, and 67 samples long in Chrome).

## Pixel numbers

Pixel 6 Pro, WebView 158, screen on. The renderer's peak above its baseline during the decode includes the fetched file (the app holds a picked file only once).

| File | 4 min | 15 min | 15 min, `decodeAudioData` (S4) |
|---|---|---|---|
| MP3 320, 44.1 kHz | 2.5 s, +188 MB | 6.5–9.5 s, +447–451 MB | 2.2 s, +674 MB |
| MP3 320, 48 kHz (resampled) | – | 14.5–15.6 s, +448–474 MB | 3.6 s, +733 MB |
| M4A AAC | 1.8 s, +152 MB | 5.1 s, +403 MB | 2.3 s, +1 155 MB |
| FLAC 16-bit | 0.9 s, +160 MB | 3.8 s, +397 MB | 1.4 s, +637 MB |
| FLAC 24-bit, 96 kHz | – | 26–31 s, +571 MB | 4.2 s, +1 477 MB |
| WAV 16-bit | 0.5 s, +136 MB | 1.9–2.1 s, +372–390 MB | 0.9 s, +853 MB |
| Ogg Opus (48 kHz) | 4.6–6.1 s, +119–129 MB | 21–23 s, +398–438 MB | 4.1 s, +670 MB |
| Seed songs (3–6 min MP3) | 1.7–5.4 s, +152–297 MB | | |

- **Memory:**
  - The two copies for 15 minutes of 44.1 kHz stereo are 318 MB (159 + 159), plus the input file and the decoder's working set.
  - At 96 kHz the playback copy alone is 346 MB. If 96 kHz files matter, the import should resample the playback copy to 48 kHz; the worklet plays any rate.
- **Timings** come from two builds, before and after a resampler speed-up. Run-to-run spread on the phone is about ±30% (the 15-minute MP3: 6.5 s and 9.5 s).
- **Desktop:** Chrome streams a 15-minute file in 0.6–5.7 s.

## Decision D9 and the threshold

**Hybrid**, by format and the length known before decoding (from the container, FR-I3):

| Source | Path |
|---|---|
| WAV, AIFF/AIFF-C | Pulse's own PCM parser, streamed into the same `DecodeSink` (next M1 item) |
| AAC/M4A ≥ 4 min; other compressed formats ≥ 6 min | Streaming decode |
| AAC/M4A on WebKit, any length | Streaming decode (WebKit's `decodeAudioData` is quadratic for AAC, S4) |
| Shorter files; formats without a WebCodecs decoder on the platform (Vorbis and FLAC in WebKit) | `decodeAudioData`, then the same sink, fed from the AudioBuffer channel by channel |
| ALAC (all but Safari) and unknown formats | A named error (FR-I2) |

Why the threshold:
- **`decodeAudioData`'s memory grows by about 77 MB per minute for AAC and 44 for MP3 (S4).** The copies add about 21 MB per minute. With about 430 MB of room above the baseline, AAC must stream from about 4.5 minutes and MP3 from about 6.5; 4 and 6 leave a margin.
- **Below these lengths `decodeAudioData` is 2–4× faster on the Pixel**, which keeps decode plus analysis of a 4-minute song inside NFR-3's 15 s (Essentia takes about 11 s, S1). The integrated import (later in M1) must measure the hybrid on the Pixel, including the copies built from an AudioBuffer, and adjust the numbers.

## The integrated import (same day)

`importAudio(file)` (`src/app/import.ts`) ties it together:
1. **Sniff** the first bytes (`core/decode/sniff.ts`). Files that aren't audio say what they are ("This is a MIDI file, not an audio recording").
2. **Inspect** in the decode worker: format, codec, length, whether WebCodecs decodes it, and ALAC.
3. **Reject** songs over 15 minutes before decoding.
4. **Route** (`core/decode/route.ts`) and decode.
5. **Check** the decoded length: a file more than 1% plus 0.25 s short is reported as damaged.

Pulse's PCM reader (`core/decode/pcm.ts`) handles:
- WAV: RIFF, RF64, BW64; 8/16/24/32-bit integer, 32/64-bit float, EXTENSIBLE, µ-law and A-law;
- AIFF and AIFF-C: NONE, twos, sowt, in24, in32, fl32, fl64, ulaw, alaw.

Its output goes into the same sink.

Desktop results (`MODE=import scripts/decode-matrix/desktop.mjs`, `truth.mjs`):
- **Chrome:** exact on 53 of 59 decodable fixtures. The other six are the file-inherent cases listed above. AIFF now imports, through Pulse's reader.
- **WebKit:** exact on 58 of 63, once WebKit streams everything its WebCodecs decodes. On the native path, short MP3s had picked up WebKit's `decodeAudioData` bugs: the one-frame shift, ignored mono tags, and the Vorbis offset. ALAC imports in WebKit through `decodeAudioData`, and gets a named error elsewhere.
- **Error fixtures** (`scripts/decode-matrix/error-fixtures.mjs`), with the same message in both browsers:

| Input | Result |
|---|---|
| Truncated MP3 | "seems damaged: only 1:35 of 4:00 could be decoded" |
| Truncated M4A | "incomplete (its index is missing)" |
| 16-minute MP3 | rejected before decoding |
| µ-law WAV and AIFF-C | import |
| MIDI, PNG, text, empty file | say what they are |
| Random bytes behind an ID3 tag | "MP3 … couldn't be decoded" |

Still open: the same run on the Pixel, to confirm the hybrid's memory below the thresholds.

## Integrated import on the Pixel (same day)

`MODE=import scripts/decode-matrix/pixel.mjs`: every fixture and error file behaves as in desktop Chrome (exact on 53 of 59 decoded; the same file-inherent exceptions; every error named).

Memory (peak above the page's baseline of about 175–210 MB; NFR-6 is under 600 MB in all):

| File | Path | Above baseline | In all |
|---|---|---|---|
| 4-min MP3 / FLAC / Vorbis | native | +284 to +302 MB | 475–490 MB |
| 4-min Opus | native | +406 MB | 593 MB |
| 4-min M4A / WAV | stream / pcm | +139 / +128 MB | 330–340 MB |
| 15-min WAV / M4A / FLAC 16-bit | pcm / stream | +360 / +396 / +388 MB | 551–588 MB |
| 15-min MP3 44.1 / 48 kHz, Opus | stream | +459 / +455 / +420 MB | 605–661 MB |
| 15-min FLAC 24-bit 96 kHz | stream | +566 MB | 778 MB |

- **Thresholds lowered:** Opus from 3 minutes, AAC/M4A from 4, others from 5 (were 4 and 6). `decodeAudioData` plus the copies grow about 75 MB a minute for MP3 and FLAC and 100 for Opus.
- **NFR-6 is missed for 15-minute MP3 and Opus by up to 60 MB**, and more for 48 and 96 kHz sources. The floor is the baseline plus the two copies (318 MB at 44.1 kHz); the harness also holds the fetched file (36 MB for the MP3; a picked file is disk-backed). Options are in SPEC §11.

## Reproducing

```
node scripts/codec-fixtures.mjs && pnpm build
pnpm exec vite preview --port 4318 --strictPort &
node scripts/decode-matrix/desktop.mjs chrome     # and webkit
node scripts/decode-matrix/compare.mjs bench/results/m1/decode-chrome.json
node scripts/decode-matrix/truth.mjs bench/results/m1/decode-*.json
# Pixel: APK installed and in front, screen on, scripts/codec-matrix/push-pixel.sh done
adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof app.pulse.metronome)
node scripts/decode-matrix/pixel.mjs <rendererPid> [id-filter]
node scripts/mp3-calibration.mjs   # regenerates src/core/decode/mp3-calibration.ts
```
