# Drum removal: specification and plan for a later release

**Status:** proposal, 2026-12-26. Nothing is built, and nothing has been measured on the Pixel yet. Starts after v1 (M7), as milestone M8 of the [plan](IMPLEMENTATION_PLAN.md).

**Goal:** play along with a song without its drums, with Pulse's click, loop and slow-down as usual. Drums first; other instruments later.

## 1. Can it work offline?

| Where | Answer | Why |
|---|---|---|
| Computer (browser) | **Yes** | Others already run such models in the browser on the graphics chip. One reports 73 s for a 4-minute song on an M4 Max [1] |
| Phone in general | **Yes** | Shown by several projects with native apps: one minute of music in 21 s on a Galaxy S23 Ultra [2], a 3.5-minute song in about 3 minutes on an S24 Ultra [3] |
| **Pixel 6 Pro** | **Probably, but the time is unknown until measured** | No measurement exists for its chip, or for any phone's web view. A rough guess for HT Demucs only: 3 to 8 minutes for a 4-minute song, possibly 15, with 1.5 to 2.5 GB of memory. SCNet (§2) could take several times longer |

The guess scales the S23 Ultra's time by the two phones' graphics benchmark and adds an assumed penalty for running in the app's web view. No decision should rest on it, so the work starts with a test on the phone (§5, step 1).

It can't be done live while the song plays. The drums are separated once, in the background, and the result is saved with the song. After that, playback costs no more than today.

**Online services are therefore not needed to make it possible.** They stay as a fallback (§6).

## 2. Method

A neural network estimates the drums, and Pulse subtracts them: *song − drums*. Everything the network doesn't take for drums stays as recorded. The network's mistakes are heard as faint leftovers of cymbals and snare, or as small holes in guitars and vocals. No measured comparison with the other way (adding up the remaining instruments) was found, so step 1 compares both by ear, with SCNet, which gives all four parts.

### Candidate models

Drum quality is SDR in dB, higher is better. The figures come from the models' authors, on the usual test set.

| Model | Drum quality | Size | Speed | Licence of the weights |
|---|---|---|---|---|
| **HT Demucs**, drums version (`htdemucs_ft`) | 10.1 [4] | about 84 MB (16-bit) | The faster one in the browser runtime Pulse uses, measured with the standard version of the same design [5] | **Unclear.** The author: "provided only for scientific purposes" [6] |
| **SCNet** (small) | 10.5 in the paper [7]; 9.4 against 9.6 for the standard Demucs in an independent check on short excerpts [5] | **12.9 MB** (8-bit) [8] | About four times slower than Demucs in that check, on a busy computer [5] | **MIT**, as its author confirmed [9] |
| Spleeter | 5.9 to 6.7 [10] | about 40 MB per instrument | Fastest | MIT |
| Newest models (BS-RoFormer and relatives) | up to 12.9 [11] | 290 to 700 MB | Far too slow for a phone | Often unknown |

**Test the first two.** Demucs is likely the faster, SCNet is small and clearly licensed. Spleeter is the emergency option: clearly worse.

For personal use the licences are no obstacle in practice. If Pulse is ever given to others, SCNet is the safer choice. Even there, the training songs (MUSDB18) are meant for non-commercial use, and whether that affects a trained model isn't settled.

## 3. Requirements

- **FR-D1** *Remove drums* makes a version of the open song without drums, on the device. It shows progress and can be cancelled. The song can't be played, exported or analyzed meanwhile.
- **FR-D2** In practice, a switch chooses *Drums on*, *Quiet* (drums 12 dB lower) or *Off*, without losing the position, loop, speed or click.
- **FR-D3** Beats, bars and the waveform always come from the original. Every version is aligned with it to the sample.
- **FR-D4** Exports use the chosen version, and the file name says so.
- **FR-D5** The result is saved with the song, counts in the storage display, and can be deleted by itself.
- **FR-D6** The model is an optional part: added once from a file, checked against a known checksum, and removable. Without it, Pulse stays as it is.
- **FR-D7** A version without drums that was made elsewhere can be attached to a song. Pulse finds the shift (up to ±0.5 s) and the level difference (up to ±6 dB) that fit best, and corrects both. It refuses a version whose length differs by more than 1 s, whose shift isn't the same at the start and the end (within 1 ms), or which resembles the song too little (correlation). Step 2 sets that limit with real pairs and with wrong songs: no wrong song accepted, no right one refused.
- **FR-D8** Where the device can't do it (no WebGPU, too little storage or memory), Pulse says so before it starts.

| ID | Requirement | Target on the Pixel 6 Pro |
|---|---|---|
| NFR-D1 | Time for a 4-minute song | ≤ 6 minutes; wish: ≤ 2 |
| NFR-D2 | 15-minute song | Completes, in ≤ 25 minutes |
| NFR-D3 | Memory | < 2.5 GB in all; five songs in a row without the app being killed |
| NFR-D4 | Offline | No network request, model included (NFR-1 holds) |
| NFR-D5 | Playback with drums off | As without the feature: no dropouts at 50% speed, NFR-6 holds |
| NFR-D6 | Re-analysis, and export at 50% with drums off, of a 15-minute song | Both complete within NFR-6 (1.2 GB). Without drums they already take 1,115 and 957 MB |

What changes in the present [spec](SPEC.md): stem separation leaves the non-goals (§2), the optional model doesn't count for the install size (NFR-8), and separation gets its own memory limit beside NFR-6.

## 4. Design

- **What is stored:** the drums (16-bit, the song's sample rate, `songs/<id>.drums`), not the finished version. *Off* and *Quiet* are then both a subtraction when the song is loaded or the switch is used. Space: about 42 MB for 4 minutes, 159 MB for 15. An attached version is turned into the same form (*song − version*).
- **Loud songs:** a difference of two 16-bit signals can go beyond 16 bits, which would wrap around into loud clicks. Every subtraction is calculated wider and then limited to the range (saturation). The few samples this changes are counted in step 1.
- **Where it enters:** the playback copy that player and export read. Slow-down, loop, click, limiter and file formats stay as they are.
- **When the drums are in memory:** only while a playback copy is made. They are read from storage piece by piece, subtracted into the one existing copy, and dropped. *Drums on* reads the original again. Re-analysis uses the original and never loads them; an export makes no second copy.
- **Separation:** a worker of its own, with the ONNX Runtime and graphics path that the beat model already uses. Song in pieces of 8 to 11 s that overlap and are faded into each other; the drums are written to storage piece by piece. The spectrum transform and its inverse run outside the model, because exports that contain it have been reported to fail in the browser runtime.
- **Risk, wrong results on the graphics chip:** Demucs has been reported to give invalid numbers (NaN) there unless some steps run on the processor, and Pulse has already met a runtime that calculated wrongly. A model that is right on the computer proves nothing for the Pixel. So its output is compared there (step 1), and the finished feature checks every piece for invalid numbers and stops with a message.
- **Sample rate:** the models work at 44.1 kHz. For other songs only the drums are converted back, and then subtracted from the original.
- **Memory:** the player's audio is released during separation, as for a new analysis today. The model is unloaded before playback.
- **Model delivery:** *Add separation model* takes a file, as NFR-1 rules out a download. If the 13 MB model wins, bundling it is simpler for the user and worth a higher NFR-8.
- **Phone:** the screen stays on, as during playback. Whether the web view goes on in the background is unknown (step 1).
- **Later instruments:** SCNet also gives bass and vocals. The drums version of Demucs gives only drums; for the others it takes one more file each, or the standard version with all four parts (126 to 174 MB). The stored file and the switch are made per instrument, so more can follow. Guitar needs another model.
- **Beat detection** goes on using the original, since it relies on the drums. Whether the separated drums would make it *better* is a cheap experiment with the 40-song benchmark once step 1 works.

## 5. Plan

Sizes as in the implementation plan (S, M, L).

**Step 1: test, go or no-go · M.** A test page like the ones for the beat model and slow-down, with both candidate models.
1. On the computer: compare the output with the original Python version, and measure quality on a public test set.
2. On the Pixel, in the app: the output of both models against the same reference, then time, memory, heat over five songs, screen off, a 15-minute song.
3. You listen to the seed songs, as separated on the Pixel: metal with double bass and dense cymbals is the hard case. With SCNet, also *song − drums* against the sum of the other parts.

| Check | Go if |
|---|---|
| Output against the original version, **on the computer and on the Pixel** | Difference at least 40 dB below the signal, no invalid numbers |
| Drum quality | Within 1 dB of the original version |
| Time and memory | NFR-D1 to NFR-D3 |
| Your ear | You would practice with it, on at least 5 of the 6 seed songs |

**Step 2: a song with versions · M.** The switch, storage, export and *attach a version* (FR-D2 to FR-D5, FR-D7). Useful whatever step 1 says: the version can come from a computer.

**Step 3: separation in the app · M.** Worker, model file, progress and cancel (FR-D1, FR-D6, FR-D8). Tests use a tiny stand-in model, so they need no large file and stay offline.

**Step 4: hardening · S.** Every NFR on the Pixel (with re-analysis and export of a 15-minute song), interruptions, full storage, lost graphics device.

**If step 1 fails**, by what failed:

| Problem | Way out |
|---|---|
| Too slow or too much memory in the web view, quality good | A native Android plugin (LiteRT on the graphics chip). A second code path, and not proven either: one project ran HT Demucs that way, on another maker's graphics chip [2]; the other found that this route refused the model and used ONNX Runtime on the processor [3]. It needs its own test on the Pixel, and whether SCNet can be converted is open · L |
| Still too slow | Separate on the computer, practice on the phone: steps 2 and 3 cover this |
| Quality not good enough | Wait for better small models, or an online service (§6) |

## 6. Alternatives that aren't on the phone

Prices as listed on 2026-12-26.

| Option | Cost per 4-minute song | Notes |
|---|---|---|
| **Your own computer** | 0 | Demucs is free and runs offline. On the processor it takes about 6 minutes per song; a separate version made for Apple chips was reported at about 20 s on an M3 [12]. The result opens in Pulse today as a song of its own; with step 2 it joins the original and its beats |
| Moises app | Subscription; a few songs a month free | Mute the drums, export, open in Pulse. Whether the free plan exports this wasn't checked |
| Music.AI (Moises' service for developers) | $0.28 or more | Could be built in with your own key. States that uploads aren't used for training without consent [13] |
| Rented graphics server | about $0.02 | Cheapest built-in way, most upkeep |

A built-in online service would upload songs, which breaks two principles of the app: NFR-1 (offline) and NFR-2 (audio never leaves the device). If it ever comes, then as an opt-in with your own key, asked for each upload. All services make the uploader responsible for the rights to the song. A key shared by all users must never be in the app, since it can be read out.

**Order of preference:** on the phone, then your own computer, then a service.

## 7. Open decisions

| ID | Question | Default |
|---|---|---|
| Q17 | Is up to 6 minutes per song, once, acceptable on the phone? | Yes |
| Q18 | Model as a file to add, or part of the app? | A file, unless the 13 MB model wins |
| Q19 | Is an online service acceptable if the phone can't do it? | No: separate on the computer instead |

## Sources

Web research of 2026-12-26. Four researchers, and a second reading of the key claims on models, devices and services against the sources. All figures were measured or claimed by the projects themselves; none by us.

1. [audio.js stem splitter](https://audio.js.org/util/stem-splitter/) (SCNet, about 2 GB extra memory)
2. [HTDemucs-Android](https://huggingface.co/soniqo/HTDemucs-Android) (LiteRT on the graphics chip, 1.93 GiB peak)
3. [zhiyin](https://github.com/qq12cvhj/zhiyin) (ONNX Runtime on the processor)
4. [Hybrid Transformer Demucs](https://arxiv.org/abs/2211.08553)
5. [@audio/neural-separate](https://registry.npmjs.org/@audio/neural-separate) (both models in ONNX Runtime Web)
6. [Demucs issue 327](https://github.com/facebookresearch/demucs/issues/327); the later [README](https://github.com/adefossez/demucs) says "not clear"
7. [SCNet](https://arxiv.org/abs/2401.13276)
8. [SCNet for ONNX](https://huggingface.co/audiojs/scnet)
9. [SCNet issue 35](https://github.com/starrytong/SCNet/issues/35)
10. [Spleeter paper](https://github.com/deezer/spleeter/blob/master/paper.md)
11. [Moises-Light](https://arxiv.org/html/2510.06785v1), table 5 (BS-RoFormer trained with 450 extra songs)
12. [OpenKara issue 753](https://github.com/thedavidweng/openkara/issues/753) (demucs-mlx-swift)
13. [Music.AI prices](https://music.ai/pricing/) and [terms](https://music.ai/terms/)
