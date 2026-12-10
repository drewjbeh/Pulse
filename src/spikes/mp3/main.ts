import { mount } from 'svelte'
import '../../app/app.css'
import Mp3 from './Mp3.svelte'
import { mp3Api } from './mp3'

const target = document.getElementById('app')
if (!target) throw new Error('Missing #app root element')

window.__pulseMp3 = mp3Api
export default mount(Mp3, { target })
