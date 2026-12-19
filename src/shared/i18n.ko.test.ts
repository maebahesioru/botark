import { describe, expect, it } from 'vitest'
import { desktopNotices } from '../renderer/src/lib/desktopNotices'
import { ZH } from '../renderer/src/lib/i18n.zh'
import { JA } from './i18n.ja'
import { KO } from './i18n.ko'
import { isDisplayLocale, resolveDisplayLocale } from './displayLocale'

const HAN_RE = /[\u4e00-\u9fff]/
const KANA_RE = /[\u3040-\u30ff]/
const FORMAL_RE = /습니다|합니다|십시오|하시오/

const VERBATIM_BRANDS = [
  'BotArk',
  'Muse',
  'Grok Bot',
  'Grok',
  'Cue',
  'Dot',
  'Hark',
  'Hermes',
  'Antigravity',
  'Gemini',
  'Orca',
  'Electron',
  'Slack',
  'DS Bot',
  'ChatGPT',
  'MCP'
] as const

function placeholders(text: string): string[] {
  return (text.match(/\{\{[^{}]+\}\}|\{[^{}]+\}|%[sdif]/g) ?? []).sort()
}

describe('Korean dictionary (KO)', () => {
  it('keys entries by non-empty English source strings and returns non-empty Korean values', () => {
    const entries = Object.entries(KO)
    expect(entries.length).toBeGreaterThan(2000)
    for (const [key, value] of entries) {
      expect(key.trim().length, `key ${JSON.stringify(key)}`).toBeGreaterThan(0)
      expect(HAN_RE.test(key), `Chinese-keyed entry ${JSON.stringify(key)}`).toBe(false)
      expect(key.startsWith('i18n|'), `orphan prefixed key ${JSON.stringify(key)}`).toBe(false)
      expect(typeof value).toBe('string')
      expect(value.trim().length, `empty value for ${JSON.stringify(key)}`).toBeGreaterThan(0)
      expect(HAN_RE.test(value), `leftover CJK characters in ${JSON.stringify(value)}`).toBe(false)
      expect(KANA_RE.test(value), `leftover kana in ${JSON.stringify(value)}`).toBe(false)
      expect(FORMAL_RE.test(value), `합쇼체 in ${JSON.stringify(key)} -> ${JSON.stringify(value)}`).toBe(false)
    }
  })

  it('preserves placeholders exactly between each English key and its Korean translation', () => {
    for (const [key, value] of Object.entries(KO)) {
      expect(placeholders(value), `placeholder mismatch for ${JSON.stringify(key)}`).toEqual(placeholders(key))
    }
  })

  it('preserves product and brand names verbatim', () => {
    for (const [key, value] of Object.entries(KO)) {
      for (const brand of VERBATIM_BRANDS) {
        const pattern = new RegExp(`(?<![A-Za-z0-9_])${brand.replace(/\s+/g, '\\s+')}(?![A-Za-z0-9_])`)
        if (pattern.test(key)) {
          expect(value.includes(brand), `${brand} dropped in ${JSON.stringify(key)} -> ${JSON.stringify(value)}`).toBe(true)
        }
      }
    }
  })

  it('uses idiomatic Korean UI terminology', () => {
    expect(KO[' Key']).toBe(' 키')
    expect(KO[' calls']).toBe(' 회 호출')
    expect(KO['Close']).toBe('닫기')
    expect(KO['Save memory']).toBe('메모리 저장')
    expect(KO['No runs']).toBe('실행 기록 없음')
    expect(KO['Require Electron']).toContain('Electron')
    expect(KO['Language']).toBe('언어')
    expect(KO['Settings…']).toBe('설정…')
  })

  it('covers every English source key in the Japanese and Simplified Chinese dictionaries', () => {
    const missingJa = Object.keys(JA).filter((key) => !(key in KO))
    const missingZh = Object.keys(ZH).filter((key) => !HAN_RE.test(key) && !(key in KO))
    expect(missingJa).toEqual([])
    expect(missingZh).toEqual([])
  })

  it('covers every English notice template used by desktopNotice', () => {
    const missing = Object.values(desktopNotices).filter((en) => !(en in KO))
    expect(missing).toEqual([])
  })

  it('covers canvas badges, gallery filters, and turn progress labels', () => {
    for (const key of ['Code', 'Image', 'Docs', 'Images', 'Files', 'No reply', 'Room issue', 'Unread', 'Turn {0}/{1}']) {
      expect(KO[key], `missing ${key}`).toBeTruthy()
    }
  })

  it('resolves Korean system locales and accepts ko as a display locale', () => {
    expect(isDisplayLocale('ko')).toBe(true)
    expect(isDisplayLocale('ko-KR')).toBe(false)
    expect(resolveDisplayLocale(['ko-KR', 'en-US'])).toBe('ko')
    expect(resolveDisplayLocale(['ko', 'zh-CN'])).toBe('ko')
    expect(resolveDisplayLocale(['fr-FR', 'KO_kr'])).toBe('ko')
    expect(resolveDisplayLocale(['fr-FR', 'de-DE'])).toBe('en')
  })
})
