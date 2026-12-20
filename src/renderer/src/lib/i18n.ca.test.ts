import { describe, expect, it } from 'vitest'
import { CA } from '@shared/i18n.ca'
import { SCOPED_EN, translate } from './i18n'

describe('Catalan renderer copy', () => {
  it('localizes all scoped messages, and still substitutes placeholders', () => {
    const missing = Object.keys(SCOPED_EN).filter((key) => !Object.hasOwn(CA, key) && !Object.hasOwn(CA, SCOPED_EN[key]!))
    expect(missing).toEqual([])
    expect(translate('ca', 'Language')).toBe('Llengua')
    expect(translate('ca', 'Settings…')).toBe('Configuració…')
    expect(translate('ca', 'liveRuns.stopRun', { name: 'Tester' })).toBe('Atura Tester')
  })
})
