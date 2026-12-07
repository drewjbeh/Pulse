import { mount } from 'svelte'
import '../app/app.css'
import Bench from './Bench.svelte'
import { benchApi } from './bench'

const target = document.getElementById('app')
if (!target) throw new Error('Missing #app root element')

window.__pulseBench = benchApi
export default mount(Bench, { target })
