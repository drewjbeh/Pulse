import { Capacitor } from '@capacitor/core'

/** True inside the Capacitor Android app, false in a browser or installed PWA. */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}

/** 'web' | 'android' | 'ios' */
export function platformName(): string {
  return Capacitor.getPlatform()
}

/** True when running as an installed PWA window rather than a browser tab. */
export function isInstalledPwa(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches
}

/**
 * True in WebKit (Safari, iOS browsers), false in Chromium (Chrome, Edge, the Android WebView)
 * and Firefox. Used only to route AAC to the streaming decode, because WebKit's
 * `decodeAudioData` is quadratic for AAC (S4); correctness never depends on it.
 */
export function isWebKitEngine(): boolean {
  const ua = navigator.userAgent
  return /AppleWebKit/.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|Android/.test(ua)
}
