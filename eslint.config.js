import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import prettier from 'eslint-config-prettier'
import svelte from 'eslint-plugin-svelte'
import globals from 'globals'
import ts from 'typescript-eslint'
import svelteConfig from './svelte.config.js'

const CORE_MESSAGE =
  'src/core must stay platform-neutral: it runs in Web Workers, in Node (bench) and in Vitest.'

export default defineConfig(
  globalIgnores([
    'dist/',
    'dev-dist/',
    'android/',
    'coverage/',
    'playwright-report/',
    'test-results/',
    'bench/datasets/data/',
    'bench/dist/',
    'bench/.venv*/',
    'bench/personal/',
    'bench/codecs/',
    'bench/results/',
  ]),
  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  prettier,
  svelte.configs.prettier,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
    languageOptions: {
      parserOptions: { parser: ts.parser, extraFileExtensions: ['.svelte'], svelteConfig },
    },
    // TypeScript (svelte-check) already reports undefined names; ESLint's no-undef doesn't know
    // TS lib types and would flag them.
    rules: { 'no-undef': 'off' },
  },
  {
    // Architecture rule (IMPLEMENTATION_PLAN §0.3): core logic has no DOM, UI or platform access.
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...[
          'window',
          'document',
          'navigator',
          'location',
          'localStorage',
          'sessionStorage',
          'indexedDB',
          'AudioContext',
          'OfflineAudioContext',
          'HTMLElement',
          // Worker-only globals: they type-check under the WebWorker lib but don't exist in Node.
          'self',
          'postMessage',
          'onmessage',
          'importScripts',
          'caches',
          'Worker',
          'requestAnimationFrame',
          'cancelAnimationFrame',
        ].map((name) => ({ name, message: CORE_MESSAGE })),
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/app/**',
                '**/platform/**',
                '**/storage/**',
                '**/playback/**',
                '**/workers/**',
                'svelte',
                'svelte/*',
                '@capacitor/*',
              ],
              message: CORE_MESSAGE,
            },
          ],
        },
      ],
    },
  },
)
