<script lang="ts" module>
  /** Stroke icons on a 24 × 24 grid; `play` and `stop` are filled. */
  const PATHS = {
    back: 'M15 5l-7 7 7 7',
    check: 'M5 12.5l4.5 4.5L19 7.5',
    earlier: 'M14 6l-6 6 6 6',
    edit: 'M4 20l1-4L16 5l3 3L8 19z',
    export: 'M12 15V4M8 8l4-4 4 4M5 14v5h14v-5',
    info: 'M12 11v6M12 7.5v.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
    later: 'M10 6l6 6-6 6',
    minus: 'M5 12h14',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    play: 'M7 4.5v15l12.5-7.5z',
    plus: 'M12 5v14M5 12h14',
    practice: 'M4 12h3l3-7 4 14 3-7h3',
    redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3',
    sound: 'M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6',
    stage: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    stop: 'M7 5.5h10A1.5 1.5 0 0 1 18.5 7v10a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 17V7A1.5 1.5 0 0 1 7 5.5z',
    undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
    whole: 'M4 6v12M20 6v12M7 12h10M10 9l-3 3 3 3M14 9l3 3-3 3',
  }
  export type IconName = keyof typeof PATHS
</script>

<script lang="ts">
  /** Decoration only: the button around it carries the name. */
  const { name, size = 24 }: { name: IconName; size?: number } = $props()
  const filled = $derived(name === 'play' || name === 'stop')
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill={filled ? 'currentColor' : 'none'}
  stroke={filled ? 'none' : 'currentColor'}
  stroke-width={name === 'more' ? 3 : 2}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d={PATHS[name]}></path>
</svg>

<style>
  svg {
    display: block;
    flex: none;
  }
</style>
