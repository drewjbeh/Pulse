import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

// Icons are generated from one SVG at build time (vite-plugin-pwa `pwaAssets`).
// Maskable and Apple icons get the app background instead of the preset's white.
const darkBackground = { fit: 'contain', background: '#0b0d12' } as const

export default defineConfig({
  headLinkOptions: { preset: '2023' },
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, resizeOptions: darkBackground },
    apple: { ...minimal2023Preset.apple, resizeOptions: darkBackground },
  },
  images: ['public/pulse.svg'],
})
