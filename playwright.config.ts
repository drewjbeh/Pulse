import { defineConfig, devices } from '@playwright/test'

// Not 4173 (vite preview's default): a leftover `pnpm preview` must never be tested by mistake.
const PORT = 4317
const isCI = Boolean(process.env['CI'])
// Playwright's Firefox build (Nightly 159) exits at launch on macOS 27 ("Could not find profile
// folder"), so it is opt-in until that is fixed upstream: PW_FIREFOX=1 pnpm test:e2e
const includeFirefox = Boolean(process.env['PW_FIREFOX'])

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  // Tests run against the production build (service worker, precache, CSP all as shipped).
  webServer: {
    command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // Always build and serve fresh; fail loudly if the port is taken.
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(includeFirefox ? [{ name: 'firefox', use: { ...devices['Desktop Firefox'] } }] : []),
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    // Mobile viewport and touch in desktop Chromium. Not the Android WebView: that is checked on the Pixel.
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
})
