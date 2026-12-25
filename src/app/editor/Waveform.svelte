<script lang="ts">
  import { untrack } from 'svelte'
  import type { Range } from '../../core/beatmap/edit'
  import type { Section } from '../../core/beatmap/types'
  import type { PlayedBeat } from '../../core/click/events'
  import type { LoopRegion } from '../../core/practice/loop'
  import { peakColumns, type Peaks } from '../../core/waveform/peaks'
  import {
    barNumbers,
    barStep,
    clampView,
    fitView,
    follow,
    formatTime,
    lowerBound,
    nearestBeat,
    tickStep,
    timeAt,
    xAt,
    zoomAt,
    type View,
  } from '../../core/waveform/view'

  /**
   * The editor's waveform (SPEC FR-E1, FR-E4): Canvas drawing of the peaks, beat markers with
   * downbeats emphasized, a bar ruler, sections, the selection and the playhead.
   *
   * Pointer: drag to scroll, pinch (or Ctrl + wheel) to zoom, tap to move the playhead. With
   * `editable`: drag a marker to move that beat, double-tap to add one. With `selectMode`: drag
   * to select a range. Keyboard: ← → move the selected beat (Shift: 10 ms), Delete removes it,
   * + and − zoom.
   */
  interface Props {
    peaks: Peaks
    duration: number
    /** The beats the click plays, in display time (nudge included). */
    beats: readonly PlayedBeat[]
    sections: readonly Section[]
    position: number
    playing: boolean
    editable: boolean
    selectMode: boolean
    selection: Range | null
    /** The practice loop, snapped to bars; `loopOn`: whether it plays. */
    loop: LoopRegion | null
    loopOn: boolean
    selectedBeat: number | null
    onseek: (t: number) => void
    onselectbeat: (index: number | null) => void
    onmovebeat: (index: number, t: number) => void
    onaddbeat: (t: number) => void
    ondeletebeat: (index: number) => void
    onselect: (range: Range | null) => void
  }

  const {
    peaks,
    duration,
    beats,
    sections,
    position,
    playing,
    editable,
    selectMode,
    selection,
    loop,
    loopOn,
    selectedBeat,
    onseek,
    onselectbeat,
    onmovebeat,
    onaddbeat,
    ondeletebeat,
    onselect,
  }: Props = $props()

  const HEIGHT = 180
  const RULER = 20
  const TIMES = 16
  /** Pointer distance that still counts as a tap, and the reach for grabbing a marker. */
  const TAP_PX = 5
  const HIT_PX = 12

  let canvas = $state<HTMLCanvasElement>()
  let width = $state(0)
  let view = $state.raw<View>({ start: 0, secPerPx: 0.01 })
  let drag = $state.raw<{ index: number; t: number } | null>(null)
  let selecting = $state.raw<Range | null>(null)

  const times = $derived(beats.map((beat) => beat.t))
  const bars = $derived(barNumbers(beats))

  // A new song, or the first layout: show all of it. A resize keeps the zoom.
  let fittedFor = -1
  $effect(() => {
    if (width === 0) return
    if (duration !== fittedFor) {
      fittedFor = duration
      view = fitView(duration, width)
    } else
      view = clampView(
        untrack(() => view),
        duration,
        width,
      )
  })

  // Keep the playhead on screen while playing.
  $effect(() => {
    if (!playing || width === 0) return
    const current = untrack(() => view)
    const next = follow(current, position, duration, width)
    if (next !== current) view = next
  })

  $effect(() => {
    if (!canvas) return
    const observer = new ResizeObserver(([entry]) => {
      width = Math.floor(entry!.contentRect.width)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  })

  function setView(next: View) {
    view = clampView(next, duration, width)
  }

  export function zoom(factor: number) {
    setView(zoomAt(view, factor, width / 2, duration, width))
  }

  export function fit() {
    setView(fitView(duration, width))
  }

  // ── Drawing ────────────────────────────────────────────────────────────────────────────────

  function colors(element: HTMLElement) {
    const style = getComputedStyle(element)
    const get = (name: string) => style.getPropertyValue(name).trim()
    return {
      bg: get('--bg'),
      wave: get('--text-muted'),
      text: get('--text'),
      muted: get('--text-muted'),
      accent: get('--accent'),
    }
  }

  $effect(() => {
    if (!canvas || width === 0) return
    const ratio = window.devicePixelRatio || 1
    const pixels = [Math.round(width * ratio), Math.round(HEIGHT * ratio)] as const
    if (canvas.width !== pixels[0]) canvas.width = pixels[0]
    if (canvas.height !== pixels[1]) canvas.height = pixels[1]
    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw(context, colors(canvas))
  })

  function draw(g: CanvasRenderingContext2D, c: ReturnType<typeof colors>) {
    const top = RULER
    const bottom = HEIGHT - TIMES
    const middle = (top + bottom) / 2
    const half = (bottom - top) / 2 - 2
    const end = timeAt(view, width)
    g.clearRect(0, 0, width, HEIGHT)
    g.fillStyle = c.bg
    g.fillRect(0, 0, width, HEIGHT)

    // Selection (or the one being dragged out).
    const range = selecting ?? selection
    if (range) {
      g.fillStyle = c.accent
      g.globalAlpha = 0.18
      g.fillRect(xAt(view, range[0]), top, xAt(view, range[1]) - xAt(view, range[0]), bottom - top)
      g.globalAlpha = 1
    }

    // Peaks.
    const columns = peakColumns(peaks, view.start, view.secPerPx, width)
    g.fillStyle = c.wave
    g.globalAlpha = 0.4
    for (let x = 0; x < width; x++) {
      const min = columns[2 * x]!
      const max = columns[2 * x + 1]!
      const y0 = middle - max * half
      g.fillRect(x, y0, 1, Math.max(1, middle - min * half - y0))
    }
    g.globalAlpha = 1

    // Time labels along the bottom.
    const step = tickStep(view.secPerPx)
    g.font = '11px system-ui, sans-serif'
    g.textBaseline = 'bottom'
    g.fillStyle = c.muted
    for (let t = Math.ceil(view.start / step) * step; t <= end; t += step) {
      const x = Math.round(xAt(view, t)) + 0.5
      g.fillRect(x, bottom, 1, 4)
      g.fillText(formatTime(t, step), x + 3, HEIGHT)
    }

    // Section starts; a label that would run into the previous one is left out.
    g.textBaseline = 'top'
    let labelEnd = -Infinity
    sections.forEach((section, i) => {
      if (section.start < view.start - 1 || section.start > end) return
      const x = Math.round(xAt(view, section.start)) + 0.5
      if (i > 0) {
        g.strokeStyle = c.text
        g.setLineDash([3, 3])
        g.beginPath()
        g.moveTo(x, top)
        g.lineTo(x, bottom)
        g.stroke()
        g.setLineDash([])
      }
      const meter = section.meter ? `${section.meter.num}/${section.meter.den}` : 'beats only'
      const bpm = section.bpm ? ` · ${section.bpm.toFixed(1)}` : ''
      const text = `${meter}${bpm}`
      const at = Math.max(x, 0) + 4
      if (at < labelEnd + 8) return
      const textWidth = g.measureText(text).width
      g.fillStyle = c.bg
      g.globalAlpha = 0.8
      g.fillRect(at - 3, top + 1, textWidth + 6, 15)
      g.globalAlpha = 1
      g.fillStyle = c.text
      g.fillText(text, at, top + 2)
      labelEnd = at + textWidth
    })

    // Beats, and bar numbers in the ruler.
    const first = Math.max(0, lowerBound(times, view.start - 1))
    const last = lowerBound(times, end + 1)
    const dense = (end - view.start) / Math.max(1, last - first) < 4 * view.secPerPx
    // Bar lines and numbers thin out to every 2nd, 4th, … bar as the bars get close.
    const barsOnScreen = Math.max(1, (bars[Math.max(first, last - 1)] ?? 0) - (bars[first] ?? 0))
    const pxPerBar =
      (xAt(view, times[Math.max(first, last - 1)] ?? 0) - xAt(view, times[first] ?? 0)) /
      barsOnScreen
    const lineStep = barStep(pxPerBar, 6)
    const labelStep = barStep(pxPerBar, 28)
    for (let i = first; i < last; i++) {
      const beat = beats[i]!
      const t = drag?.index === i ? drag.t : beat.t
      const x = Math.round(xAt(view, t)) + 0.5
      const bar = bars[i]!
      const down = beat.barPos === 1 && (bar - 1) % lineStep === 0
      if (beat.barPos === 1 && !down) continue
      if (down) {
        g.fillStyle = c.accent
        g.fillRect(x - 0.5, top, lineStep === 1 ? 2 : 1, bottom - top)
        if ((bar - 1) % labelStep === 0) {
          g.fillStyle = c.text
          g.textBaseline = 'middle'
          g.fillText(String(bar), x + 3, RULER / 2)
        }
      } else if (!dense) {
        g.fillStyle = c.text
        g.globalAlpha = 0.8
        g.fillRect(x, top, 1, bottom - top)
        g.globalAlpha = 1
      }
      g.fillStyle = down ? c.accent : c.muted
      if (!dense || down) g.fillRect(x - 0.5, 0, 2, 5)
      if (i === selectedBeat) {
        g.fillStyle = c.text
        g.beginPath()
        g.arc(x, bottom - 7, 6, 0, Math.PI * 2)
        g.fill()
      }
    }

    // The loop: a bar along the ruler with its ends marked; while it is on, the rest is dimmed.
    if (loop) {
      const from = xAt(view, loop.start)
      const to = xAt(view, loop.end)
      if (loopOn) {
        g.fillStyle = c.bg
        g.globalAlpha = 0.6
        g.fillRect(0, top, Math.max(0, from), bottom - top)
        g.fillRect(to, top, Math.max(0, width - to), bottom - top)
        g.globalAlpha = 1
      }
      g.fillStyle = loopOn ? c.accent : c.muted
      g.fillRect(from, top - 4, to - from, 4)
      for (const x of [from, to - 2]) g.fillRect(x, top - 4, 2, bottom - top + 4)
    }

    // Playhead.
    const px = Math.round(xAt(view, position)) + 0.5
    if (px >= 0 && px <= width) {
      g.fillStyle = c.text
      g.fillRect(px - 0.5, 0, 2, HEIGHT)
    }
  }

  // ── Pointer and keyboard ───────────────────────────────────────────────────────────────────

  type Gesture =
    | { kind: 'pan'; x0: number; view0: View; moved: boolean }
    | { kind: 'beat'; index: number; x0: number; moved: boolean }
    | { kind: 'select'; x0: number; t0: number }
    | { kind: 'pinch'; distance0: number; middle0: number; view0: View }

  // Pointer x positions: read by the handlers only, never drawn, so not reactive.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const pointers = new Map<number, number>()
  let gesture: Gesture | null = null
  let lastTap = { at: 0, x: -100 }

  const localX = (event: PointerEvent | WheelEvent) =>
    event.clientX - canvas!.getBoundingClientRect().left

  function startPinch() {
    const [a, b] = [...pointers.values()]
    gesture = {
      kind: 'pinch',
      distance0: Math.max(10, Math.abs(a! - b!)),
      middle0: (a! + b!) / 2,
      view0: view,
    }
    drag = null
    selecting = null
  }

  function pointerdown(event: PointerEvent) {
    canvas!.setPointerCapture(event.pointerId)
    const x = localX(event)
    pointers.set(event.pointerId, x)
    if (pointers.size === 2) return startPinch()
    if (pointers.size > 2) return
    const t = timeAt(view, x)
    const hit = editable ? nearestBeat(times, t, HIT_PX * view.secPerPx) : -1
    if (hit >= 0) {
      gesture = { kind: 'beat', index: hit, x0: x, moved: false }
      onselectbeat(hit)
    } else if (selectMode) {
      gesture = { kind: 'select', x0: x, t0: t }
    } else {
      gesture = { kind: 'pan', x0: x, view0: view, moved: false }
    }
  }

  function pointermove(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return
    const x = localX(event)
    pointers.set(event.pointerId, x)
    if (!gesture) return
    if (gesture.kind === 'pinch') {
      if (pointers.size < 2) return
      const [a, b] = [...pointers.values()]
      const factor = Math.max(10, Math.abs(a! - b!)) / gesture.distance0
      const middle = (a! + b!) / 2
      const anchor = timeAt(gesture.view0, gesture.middle0)
      const secPerPx = gesture.view0.secPerPx / factor
      setView({ secPerPx, start: anchor - middle * secPerPx })
    } else if (gesture.kind === 'beat') {
      if (Math.abs(x - gesture.x0) > TAP_PX) gesture.moved = true
      if (gesture.moved) drag = { index: gesture.index, t: timeAt(view, x) }
    } else if (gesture.kind === 'select') {
      const t = timeAt(view, x)
      selecting = [
        Math.max(0, Math.min(t, gesture.t0)),
        Math.min(duration, Math.max(t, gesture.t0)),
      ]
    } else {
      if (Math.abs(x - gesture.x0) > TAP_PX) gesture.moved = true
      setView({ ...gesture.view0, start: gesture.view0.start - (x - gesture.x0) * view.secPerPx })
    }
  }

  function pointerup(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return
    const x = localX(event)
    const current = gesture
    if (current?.kind === 'pinch') {
      // One finger stays down: carry on as a scroll from where it is.
      const rest = [...pointers.values()][0]
      gesture = rest === undefined ? null : { kind: 'pan', x0: rest, view0: view, moved: true }
      return
    }
    gesture = null
    if (event.type === 'pointercancel') {
      drag = null
      selecting = null
      return
    }
    if (current?.kind === 'beat' && current.moved && drag) {
      onmovebeat(current.index, drag.t)
    } else if (current?.kind === 'select') {
      if (Math.abs(x - current.x0) > TAP_PX && selecting) onselect(selecting)
      else tap(x)
    } else if (current?.kind === 'pan' && !current.moved) {
      tap(x)
    }
    drag = null
    selecting = null
  }

  function tap(x: number) {
    const t = Math.max(0, Math.min(duration, timeAt(view, x)))
    const now = performance.now()
    const double = now - lastTap.at < 350 && Math.abs(x - lastTap.x) < HIT_PX
    lastTap = double ? { at: 0, x: -100 } : { at: now, x }
    if (double && editable) onaddbeat(t)
    else {
      onselectbeat(null)
      onselect(null)
      onseek(t)
    }
  }

  // Non-passive, so Ctrl + wheel can zoom instead of zooming the page.
  $effect(() => {
    if (!canvas) return
    const element = canvas
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        setView(zoomAt(view, Math.exp(-event.deltaY * 0.01), localX(event), duration, width))
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault()
        const delta = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
        setView({ ...view, start: view.start + delta * view.secPerPx })
      }
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  })

  function keydown(event: KeyboardEvent) {
    if (event.key === '+' || event.key === '=') zoom(2)
    else if (event.key === '-') zoom(0.5)
    else if (event.key === 'Escape') {
      onselect(null)
      onselectbeat(null)
    } else if (editable && selectedBeat !== null && beats[selectedBeat]) {
      const step = event.shiftKey ? 0.01 : 0.001
      if (event.key === 'ArrowLeft') onmovebeat(selectedBeat, beats[selectedBeat]!.t - step)
      else if (event.key === 'ArrowRight') onmovebeat(selectedBeat, beats[selectedBeat]!.t + step)
      else if (event.key === 'Delete' || event.key === 'Backspace') ondeletebeat(selectedBeat)
      else return
    } else return
    event.preventDefault()
  }
</script>

<div class="waveform">
  <canvas
    bind:this={canvas}
    style:height="{HEIGHT}px"
    class:select={selectMode}
    tabindex="0"
    aria-label="Waveform with beat markers. Drag to scroll, pinch or Ctrl and wheel to zoom, tap to move the playhead."
    onpointerdown={pointerdown}
    onpointermove={pointermove}
    onpointerup={pointerup}
    onpointercancel={pointerup}
    onkeydown={keydown}
  ></canvas>
  <div class="zoom">
    <button type="button" class="ghost" onclick={() => zoom(0.5)} aria-label="Zoom out">−</button>
    <button type="button" class="ghost" onclick={() => zoom(2)} aria-label="Zoom in">+</button>
    <button type="button" class="ghost" onclick={fit}>Whole song</button>
  </div>
</div>

<style>
  .waveform {
    margin: 1rem 0 0.5rem;
  }

  canvas {
    display: block;
    width: 100%;
    border-radius: 0.5rem;
    touch-action: none;
    cursor: grab;
  }

  canvas.select {
    cursor: crosshair;
  }

  canvas:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  .zoom {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
    margin-top: 0.4rem;
  }

  .ghost {
    min-width: 2.5rem;
    min-height: 2.25rem;
    padding: 0 0.75rem;
    background: transparent;
    color: var(--text);
    border: 1px solid var(--text-muted);
  }
</style>
