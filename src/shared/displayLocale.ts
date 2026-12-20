/** Only the primary renderer may send this display preference to the main process. */
export const DISPLAY_LOCALE_CHANNEL = 'display-locale:changed'

export type DisplayLocale = 'en' | 'zh' | 'ja' | 'es' | 'ko' | 'ca'

export function isDisplayLocale(value: unknown): value is DisplayLocale {
  return value === 'en' || value === 'zh' || value === 'ja' || value === 'es' || value === 'ko' || value === 'ca'
}

/** Map a BCP 47 tag such as `ko-KR` or `KO_kr` to a supported display locale. */
export function displayLocaleFromTag(tag: string): DisplayLocale | undefined {
  const language = tag.split(/[-_]/)[0]?.toLowerCase()
  return isDisplayLocale(language) ? language : undefined
}

/** First supported language in preference order, otherwise English. */
export function resolveDisplayLocale(preferredLanguages: readonly string[]): DisplayLocale {
  for (const tag of preferredLanguages) {
    const locale = displayLocaleFromTag(tag)
    if (locale) return locale
  }
  return 'en'
}
