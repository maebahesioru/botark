import { useCallback } from 'react'
import { usePrefsStore, type Locale } from '@/store/prefsStore'
import { ZH } from './i18n.zh'
import { JA } from '@shared/i18n.ja'
import { ES } from '@shared/i18n.es'
import { KO } from '@shared/i18n.ko'
import { CA } from '@shared/i18n.ca'

/** English fallbacks for namespaced Mission Control keys (`liveRuns.*`, `quotaOverview.*`). */
export const SCOPED_EN: Record<string, string> = {
  'liveRuns.title': 'Live runs',
  'liveRuns.empty': 'Nothing is running right now.',
  'liveRuns.emptyHint': 'Active bot turns and room discussions will appear here.',
  'liveRuns.waiting.approval': 'Approval',
  'liveRuns.waiting.quota': 'Quota',
  'liveRuns.waiting.failed': 'Failed',
  'liveRuns.waiting.stalled': 'Stalled',
  'liveRuns.waiting.retrying': 'Network retry',
  'liveRuns.waiting.running': 'Running',
  'liveRuns.stop': 'Stop',
  'liveRuns.stopRun': 'Stop {name}',
  'liveRuns.retry': 'Retry',
  'liveRuns.retryRun': 'Retry {name}',
  'liveRuns.jump': 'Jump',
  'liveRuns.jumpTo': 'Jump to {name}',
  'liveRuns.turnProgress': 'Turn {turn}/{limit}',
  'liveRuns.elapsedUnknown': 'elapsed n/a',
  'liveRuns.approximateTime': 'Approximate start time',
  'liveRuns.toolRunning': 'Running {name}',
  'liveRuns.toolCompleted': '{name} completed',
  'liveRuns.toolErrored': '{name} errored',
  'liveRuns.speaking': '@{name}',
  'quotaOverview.title': 'Quota',
  'quotaOverview.subtitle': 'Muse · Antigravity · Dot',
  'quotaOverview.empty': 'No Muse, Antigravity, or Dot accounts yet.',
  'quotaOverview.refresh': 'Refresh quota',
  'quotaOverview.remaining': '{pct}% left',
  'quotaOverview.remainingFor': 'Quota remaining for {name}',
  'quotaOverview.unlimited': 'Unlimited',
  'quotaOverview.exhausted': 'Exhausted',
  'quotaOverview.rateLimited': 'Rate limited',
  'quotaOverview.unknown': 'Unknown',
  'quotaOverview.recommended': 'Recommended: {name} ({quota})',
  'quotaOverview.switch': 'Switch',
  'quotaOverview.switchTo': 'Switch to {name}',
  'quotaOverview.current': 'Current',
  'quotaOverview.stale': 'Last known',
  'quotaOverview.resetsAt': 'Resets {time}',
  'quotaOverview.noAlternative': 'No other account with known quota',
  'quotaOverview.showAll': 'Show all ({count})',
  'quotaOverview.showLess': 'Show less'
}

/** Lightweight i18n: English source strings are keys; zh-CN/ja/es/ko/ca dictionaries override. `{name}` placeholders. */
export function translate(locale: Locale, text: string, vars?: Record<string, string | number>): string {
  const source = Object.hasOwn(SCOPED_EN, text) ? SCOPED_EN[text]! : text
  const out =
    locale === 'zh'
      ? (ZH[text] ?? ZH[source] ?? source)
      : locale === 'ja'
        ? (JA[text] ?? JA[source] ?? source)
        : locale === 'es'
          ? (ES[text] ?? ES[source] ?? source)
          : locale === 'ko'
            ? (KO[text] ?? KO[source] ?? source)
            : locale === 'ca'
              ? (CA[text] ?? CA[source] ?? source)
              : source
  return vars
    ? out.replace(/\{([^{}]+)\}/g, (placeholder, key: string) =>
        Object.hasOwn(vars, key) ? String(vars[key]) : placeholder
      )
    : out
}

export type TFn = (text: string, vars?: Record<string, string | number>) => string

export function plural(t: TFn, n: number, singular: string, plural: string): string {
  return t(n === 1 ? singular : plural, { n })
}

export function useLocale(): Locale {
  return usePrefsStore((s) => s.locale)
}

export function useT(): TFn {
  const locale = usePrefsStore((s) => s.locale)
  return useCallback<TFn>((text, vars) => translate(locale, text, vars), [locale])
}

/** Non-hook access (stores, helpers). */
export const t: TFn = (text, vars) => translate(usePrefsStore.getState().locale, text, vars)
