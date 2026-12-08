<script lang="ts">
  import { environment, probe, type CodecEnvironment, type ProbeResult } from './codecs'

  let env = $state<CodecEnvironment | null>(null)
  let results = $state<{ name: string; result: ProbeResult }[]>([])
  let busy = $state(false)
  let error = $state<string | null>(null)

  environment().then(
    (value) => (env = value),
    (e: unknown) => (error = String(e)),
  )

  async function probeFiles(event: Event) {
    const files = (event.currentTarget as HTMLInputElement).files
    if (!files) return
    busy = true
    error = null
    try {
      for (const file of files)
        results = [{ name: file.name, result: await probe(file) }, ...results]
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      busy = false
    }
  }
</script>

<main>
  <h1>Codec check (spike S4)</h1>
  <p>
    Decodes files the way Pulse's analysis does (<code>decodeAudioData</code> at 44.1 kHz). The full
    matrix runs from <code>scripts/codec-fixtures.mjs</code> fixtures through
    <code>window.__pulseCodecs</code>.
  </p>

  <label>
    Files to check
    <input
      type="file"
      multiple
      accept="audio/*,.aif,.aiff,.aifc,.flac,.opus,.ogg,.m4a"
      onchange={probeFiles}
      disabled={busy}
    />
  </label>
  {#if error}<p class="error">{error}</p>{/if}

  {#if results.length > 0}
    <table>
      <thead>
        <tr>
          <th>File</th><th>Decoded</th><th>Decode</th><th>Length</th><th>Channels</th><th>
            &lt;audio&gt; length
          </th>
        </tr>
      </thead>
      <tbody>
        {#each results as { name, result }, i (i)}
          <tr>
            <td>{name}</td>
            <td>{result.decoded ? 'yes' : `no: ${result.error?.name} ${result.error?.message}`}</td>
            <td>{result.decodeMs} ms</td>
            <td>{result.durationSec} s</td>
            <td>{result.channels}</td>
            <td>{result.element?.durationSec ?? result.element?.error ?? '–'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}

  {#if env}
    <h2>Platform</h2>
    <pre>{JSON.stringify(env, null, 2)}</pre>
  {/if}
</main>

<style>
  main {
    padding: 1rem;
    max-width: 60rem;
  }
  table {
    border-collapse: collapse;
    font-size: 0.85rem;
  }
  td,
  th {
    padding: 0.2rem 0.5rem;
    border-bottom: 1px solid #333;
    text-align: left;
  }
  .error {
    color: #f66;
  }
  pre {
    font-size: 0.75rem;
    white-space: pre-wrap;
  }
</style>
