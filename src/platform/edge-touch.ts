import { registerPlugin } from '@capacitor/core'
import { isNativeApp } from './runtime'

/** android/app/src/main/java/app/pulse/metronome/EdgeTouchPlugin.java */
const EdgeTouch = registerPlugin<{ keep(area: Area): Promise<void> }>('EdgeTouch')

/** In physical pixels of the page. */
interface Area {
  left: number
  top: number
  right: number
  bottom: number
}
const NONE: Area = { left: 0, top: 0, right: 0, bottom: 0 }

/** Android leaves an app at most this much of each side, in CSS pixels, and cuts off the top. */
const MOST = 200

/**
 * In the Android app, a drag that begins on the element at the screen's side belongs to the
 * element: otherwise Android takes it as its Back gesture, which closes the song. Of a taller
 * element that holds for the upper part. Returns a function that ends it.
 */
export function ownEdgeTouches(element: HTMLElement): () => void {
  if (!isNativeApp()) return () => {}
  let last = JSON.stringify(NONE)
  const keep = (area: Area) => {
    const next = JSON.stringify(area)
    if (next === last) return
    last = next
    void EdgeTouch.keep(area).catch(() => {})
  }
  // No event tells that an element moved, for example because a message appeared above it.
  const look = () => {
    const box = element.getBoundingClientRect() // empty while it is hidden
    const [from, to] = [Math.max(0, box.top), box.top + Math.min(box.height, MOST)]
    if (to <= from || box.width === 0) return keep(NONE)
    const ratio = window.devicePixelRatio
    keep({
      left: Math.floor(box.left * ratio),
      top: Math.ceil(from * ratio),
      right: Math.ceil(box.right * ratio),
      bottom: Math.floor(to * ratio),
    })
  }
  look()
  const timer = setInterval(look, 300)
  return () => {
    clearInterval(timer)
    keep(NONE)
  }
}
