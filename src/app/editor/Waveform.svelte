<script lang="ts">
  import { untrack } from 'svelte'
  import type { Range } from '../../core/beatmap/edit'
  import type { Section } from '../../core/beatmap/types'
  import type { PlayedBeat } from '../../core/click/events'
  import type { LoopRegion, UnevenBar } from '../../core/practice/loop'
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
  import { ownEdgeTouches } from '../../platform/edge-touch'

  /**
   * The editor's waveform (SPEC FR-E1, FR-E4): Canvas drawing of the peaks, beat markers with
   * downbeats emphasized, a bar ruler, sections, the selection and the playhead.
   *
   * Pointer: drag to scroll, pinch (or Ctrl + wheel) to zoom, tap to move the playhead, drag the
   * loop's ends to change it. With `editable`: drag a marker to move that beat, double-tap to add
   * one. With `markMode`: tap a beat to make it beat 1, or no longer (FR-E8). With `selectMode`:
   * drag to select a range. Keyboard: ← → move the selected beat (Shift: 10 ms), or with
   * `markMode` go to the next one; 1 makes it beat 1 or no longer, Delete removes it, + and − zoom.
   */
  interface Props {
    peaks: Peaks
    duration: number
    /** The beats the click plays, in display time (nudge included). */
    beats: readonly PlayedBeat[]
    sections: readonly Section[]
    position: number
    playing: boolean
    /** Bars without the usual number of beats. */
    uneven: readonly UnevenBar[]
    editable: boolean
    markMode: boolean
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
    /** Null: the one at the playhead. */
    onmarkbeat: (index: number | null) => void
    /** To the next beat (1) or the one before (−1). */
    onstep: (by: 1 | -1) => void
    onselect: (range: Range | null) => void
    /** The loop's end was dragged; not snapped. */
    onloop: (region: LoopRegion) => void
  }

  const {
    peaks,
    duration,
    beats,
    sections,
    position,
    playing,
    uneven,
    editable,
    markMode,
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
    onmarkbeat,
    onstep,
    onselect,
    onloop,
  }: Props = $props()

  /** Bar numbers, and below them the loop's bar with its handles. */
  const RULER = 28
  const TIMES = 16
  /** Pointer distance that still counts as a tap, and the reach for grabbing a marker. */
  const TAP_PX = 5
  const HIT_PX = 12
  const HANDLE_PX = 22
  /** Beats at least this far apart can be told from each other by a finger, and numbered. */
  const BEAT_PX = 16

  let canvas = $state<HTMLCanvasElement>()
  let width = $state(0)
  let height = $state(0)
  let view = $state.raw<View>({ start: 0, secPerPx: 0.01 })
  let drag = $state.raw<{ index: number; t: number } | null>(null)
  let selecting = $state.raw<Range | null>(null)
  let looping = $state.raw<LoopRegion | null>(null)
  /** A finger or the mouse is on it: the view stays where it is held. */
  let touching = $state(false)
  /** It shows a beat the user went to while the song plays elsewhere, until the song gets there. */
  let away = false
  /** A loop set while the waveform was hidden. */
  let unseen: LoopRegion | null = null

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
    if (unseen) untrack(() => reveal(unseen!))
    unseen = null
  })

  // Keep the playhead on screen while playing.
  $effect(() => {
    // The first tap that zooms in shows a beat without choosing it.
    if (!playing || (selectedBeat === null && !markMode)) away = false
    if (!playing || touching || width === 0) return
    const current = untrack(() => view)
    if (away) {
      const x = xAt(current, position)
      if (x < 0 || x > width * 0.9) return
      away = false
    }
    const next = follow(current, position, duration, width)
    if (next !== current) view = next
  })

  $effect(() => {
    if (!canvas) return
    const observer = new ResizeObserver(([entry]) => {
      width = Math.floor(entry!.contentRect.width)
      if (width === 0) letGo()
      height = Math.floor(entry!.contentRect.height)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  })

  $effect(() => (canvas ? ownEdgeTouches(canvas) : undefined))

  function setView(next: View) {
    view = clampView(next, duration, width)
  }

  export function zoom(factor: number) {
    setView(zoomAt(view, factor, width / 2, duration, width))
  }

  export function fit() {
    setView(fitView(duration, width))
  }

  /** Zooms to a region too small to grab its ends, and scrolls to one that is out of sight. */
  export function reveal({ start, end }: LoopRegion) {
    if (width === 0) {
      unseen = { start, end }
      return
    }
    const [from, to] = [xAt(view, start), xAt(view, end)]
    const small = to - from < 4 * HANDLE_PX
    if (!small && from < width - HANDLE_PX && to > HANDLE_PX) return
    const secPerPx = small ? (end - start) / (0.6 * width) : view.secPerPx
    setView({ start: (start + end) / 2 - (secPerPx * width) / 2, secPerPx })
  }

  /** Pixels from beat to beat around this one: the usual gap, as there may be a break beside it. */
  function beatPx(index: number): number {
    const around = times.slice(Math.max(0, index - 2), index + 3)
    const gaps = around.slice(1).map((t, i) => t - around[i]!)
    gaps.sort((a, b) => a - b)
    return (gaps[(gaps.length - 1) >> 1] ?? Infinity) / view.secPerPx
  }

  /** Scrolls to a beat, and zooms in where the beats are too close to pick one. */
  export function showBeat(index: number) {
    const t = times[index]
    if (t === undefined || width === 0) return
    away = playing
    const px = beatPx(index)
    const x = xAt(view, t)
    if (px >= BEAT_PX && x > 2 * HANDLE_PX && x < width - 2 * HANDLE_PX) return
    const secPerPx = px >= BEAT_PX ? view.secPerPx : (view.secPerPx * px) / (2 * BEAT_PX)
    setView({ start: t - (width / 2) * secPerPx, secPerPx })
  }

  // ── Drawing ────────────────────────────────────────────────────────────────────────────────

  function colors(element: HTMLElement) {
    const style = getComputedStyle(element)
    const get = (name: string) => style.getPropertyValue(name).trim()
    return {
      bg: get('--well'),
      wave: get('--wave'),
      text: get('--text'),
      muted: get('--text-muted'),
      accent: get('--accent'),
      warn: get('--warn'),
    }
  }

  $effect(() => {
    if (!canvas || width === 0 || height === 0) return
    const ratio = window.devicePixelRatio || 1
    const pixels = [Math.round(width * ratio), Math.round(height * ratio)] as const
    if (canvas.width !== pixels[0]) canvas.width = pixels[0]
    if (canvas.height !== pixels[1]) canvas.height = pixels[1]
    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    draw(context, colors(canvas))
  })

  function draw(g: CanvasRenderingContext2D, c: ReturnType<typeof colors>) {
    const top = RULER
    const bottom = height - TIMES
    const middle = (top + bottom) / 2
    const half = (bottom - top) / 2 - 2
    const end = timeAt(view, width)
    const region = looping ?? loop
    const [loopFrom, loopTo] = region ? [xAt(view, region.start), xAt(view, region.end)] : [0, 0]
    const looped = region !== null && (loopOn || looping !== null)
    g.fillStyle = c.bg
    g.fillRect(0, 0, width, height)

    // The loop's background.
    if (looped) {
      g.fillStyle = c.accent
      g.globalAlpha = 0.14
      g.fillRect(loopFrom, top, loopTo - loopFrom, bottom - top)
      g.globalAlpha = 1
    }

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
    // Brightest in the loop, darkest around it.
    for (let x = 0; x < width; x++) {
      const bright = x >= loopFrom && x < loopTo
      g.fillStyle = !looped ? c.muted : bright ? c.text : c.wave
      const min = columns[2 * x]!
      const max = columns[2 * x + 1]!
      const y0 = middle - max * half
      g.fillRect(x, y0, 1, Math.max(1, middle - min * half - y0))
    }

    // Time labels along the bottom.
    const step = tickStep(view.secPerPx)
    g.font = '12px Barlow, system-ui, sans-serif'
    g.textBaseline = 'bottom'
    g.fillStyle = c.muted
    for (let t = Math.ceil(view.start / step) * step; t <= end; t += step) {
      const x = Math.round(xAt(view, t)) + 0.5
      g.fillRect(x, bottom, 1, 4)
      g.fillText(formatTime(t, step), x + 3, height)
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

    // Uneven bars are marked in the ruler: wrong ones are easy to find.
    g.fillStyle = c.warn
    g.globalAlpha = 0.4
    for (const { index, beats: count } of uneven) {
      const [from, to] = [xAt(view, times[index]!), xAt(view, times[index + count] ?? duration)]
      if (to > 0 && from < width) g.fillRect(from, 0, Math.max(3, to - from), top - 10)
    }
    g.globalAlpha = 1

    // Beats, and bar numbers in the ruler.
    const first = Math.max(0, lowerBound(times, view.start - 1))
    const last = lowerBound(times, end + 1)
    const dense = (end - view.start) / Math.max(1, last - first) < 4 * view.secPerPx
    // Bar lines and numbers thin out to every 2nd, 4th, … bar as the bars get close.
    const numbered =
      markMode && (end - view.start) / Math.max(1, last - first) >= BEAT_PX * view.secPerPx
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
          g.fillText(String(bar), x + 3, 8)
        }
      } else if (!dense) {
        g.fillStyle = c.text
        g.globalAlpha = 0.35
        g.fillRect(x, top, 1, bottom - top)
        g.globalAlpha = 1
      }
      g.fillStyle = down ? c.accent : c.muted
      if (!dense || down) g.fillRect(x - 0.5, 0, 2, 5)
      if (numbered && beat.barPos !== null) {
        g.textBaseline = 'middle'
        g.fillStyle = beat.barPos === 1 ? c.accent : c.text
        g.fillText(String(beat.barPos), x + 4, top + 28)
      }
      if (i === selectedBeat) {
        g.fillStyle = c.text
        g.beginPath()
        g.arc(x, bottom - 7, 6, 0, Math.PI * 2)
        g.fill()
      }
    }

    // The loop: a bar under the ruler, with a handle to drag at each end.
    if (region) {
      g.fillStyle = looped ? c.accent : c.muted
      g.fillRect(loopFrom, top - 9, loopTo - loopFrom, 5)
      for (const x of [loopFrom, loopTo]) {
        g.fillRect(x - 1, top - 7, 2, bottom - top + 7)
        g.beginPath()
        g.arc(x, top - 6.5, 8, 0, Math.PI * 2)
        g.fill()
      }
    }

    // Playhead.
    const px = Math.round(xAt(view, position)) + 0.5
    if (px >= 0 && px <= width) {
      g.fillStyle = c.text
      g.fillRect(px - 0.5, 0, 2, height)
    }
  }

  // ── Pointer and keyboard ───────────────────────────────────────────────────────────────────

  type Gesture =
    | { kind: 'pan'; x0: number; view0: View; moved: boolean }
    | { kind: 'beat'; index: number; x0: number; moved: boolean }
    | { kind: 'select'; x0: number; t0: number }
    // `off`: how far beside the end it was grabbed.
    | { kind: 'loop'; edge: 'start' | 'end'; x0: number; off: number; moved: boolean }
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
    looping = null
  }

  /** Ends any gesture: a hidden element hears no more of it. */
  function letGo() {
    pointers.clear()
    gesture = null
    drag = null
    selecting = null
    looping = null
    touching = false
  }

  /** The loop's end whose handle is here. */
  function handleAt(x: number, y: number): 'start' | 'end' | null {
    if (!loop || y > RULER + HANDLE_PX / 2) return null
    const [from, to] = [xAt(view, loop.start), xAt(view, loop.end)].map((at) => Math.abs(at - x))
    if (Math.min(from!, to!) > HANDLE_PX) return null
    return from! < to! ? 'start' : 'end'
  }

  function pointerdown(event: PointerEvent) {
    canvas!.setPointerCapture(event.pointerId)
    const x = localX(event)
    pointers.set(event.pointerId, x)
    touching = true
    if (pointers.size === 2) return startPinch()
    if (pointers.size > 2) return
    const t = timeAt(view, x)
    const edge = handleAt(x, event.clientY - canvas!.getBoundingClientRect().top)
    const hit = editable && !edge ? nearestBeat(times, t, HIT_PX * view.secPerPx) : -1
    if (edge && loop) {
      gesture = { kind: 'loop', edge, x0: x, off: xAt(view, loop[edge]) - x, moved: false }
    } else if (hit >= 0) {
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
    } else if (gesture.kind === 'loop') {
      if (Math.abs(x - gesture.x0) > TAP_PX) gesture.moved = true
      if (gesture.moved && loop) {
        const t = Math.max(0, Math.min(duration, timeAt(view, x + gesture.off)))
        const other = gesture.edge === 'start' ? loop.end : loop.start
        looping = { start: Math.min(t, other), end: Math.max(t, other) }
      }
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
    touching = pointers.size > 0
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
      looping = null
      return
    }
    if (current?.kind === 'beat' && current.moved && drag) {
      onmovebeat(current.index, drag.t)
    } else if (current?.kind === 'select') {
      if (Math.abs(x - current.x0) > TAP_PX && selecting) onselect(selecting)
      else tap(x)
    } else if (current?.kind === 'loop' && current.moved && looping) {
      onloop(looping)
    } else if ((current?.kind === 'pan' || current?.kind === 'loop') && !current.moved) {
      if (!markMode) tap(x)
      else if (current.kind === 'pan') markTap(x) // a loop's end is on a beat 1
    }
    drag = null
    selecting = null
    looping = null
  }

  function markTap(x: number) {
    const index = nearestBeat(times, timeAt(view, x), Infinity)
    // Too close to pick one: the first tap zooms in there.
    if (index >= 0 && beatPx(index) < BEAT_PX) return showBeat(index)
    if (index >= 0 && Math.abs(xAt(view, times[index]!) - x) <= HANDLE_PX) onmarkbeat(index)
    else tap(x)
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
      away = false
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
    if (event.ctrlKey || event.metaKey || event.altKey) return // the browser's
    if (event.key === '+' || event.key === '=') zoom(2)
    else if (event.key === '-') zoom(0.5)
    else if (event.key === 'Escape') {
      onselect(null)
      onselectbeat(null)
      away = false
    } else if (event.key === '1' && (markMode || (editable && selectedBeat !== null))) {
      if (!event.repeat) onmarkbeat(selectedBeat)
    } else if (markMode && event.key === 'ArrowLeft') onstep(-1)
    else if (markMode && event.key === 'ArrowRight') onstep(1)
    else if (editable && selectedBeat !== null && beats[selectedBeat]) {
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
    class:select={selectMode}
    class:mark={markMode}
    tabindex="0"
    aria-label="Waveform with beat markers. Drag to scroll, pinch or Ctrl and wheel to zoom, {markMode
      ? 'tap a beat to make it beat 1 or no longer; left and right arrow go to the next beat, 1 changes it'
      : editable
        ? 'drag a beat to move it, double-tap to add one'
        : selectMode
          ? 'drag to select a range'
          : 'tap to move the playhead'}. Drag the loop's ends to change it."
    onpointerdown={pointerdown}
    onpointermove={pointermove}
    onpointerup={pointerup}
    onpointercancel={pointerup}
    onkeydown={keydown}
  ></canvas>
</div>

<style>
  /* As tall as the place it is put in; the canvas must not be what gives that its height. */
  .waveform {
    position: relative;
    height: 100%;
  }

  canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    background: var(--well);
    touch-action: none;
    cursor: grab;
  }

  canvas.select {
    cursor: crosshair;
  }

  canvas.mark {
    cursor: pointer;
  }

  canvas:focus-visible {
    outline-offset: -2px;
  }
</style>
