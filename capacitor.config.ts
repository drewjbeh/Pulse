import type { CapacitorConfig } from '@capacitor/cli'

// WebView debugging (chrome://inspect, used for spike timings and bench.html) is on by default in
// debug builds and off in release builds, so it isn't set here.
const config: CapacitorConfig = {
  // Android package name. It can't change after the app is installed without a reinstall.
  appId: 'app.pulse.metronome',
  appName: 'Pulse',
  webDir: 'dist',
}

export default config
