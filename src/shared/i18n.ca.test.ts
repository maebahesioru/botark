import { describe, expect, it } from 'vitest'
import { desktopNotices } from '../renderer/src/lib/desktopNotices'
import { ZH } from '../renderer/src/lib/i18n.zh'
import { CA } from './i18n.ca'

const HAN = /\p{Script=Han}/u
const slots = (text: string): string[] => (text.match(/\{\{[^{}]+\}\}|\{[^{}]+\}|%[sdif]/g) ?? []).sort()

const brands = [
  'BotArk', 'Muse', 'Grok Bot', 'Grok', 'Cue', 'Dot', 'Hark', 'Hermes',
  'Antigravity', 'Gemini', 'Orca', 'Electron', 'Slack', 'DS Bot'
]

describe('Catalan dictionary (CA)', () => {
  it('covers the English keys in the main UI and desktop notices', () => {
    const keys = [...Object.keys(ZH).filter((key) => !HAN.test(key)), ...Object.values(desktopNotices)]
    expect(keys.filter((key) => !Object.hasOwn(CA, key))).toEqual([])
  })

  it('preserves interpolation slots and product names', () => {
    for (const [key, value] of Object.entries(CA)) {
      expect(value.trim(), key).not.toBe('')
      expect(value, key).not.toMatch(HAN)
      expect(slots(value), key).toEqual(slots(key))
      for (const brand of brands) {
        if (new RegExp(`(?<![A-Za-z0-9_])${brand}(?![A-Za-z0-9_])`).test(key)) {
          expect(value, key).toContain(brand)
        }
      }
    }
  })
})
