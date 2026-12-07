<script lang="ts">
  import type { EssentiaMethod } from '../core/analysis/essentia-engine'
  import { environment, runFile, runSynthetic, type BenchRun } from './bench'

  const durations = [1, 4, 8, 15]
  let durationMin = $state(4)
  let bpm = $state(120)
  let method = $state<EssentiaMethod>('multifeature')
  let busy = $state(false)
  let error = $state<string | null>(null)
  let runs = $state<BenchRun[]>([])
  const env = environment()

  async function run(task: () => Promise<BenchRun>) {
    busy = true
    error = null
    try {
      runs = [await task(), ...runs]
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      busy = false
    }
  }

  function onFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0]
    if (file) void run(() => runFile(file, method))
  }

  const copyJson = () =>
    navigator.clipboard.writeText(JSON.stringify({ environment: env, runs }, null, 2))
</script>

<main>
  <h1>Pulse benchmark</h1>
  <p class="muted">
    Spike S1 / M2 gate. {env.runtime}, {env.cpuThreads} threads. Each run uses a fresh worker.
  </p>

  <fieldset disabled={busy}>
    <legend>Synthetic drum track</legend>
    <label>
      Length
      <select bind:value={durationMin}>
        {#each durations as minutes (minutes)}
          <option value={minutes}>{minutes} min</option>
        {/each}
      </select>
    </label>
    <label>BPM <input type="number" min="40" max="300" bind:value={bpm} /></label>
    <label>
      Method
      <select bind:value={method}>
        <option value="multifeature">multifeature</option>
        <option value="degara">degara</option>
      </select>
    </label>
    <button
      type="button"
      onclick={() => run(() => runSynthetic({ durationSec: durationMin * 60, bpm, method }))}
    >
      Run
    </button>
  </fieldset>

  <fieldset disabled={busy}>
    <legend>Audio file (uses the method above)</legend>
    <input type="file" accept="audio/*" onchange={onFile} />
  </fieldset>

  <p role="status">{busy ? 'Running…' : ''}</p>
  {#if error}<p class="error">Error: {error}</p>{/if}

  {#if runs.length > 0}
    <button type="button" onclick={copyJson}>Copy results as JSON</button>
    <div class="table">
      <table>
        <thead>
          <tr>
            <th>Input</th><th>Length</th><th>Method</th><th>BPM</th><th>Beat F</th><th>Conf.</th>
            <th>Analyze</th><th>× real time</th><th>Load</th><th>Prepare</th><th>Heap</th>
          </tr>
        </thead>
        <tbody>
          {#each runs as r, i (i)}
            <tr>
              <td>{r.label}</td>
              <td>{Math.round(r.durationSec / 6) / 10} min</td>
              <td>{r.method}</td>
              <td>{r.bpm}{r.referenceBpm ? ` (${r.acc1 ? '✓' : r.acc2 ? '½/2×' : '✗'})` : ''}</td>
              <td>{r.beatF ?? '–'}</td>
              <td>{r.confidence ?? '–'}</td>
              <td>{(r.analyzeMs / 1000).toFixed(1)} s</td>
              <td>{r.realtimeFactor}×</td>
              <td>{r.loadMs} ms</td>
              <td>{r.prepareMs} ms</td>
              <td>{r.wasmHeapMB} MB</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</main>

<style>
  main {
    max-width: 60rem;
    margin: 0 auto;
    padding: 1.5rem 1rem 3rem;
  }

  .muted {
    color: var(--text-muted);
  }

  fieldset {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1.25rem;
    align-items: end;
    margin: 1rem 0;
    border: 1px solid var(--surface);
    border-radius: 0.5rem;
  }

  label {
    display: grid;
    gap: 0.25rem;
    color: var(--text-muted);
  }

  input,
  select {
    font: inherit;
    padding: 0.35rem 0.5rem;
  }

  .error {
    color: var(--warn);
  }

  .table {
    overflow-x: auto;
    margin-top: 1rem;
  }

  table {
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }

  th,
  td {
    padding: 0.35rem 0.6rem;
    text-align: right;
    white-space: nowrap;
    border-bottom: 1px solid var(--surface);
  }

  th:first-child,
  td:first-child {
    text-align: left;
  }
</style>
