import { afterEach, describe, expect, it } from 'vitest'
import { usePrefsStore, type Locale } from '@/store/prefsStore'
import { localizeError } from './ErrorBoundary'

const originalLocale = usePrefsStore.getState().locale

afterEach(() => {
  usePrefsStore.setState({ locale: originalLocale })
})

describe('localizeError', () => {
  const cases: Array<{ locale: Locale; loop: string; generic: string }> = [
    {
      locale: 'zh',
      loop: '界面更新陷入循环（React #185）。点击“重试”即可恢复。',
      generic: '界面渲染出错（React #301）。点击“重试”即可恢复。'
    },
    {
      locale: 'en',
      loop: 'The view got stuck updating in a loop (React #185). Press Retry to recover.',
      generic: 'The view hit a rendering error (React #301). Press Retry to recover.'
    },
    {
      locale: 'ja',
      loop: '画面の更新がループして止まりました（React #185）。「再試行」で復旧できます。',
      generic: '画面の描画でエラーが起きました（React #301）。「再試行」で復旧できます。'
    },
    {
      locale: 'ko',
      loop: '화면 업데이트가 반복에 빠졌어요(React #185). 재시도를 누르면 복구돼요.',
      generic: '화면을 그리다 오류가 났어요(React #301). 재시도를 누르면 복구돼요.'
    }
  ]

  it.each(cases)('localizes React #185 and generic error codes in $locale', ({ locale, loop, generic }) => {
    usePrefsStore.setState({ locale })
    expect(localizeError('Minified React error #185; visit https://react.dev/errors/185')).toBe(loop)
    expect(localizeError('Minified React error #301; visit https://react.dev/errors/301')).toBe(generic)
  })

  it('preserves non-React messages and falls back when empty', () => {
    usePrefsStore.setState({ locale: 'en' })
    expect(localizeError('Network offline')).toBe('Network offline')
    expect(localizeError('')).toBe('Something went wrong. Try again or reload the window.')
  })
})
