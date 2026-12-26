# Pulse

Offline smart metronome. Pulse finds the tempo, beats and downbeats in an audio file, builds a
click track that follows them, and exports the click alone or mixed with the song. Everything
runs on the device; nothing is uploaded.

- Spec: [docs/SPEC.md](docs/SPEC.md)
- Plan: [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)

## Setup (macOS)

```sh
./scripts/setup-android.sh   # JDK 21, Android SDK, pnpm (one time)
pnpm install
```

## Develop

| Command                       | What it does                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`                    | Dev server at http://localhost:5173                                                       |
| `pnpm verify`                 | Type check, lint, format check, unit tests                                                |
| `pnpm test:e2e`               | Playwright tests against the production build (needs `pnpm exec playwright install` once) |
| `pnpm build` / `pnpm preview` | Production build (PWA) and local preview at http://localhost:4173                         |

## Android (Pixel)

Turn on USB debugging on the phone, connect it, then:

```sh
pnpm android:run        # build web app → sync → Gradle debug APK → install → launch
```

In other apps, choose _Open with Pulse_ or share an audio file with Pulse to open it there.

Inspect the app's WebView from desktop Chrome at `chrome://inspect`.

## Layout

```
src/app/        Svelte UI
src/core/       platform-neutral logic (no DOM): runs in workers, Node and Vitest
src/workers/    Web Worker entry points
src/platform/   web vs Android (Capacitor) differences
tests/e2e/      Playwright tests
android/        Capacitor Android project
```
