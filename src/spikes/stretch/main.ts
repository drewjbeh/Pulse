import { mount } from 'svelte'
import '../../app/app.css'
import Stretch from './Stretch.svelte'
import { stretchApi } from './stretch'

const target = document.getElementById('app')
if (!target) throw new Error('Missing #app root element')

window.__pulseStretch = stretchApi
export default mount(Stretch, { target })
