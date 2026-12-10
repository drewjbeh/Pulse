<script lang="ts">
  import { roundTrip, type RoundTrip } from './mp3'
  import type { Mp3Engine } from './protocol'

  let engine = $state<Mp3Engine>('wme')
  let durationSec = $state(10)
  let results = $state<RoundTrip[]>([])
  let busy = $state(false)
  let error = $state<string | null>(null)

  async function run() {
    busy = true
    error = null
    try {
      const result = await roundTrip({
        engine,
        channels: 2,
        sampleRate: 44_100,
        durationSec,
        bitrate: 320,
        content: 'noise',
      })
      results = [result, ...results]
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      busy = false
    }
  }
</script>

<main>
  <h1>MP3 encoder check (spike S5)</h1>
  <p>
    Encodes a marker track in a worker, adds Pulse's gapless tag, and decodes both versions back.
    The full runs go through <code>window.__pulseMp3</code>.
  </p>
  <label>
    Engine
    <select bind:value={engine} disabled={busy}>
      <option value="wme">wasm-media-encoders</option>
      <option value="lamejs">lamejs</option>
      <option value="mediabunny">Mediabunny</option>
    </select>
  </label>
  <label>
    Seconds <input type="number" min="4" max="1800" bind:value={durationSec} disabled={busy} />
  </label>
  <button onclick={run} disabled={busy}>{busy ? 'Encoding…' : 'Encode 320k stereo'}</button>
  {#if error}<p class="error">{error}</p>{/if}

  {#each results as result, i (i)}
    <section>
      <h2>
        {result.options.engine}, {result.options.durationSec} s: {result.realtime}× real time
      </h2>
      <table>
        <thead>
          <tr><th>Variant</th><th>Tag</th><th>Length error</th><th>Marker offsets (ms)</th></tr>
        </thead>
        <tbody>
          {#each result.variants as variant (variant.name)}
            <tr>
              <td>{variant.name}</td>
              <td>
                {variant.tag
                  ? `${variant.tag.kind} ${variant.tag.delay}/${variant.tag.padding}`
                  : 'none'}
              </td>
              <td>{variant.decoded ? `${variant.lengthErrorMs} ms` : variant.error}</td>
              <td>{variant.offsetsMs.map((o) => o ?? '–').join(', ')}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/each}
</main>

<style>
  main {
    padding: 1rem;
    max-width: 60rem;
  }
  label {
    margin-right: 1rem;
  }
  table {
    border-collapse: collapse;
    margin-top: 0.5rem;
  }
  th,
  td {
    padding: 0.2rem 0.6rem;
    text-align: left;
    border-bottom: 1px solid var(--border, #444);
  }
  .error {
    color: #e66;
  }
</style>
