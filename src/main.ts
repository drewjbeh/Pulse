import { mount } from 'svelte'
import App from './app/App.svelte'
import './app/app.css'
import { registerServiceWorker } from './platform/service-worker'

const target = document.getElementById('app')
if (!target) throw new Error('Missing #app root element')

const app = mount(App, { target })
void registerServiceWorker()

export default app
