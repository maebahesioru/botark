import { usePrefsStore, type Locale } from '@/store/prefsStore'
import { desktopNotices } from './desktopNotices'
import { JA } from '@shared/i18n.ja'
import { ES } from '@shared/i18n.es'
import { KO } from '@shared/i18n.ko'

function fillSlots(text: string, values?: readonly unknown[]): string {
  return values ? text.replace(/\{(\d+)\}/g, (part, i: string) => (
    Object.hasOwn(values, i) ? String(values[Number(i)]) : part
  )) : text
}

function englishDictionary(locale: Locale, en: string): string | undefined {
  if (locale === 'ja') return JA[en]
  if (locale === 'es') return ES[en]
  if (locale === 'ko') return KO[en]
  return undefined
}

/** Localize legacy BotArk-owned text. Never translate user chat or provider pages. */
export function desktopCopy(zh: string, en: string, values?: readonly unknown[]): string {
  const locale = usePrefsStore.getState().locale
  const text = locale === 'zh' ? zh : (englishDictionary(locale, en) ?? en)
  return fillSlots(text, values)
}

/**
 * Pair of Chinese and English copy. Japanese, Spanish, and Korean use their
 * dictionaries when the English string is a known key and otherwise fall back
 * to English.
 */
export function desktopPair(zh: string, en: string, values?: readonly unknown[]): string {
  return desktopCopy(zh, en, values)
}


const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Subscribe copy-rendering components without remounting the chat or losing drafts. */
export function useDesktopLocale(): void {
  usePrefsStore((state) => state.locale)
}

const numericSlot = /\{(\d+)\}/g
const noticePatterns = Object.entries(desktopNotices).flatMap(([zh, en]) => {
  const slots = [...zh.matchAll(numericSlot)].map((match) => Number(match[1]))
  const parts = zh.split(/\{\d+\}/g)
  const literal = parts.join('')
  // Judge the whole diagnostic, not just its prefix: e.g. «已达 {0} 轮上限…».
  // Keep generic labels like «目录：{0}» out of free-form error matching.
  if (!slots.length || literal.trim().length < 5 || !/\p{Script=Han}/u.test(literal)) return []
  return [{ fixedLength: literal.length, regex: new RegExp('^'+parts.map(escapeRe).join('([\\s\\S]*?)')+'$'), slots, en }]
}).sort((a, b) => b.fixedLength - a.fixedLength)

/** At a diagnostic display boundary, localize only known app copy, never arbitrary text. */
export function desktopNotice(value: string): string
export function desktopNotice(value: string | undefined): string | undefined
export function desktopNotice(value: string | null | undefined): string | null | undefined
export function desktopNotice(value: string | null | undefined): string | null | undefined {
  const noticeLocale = usePrefsStore.getState().locale
  if (!value || noticeLocale === 'zh') return value
  const diagnostic = value.replace(/^Error invoking remote method ['"](?:botark|bothub):[^'"]+['"]:\s*(?:Error:\s*)?/, '')
  if (/\p{Script=Han}/u.test(value)) {
    const exact = Object.hasOwn(desktopNotices, diagnostic) ? desktopNotices[diagnostic] : undefined
    if (exact) return englishDictionary(noticeLocale, exact) ?? exact
    if (diagnostic.length > 1800) return value
    for (const { regex, slots, en } of noticePatterns) {
      const matched = regex.exec(diagnostic)
      if (!matched) continue
      const args: string[] = []
      slots.forEach((slot, i) => { args[slot] = matched[i + 1] ?? '' })
      const template = englishDictionary(noticeLocale, en) ?? en
      return template.replace(numericSlot, (part, i: string) => args[Number(i)] ?? part)
    }
    return value
  }
  // Provider-side diagnostics that have no CJK text.
  if (/remote agents are not available for this account yet/i.test(diagnostic)) {
    return englishDictionary(noticeLocale, 'Remote agents are not available for this account yet.') ?? diagnostic
  }
  if (/Grok Bot requires an Ultra subscription or a Premium (?:self-serve )?team seat/i.test(diagnostic)) {
    return englishDictionary(noticeLocale, 'Grok Bot requires an Ultra subscription or a Premium team seat.') ?? diagnostic
  }
  const geminiHttp = /^Gemini HTTP (\d{3})\b/i.exec(diagnostic.trim())
  if (geminiHttp) {
    const template = englishDictionary(noticeLocale, 'Gemini request failed (HTTP {0}). Wait a bit and try again.') ??
      'Gemini request failed (HTTP {0}). Wait a bit and try again.'
    return template.replace('{0}', geminiHttp[1])
  }
  // Electron net/fetch failures surface as "ERR_FAILED (-2) loading 'https://…'" strings
  // (usually wrapped in "Error invoking remote method …"), even when they have no CJK text.
  const loadFailure = /^ERR_[A-Z_]+(?:\s*\(-?\d+\))?\s+loading ['"]([^'"]+)['"]/i.exec(diagnostic.trim())
  if (loadFailure) {
    let target = loadFailure[1]
    try { target = new URL(target).host || target } catch { /* keep the raw target */ }
    const template =
      englishDictionary(noticeLocale, 'Couldn’t load {0}. Check your network or proxy, then try again.') ??
      'Couldn’t load {0}. Check your network or proxy, then try again.'
    return template.replace('{0}', target)
  }
  return value
}
