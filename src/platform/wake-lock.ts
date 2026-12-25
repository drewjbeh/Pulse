/**
 * Keeps the screen on, for playing along without touching the device. Returns a function that
 * lets it turn off again. The lock ends by itself when the page is hidden, so it is asked for
 * anew when the page comes back. Without the API, or where it is refused (battery saver), the
 * screen turns off as usual.
 */
export function keepScreenOn(): () => void {
  let lock: WakeLockSentinel | null = null
  let done = false
  const request = async () => {
    if (done || document.visibilityState !== 'visible') return
    const got = await navigator.wakeLock?.request('screen').catch(() => null)
    if (done) void got?.release()
    else lock = got ?? null
  }
  document.addEventListener('visibilitychange', request)
  void request()
  return () => {
    done = true
    document.removeEventListener('visibilitychange', request)
    void lock?.release()
  }
}
