import { registerPlugin } from '@capacitor/core'
import { isNativeApp } from './runtime'

/** android/app/src/main/java/app/pulse/metronome/DeviceStoragePlugin.java */
const DeviceStorage = registerPlugin<{ free(): Promise<{ bytes: number }> }>('DeviceStorage')

/**
 * Free bytes on the device in the Android app, where the quota WebView reports is a fixed 10 GB
 * whatever is free. Null in a browser, whose quota takes the disk into account.
 */
export async function deviceFree(): Promise<number | null> {
  if (!isNativeApp()) return null
  return DeviceStorage.free().then(
    ({ bytes }) => bytes,
    () => null,
  )
}
