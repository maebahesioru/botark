import { beforeEach, describe, expect, it, vi } from 'vitest'

const getLocale = vi.hoisted(() => vi.fn<() => string>())
vi.mock('electron', () => ({ app: { getLocale } }))

let display: typeof import('./nativeDisplayCopy')
beforeEach(async () => {
  getLocale.mockReset()
  vi.resetModules()
  display = await import('./nativeDisplayCopy')
})

describe('native display copy', () => {
  it('selects English for an English system locale', () => {
    getLocale.mockReturnValue('en-US')
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe('Cancel')
  })

  it('retains Simplified Chinese when the native locale is Chinese', () => {
    getLocale.mockReturnValue('zh-CN')
    expect(display.nativeDisplayCopy('允许一次', 'Allow once')).toBe('允许一次')
  })

  it('preserves dynamic values when the native locale is not ready', () => {
    getLocale.mockImplementation(() => { throw new Error('app not ready') })
    expect(display.nativeDisplayCopy('目录：{0}', 'Folder: {0}', ['/tmp/test & notes'])).toBe('Folder: /tmp/test & notes')
  })
  it.each([
    ['zh-CN', 'en', 'Cancel'],
    ['en-US', 'zh', '取消'],
    ['en-US', 'ja', 'キャンセル'],
    ['ja-JP', 'en', 'Cancel'],
    ['en-US', 'es', 'Cancelar'],
    ['es-ES', 'en', 'Cancel'],
    ['en-US', 'ko', '취소'],
    ['ko-KR', 'en', 'Cancel'],
    ['en-US', 'ca', 'Cancel·la'],
    ['ca-ES', 'en', 'Cancel']
  ])('uses the app preference (%s system, %s app)', (system, locale, expected) => {
    getLocale.mockReturnValue(system)
    expect(display.setNativeDisplayLocale(locale)).toBe(true)
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe(expected)
    expect(display.setNativeDisplayLocale(locale)).toBe(false)
    expect(display.setNativeDisplayLocale({ locale })).toBe(false)
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe(expected)
  })

  it('localizes native copy into Japanese when the system locale is Japanese', () => {
    getLocale.mockReturnValue('ja-JP')
    expect(display.getNativeDisplayLocale()).toBe('ja')
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe('キャンセル')
    expect(display.nativeDisplayCopy('目录：{0}', 'Directory: {0}', ['/tmp/work'])).toBe('ディレクトリ: /tmp/work')
  })

  it('localizes native copy into Spanish when the system locale is Spanish', () => {
    getLocale.mockReturnValue('es-ES')
    expect(display.getNativeDisplayLocale()).toBe('es')
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe('Cancelar')
    expect(display.nativeDisplayCopy('目录：{0}', 'Directory: {0}', ['/tmp/work'])).toBe('Directorio: /tmp/work')
  })

  it('localizes native copy into Catalan when the system locale is Catalan', () => {
    getLocale.mockReturnValue('ca-ES')
    expect(display.getNativeDisplayLocale()).toBe('ca')
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe('Cancel·la')
    expect(display.nativeDisplayCopy('目录：{0}', 'Directory: {0}', ['/tmp/work'])).toBe('Directori: /tmp/work')
  })

  it('localizes native copy into Korean when the system locale is Korean', () => {
    getLocale.mockReturnValue('ko-KR')
    expect(display.getNativeDisplayLocale()).toBe('ko')
    expect(display.nativeDisplayCopy('取消', 'Cancel')).toBe('취소')
    expect(display.nativeDisplayCopy('目录：{0}', 'Directory: {0}', ['/tmp/work'])).toBe('디렉터리: /tmp/work')
  })
})
