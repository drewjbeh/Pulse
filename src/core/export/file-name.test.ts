import { expect, it } from 'vitest'
import { safeFileName } from './file-name'

it('keeps a title readable and out of other folders', () => {
  expect(safeFileName('AC/DC – Thunderstruck? – beats.json')).toBe(
    'AC_DC – Thunderstruck_ – beats.json',
  )
  expect(safeFileName('Déjà vu (320 kbps) [live].wav')).toBe('Déjà vu (320 kbps) [live].wav')
})
