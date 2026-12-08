import { mount } from 'svelte'
import '../../app/app.css'
import Codecs from './Codecs.svelte'
import { codecsApi } from './codecs'

const target = document.getElementById('app')
if (!target) throw new Error('Missing #app root element')

window.__pulseCodecs = codecsApi
export default mount(Codecs, { target })
