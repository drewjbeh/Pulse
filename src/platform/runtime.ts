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
