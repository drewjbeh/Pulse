<script lang="ts">
  import { ENGINES, type EngineId } from './engines'
  import type { PrimingStats } from './protocol'
  import {
    environment,
    listen,
    playLive,
    renderOffline,
    type ListenSession,
    type LiveRun,
    type OfflineRun,
  } from './stretch'

  const speeds = [0.5, 0.75, 1]
  const env = environment()

  let busy = $state(false)
  let error = $state<string | null>(null)

  // Offline benchmark
  let offlineEngines = $state<EngineId[]>([...ENGINES])
  let offlineSpeeds = $state<number[]>([0.5, 0.75])
  let sampleRate = $state(48_000)
  let durationSec = $state(20)
  let offlineRuns = $state<OfflineRun[]>([])

  // Live speaker test
  let liveEngine = $state<EngineId>('signalsmith')
  let liveSpeed = $state(0.5)
  let liveSeconds = $state(20)
  let liveRate = $state<'device' | '44100'>('device')
  let liveStallMs = $state(0)
  let liveRuns = $state<LiveRun[]>([])

  // Listening
  let file = $state<File | null>(null)
  let listenEngine = $state<EngineId>('signalsmith')
  let listenSpeed = $state(0.75)
  let startSec = $state(0)
  let loopOn = $state(false)
  let loopStart = $state(0)
  let loopEnd = $state(8)
  let clickOn = $state(false)
  let session = $state<ListenSession | null>(null)

  async function task(work: () => Promise<void>) {
    busy = true
    error = null
    try {
      await work()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      busy = false
    }
  }

  // A song still playing would load the audio thread during a measurement.
  const runOffline = () =>
    task(async () => {
      await stopListening()
      for (const engine of offlineEngines) {
        for (const speed of offlineSpeeds) {
          const result = await renderOffline({ engine, speed, durationSec, sampleRate })
          offlineRuns = [result, ...offlineRuns]
        }
      }
    })

  const runLive = () =>
    task(async () => {
      await stopListening()
      const result = await playLive({
        engine: liveEngine,
        speed: liveSpeed,
        seconds: liveSeconds,
        ...(liveRate === '44100' && { contextRate: 44_100 }),
        stallMs: liveStallMs,
      })
      liveRuns = [result, ...liveRuns]
    })

  async function stopListening() {
    const current = session
    session = null
    await current?.stop()
  }

  const play = () =>
    task(async () => {
      if (!file) return
      await stopListening()
      session = await listen(file, {
        engine: listenEngine,
        speed: listenSpeed,
        startSec,
        click: clickOn,
        ...(loopOn && { loop: { startSec: loopStart, endSec: loopEnd } }),
      })
    })

  function toggle<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value]
  }

  const meterText = (m: OfflineRun['meter']) =>
    m ? `${m.maxMs} ms max, ${m.overBudget} over, ${m.ambiguous} near / ${m.quanta}` : '–'
  const primingText = (priming: PrimingStats | null) =>
    priming ? `${priming.workMs} ms, longest step ${priming.maxStepMs} ms` : '–'

  const copyJson = () =>
    navigator.clipboard.writeText(
      JSON.stringify({ environment: env, offlineRuns, liveRuns }, null, 2),
    )
</script>

<main>
  <h1>Time-stretch spike</h1>
  <p class="muted">
    Spike S2: Signalsmith Stretch vs Rubber Band in an AudioWorklet. {env.runtime}, cross-origin
    isolated: {env.crossOriginIsolated ? 'yes' : 'no'}.
  </p>

  <fieldset disabled={busy}>
    <legend>Offline render: CPU and click alignment (synthetic drums)</legend>
    <div class="choices">
      {#each ENGINES as engine (engine)}
        <label class="inline">
          <input
            type="checkbox"
            checked={offlineEngines.includes(engine)}
            onchange={() => (offlineEngines = toggle(offlineEngines, engine))}
          />
          {engine}
        </label>
      {/each}
    </div>
    <div class="choices">
      {#each speeds as speed (speed)}
        <label class="inline">
          <input
            type="checkbox"
            checked={offlineSpeeds.includes(speed)}
            onchange={() => (offlineSpeeds = toggle(offlineSpeeds, speed))}
          />
          {speed * 100}%
        </label>
      {/each}
    </div>
    <label>
      Sample rate
      <select bind:value={sampleRate}>
        <option value={48_000}>48 kHz</option>
        <option value={44_100}>44.1 kHz</option>
      </select>
    </label>
    <label>
      Source length (s) <input type="number" min="5" max="300" bind:value={durationSec} />
    </label>
    <button type="button" onclick={runOffline}>Render</button>
  </fieldset>

  <fieldset disabled={busy}>
    <legend>Live playback through the speaker: dropouts</legend>
    <label>
      Engine
      <select bind:value={liveEngine}>
        {#each ENGINES as engine (engine)}<option value={engine}>{engine}</option>{/each}
      </select>
    </label>
    <label>
      Speed
      <select bind:value={liveSpeed}>
        {#each speeds as speed (speed)}<option value={speed}>{speed * 100}%</option>{/each}
      </select>
    </label>
    <label>Seconds <input type="number" min="5" max="600" bind:value={liveSeconds} /></label>
    <label>
      Context rate
      <select bind:value={liveRate}>
        <option value="device">device default</option>
        <option value="44100">44.1 kHz</option>
      </select>
    </label>
    <label>
      Stall check
      <select bind:value={liveStallMs}>
        <option value={0}>off</option>
        <option value={30}>30 ms every second</option>
        <option value={100}>100 ms every second</option>
      </select>
    </label>
    <button type="button" onclick={runLive}>Play test</button>
  </fieldset>

  <fieldset disabled={busy}>
    <legend>Listen: your own song</legend>
    <input
      type="file"
      accept="audio/*"
      onchange={(event) => (file = event.currentTarget.files?.[0] ?? null)}
    />
    <label>
      Engine
      <select bind:value={listenEngine}>
        {#each ENGINES as engine (engine)}<option value={engine}>{engine}</option>{/each}
      </select>
    </label>
    <label>
      Speed
      <select bind:value={listenSpeed}>
        {#each speeds as speed (speed)}<option value={speed}>{speed * 100}%</option>{/each}
      </select>
    </label>
    <label>Start (s) <input type="number" min="0" bind:value={startSec} /></label>
    <label class="inline"><input type="checkbox" bind:checked={loopOn} /> Loop</label>
    {#if loopOn}
      <label>Loop from (s) <input type="number" min="0" bind:value={loopStart} /></label>
      <label>to (s) <input type="number" min="0" bind:value={loopEnd} /></label>
    {:else}
      <label class="inline">
        <input type="checkbox" bind:checked={clickOn} /> Click on detected beats
      </label>
    {/if}
    <button type="button" disabled={!file} onclick={play}>Play</button>
    <button type="button" disabled={!session} onclick={stopListening}>Stop</button>
  </fieldset>

  <p role="status">{busy ? 'Working…' : session ? `Playing: ${session.player.engine}` : ''}</p>
  {#if error}<p class="error">Error: {error}</p>{/if}

  {#if offlineRuns.length > 0 || liveRuns.length > 0}
    <button type="button" onclick={copyJson}>Copy results as JSON</button>
  {/if}

  {#if offlineRuns.length > 0}
    <h2>Offline renders</h2>
    <div class="table">
      <table>
        <thead>
          <tr>
            <th>Engine</th><th>Speed</th><th>Rate</th><th>× real time</th><th>CPU</th>
            <th>Start-up</th><th>Worklet meter</th><th>Align median</th><th>Kicks</th>
            <th>Snares</th><th>p95</th><th>Matched</th><th>Pre-roll</th><th>Errors</th>
          </tr>
        </thead>
        <tbody>
          {#each offlineRuns as r, i (i)}
            <tr>
              <td>{r.engine}</td>
              <td>{r.speed * 100}%</td>
              <td>{r.sampleRate / 1000} kHz</td>
              <td>{r.realtimeX}×</td>
              <td>{r.cpuLoadPercent}%</td>
              <td>{primingText(r.priming)}</td>
              <td>{meterText(r.meter)}</td>
              <td>{r.alignment.medianMs} ms</td>
              <td>{r.alignment.kickMedianMs} ms</td>
              <td>{r.alignment.snareMedianMs} ms</td>
              <td>{r.alignment.p95AbsMs} ms</td>
              <td>{r.alignment.matched}</td>
              <td>{r.preRollPeak}</td>
              <td>{r.errors.join(', ') || '–'}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if liveRuns.length > 0}
    <h2>Live runs</h2>
    <div class="table">
      <table>
        <thead>
          <tr>
            <th>Engine</th><th>Speed</th><th>Rate</th><th>Stall</th><th>Latency</th>
            <th>Dropouts</th><th>Clock lag</th><th>Start-up</th><th>Worklet meter</th>
            <th>Errors</th>
          </tr>
        </thead>
        <tbody>
          {#each liveRuns as r, i (i)}
            <tr>
              <td>{r.engine}</td>
              <td>{r.speed * 100}%</td>
              <td>{r.sampleRate / 1000} kHz</td>
              <td>{r.stallMs ? `${r.stallMs} ms` : '–'}</td>
              <td>{r.baseLatencyMs} / {r.outputLatencyMs} ms</td>
              <td>
                {r.dropouts ? `${r.dropouts.events} (${r.dropouts.durationMs} ms)` : 'n/a'}
              </td>
              <td>{r.clockLagMs.max} ms max</td>
              <td>{primingText(r.priming)}</td>
              <td>{meterText(r.meter)}</td>
              <td>{r.errors.join(', ') || '–'}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</main>

<style>
  main {
    max-width: 70rem;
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

  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    width: 100%;
  }

  label {
    display: grid;
    gap: 0.25rem;
    color: var(--text-muted);
  }

  label.inline {
    display: flex;
    align-items: center;
    gap: 0.4rem;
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
