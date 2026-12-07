import { writable } from 'svelte/store'
import { isNativeApp } from './runtime'

/** A new version has been downloaded and is waiting; the UI offers a reload. */
export const updateReady = writable(false)

let applyUpdate: ((reloadPage?: boolean) => Promise<void>) | undefined

/**
 * Registers the offline service worker for the browser/PWA build.
 *
 * Skipped inside the Android app: its assets are already in the APK, and a service worker there
 * would keep serving the previous version's cached files after an APK update.
 */
export async function registerServiceWorker(): Promise<void> {
  if (import.meta.env.DEV || isNativeApp() || !('serviceWorker' in navigator)) return
  const { registerSW } = await import('virtual:pwa-register')
  applyUpdate = registerSW({
    immediate: true,
    onNeedRefresh: () => updateReady.set(true),
  })
}

/** Activates the waiting version and reloads. Only call on explicit user action. */
export async function reloadWithUpdate(): Promise<void> {
  await applyUpdate?.(true)
}
