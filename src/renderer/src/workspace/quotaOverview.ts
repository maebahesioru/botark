import type { PlatformId } from '@adapters/types'
import type { DisplayLocale } from '@shared/displayLocale'
import type { MuseQuotaSnapshot } from '@shared/ipc'
import {
  LOW_QUOTA_REMAINING_RATIO,
  normalizeResetEpochMs,
  summarizeMuseQuotaSnapshot
} from '@/components/muse/quotaDisplay'
import type { TFn } from '@/lib/i18n'
import { isOnlineAccountStatus } from '@/lib/sidebarCompat'
import type { BotAccount } from '@/types'

export type QuotaStatus = 'ok' | 'low' | 'exhausted' | 'unknown'

export interface AccountQuotaSummary {
  accountId: string
  platformId: PlatformId
  label: string
  /** Remaining fraction in `[0, 1]` when the platform reports a numeric quota. */
  remainingRatio?: number
  /** Human-readable fallback when numeric ratio is unavailable (e.g. Unlimited, Rate limited). */
  remainingText?: string
  /** Epoch milliseconds when the active quota window resets. */
  resetAt?: number
  status: QuotaStatus
  /** Model name (Antigravity), tier name (Muse), or window label (Dot). */
  detail?: string
  /** True when derived from a stale snapshot, non-selected model fallback, or error text. */
  approximate?: boolean
}

export interface AntigravityModelQuota {
  modelEnum: number
  modelId?: string
  displayName: string
  isDefault?: boolean
  remainingFraction?: number
  resetTimeMs?: number
}

export interface AntigravityQuotaData {
  models: readonly AntigravityModelQuota[]
  selectedModelEnum?: number
}

export interface DotRateLimitsData {
  planType?: string
  primaryUsedPct?: number
  primaryResetsAt?: number
  secondaryUsedPct?: number
  secondaryResetsAt?: number
}

export interface QuotaSourceData {
  muse?: Readonly<Record<string, MuseQuotaSnapshot | null | undefined>>
  antigravity?: Readonly<Record<string, AntigravityQuotaData | null | undefined>>
  dot?: Readonly<Record<string, DotRateLimitsData | null | undefined>>
}

export const QUOTA_SUPPORTED_PLATFORMS: ReadonlySet<PlatformId> = new Set(['meta-muse', 'antigravity', 'dot'])

const QUOTA_ERROR_RE =
  /\b(?:429|rate[\s_-]?limit(?:ed)?|too many requests|quota(?:\s+(?:exceeded|exhausted|reached|limit))?|insufficient[\s_-]?(?:quota|credits|balance)|usage[\s_-]?limit(?:\s+reached)?|resource_exhausted|credit(?:s)?\s+(?:exhausted|depleted))\b/i

/** Detect provider rate-limit / quota-exhaustion diagnostics without matching unrelated errors. */
export function isQuotaExhaustedError(message: string | null | undefined): boolean {
  if (!message) return false
  return QUOTA_ERROR_RE.test(message)
}

export function quotaStatusFromRemaining(remainingRatio: number, exhausted = false): QuotaStatus {
  if (exhausted || remainingRatio <= 0) return 'exhausted'
  return remainingRatio <= LOW_QUOTA_REMAINING_RATIO ? 'low' : 'ok'
}

function clampRatio(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000
}

function accountLabel(account: BotAccount): string {
  return account.label?.trim() || account.displayName?.trim() || account.handle?.trim() || account.id
}

function percentText(ratio: number): string {
  return `${Math.round(clampRatio(ratio) * 100)}%`
}

function isRateLimitedAccount(account: BotAccount): boolean {
  return account.status === 'error' && isQuotaExhaustedError(account.statusDetail)
}

export function summarizeMuseAccountQuota(
  account: BotAccount,
  snapshot: MuseQuotaSnapshot | null | undefined
): AccountQuotaSummary {
  const base = { accountId: account.id, platformId: account.platformId, label: accountLabel(account) }
  const summary = summarizeMuseQuotaSnapshot(snapshot)
  if (summary.level === 'unknown' && isRateLimitedAccount(account)) {
    return {
      ...base,
      remainingText: 'Rate limited',
      status: 'exhausted',
      approximate: true
    }
  }
  if (summary.level === 'unknown') {
    return {
      ...base,
      status: 'unknown',
      ...(summary.tierName ? { detail: summary.tierName } : {})
    }
  }
  return {
    ...base,
    ...(summary.unlimited
      ? { remainingText: 'Unlimited' }
      : summary.remainingRatio !== undefined
        ? { remainingRatio: summary.remainingRatio, remainingText: percentText(summary.remainingRatio) }
        : { remainingText: summary.rateLimited ? 'Rate limited' : 'Exhausted' }),
    ...(summary.resetAt !== undefined ? { resetAt: summary.resetAt } : {}),
    status: summary.level,
    ...(summary.tierName ? { detail: summary.tierName } : {}),
    ...(summary.stale ? { approximate: true } : {})
  }
}

/**
 * Antigravity reports quota per model rather than per account. Prefer the
 * account's selected model (or default model); if that model exists but omits
 * `remainingFraction`, report `'unknown'` rather than guessing from another model.
 * Only when no selected/default model exists do we fall back to the highest
 * remaining model and flag the summary approximate.
 */
export function summarizeAntigravityAccountQuota(
  account: BotAccount,
  data: AntigravityQuotaData | null | undefined
): AccountQuotaSummary {
  const base = { accountId: account.id, platformId: account.platformId, label: accountLabel(account) }
  const models = data?.models ?? []
  const selected =
    (data?.selectedModelEnum !== undefined
      ? models.find((model) => model.modelEnum === data.selectedModelEnum)
      : undefined) ??
    models.find((model) => model.isDefault)

  const fromModel = (model: AntigravityModelQuota, approximate: boolean): AccountQuotaSummary => {
    const ratio = clampRatio(model.remainingFraction!)
    const resetAt = normalizeResetEpochMs(model.resetTimeMs)
    return {
      ...base,
      remainingRatio: ratio,
      remainingText: percentText(ratio),
      ...(resetAt !== undefined ? { resetAt } : {}),
      status: quotaStatusFromRemaining(ratio),
      detail: model.displayName,
      ...(approximate ? { approximate: true } : {})
    }
  }

  if (selected) {
    if (typeof selected.remainingFraction === 'number' && Number.isFinite(selected.remainingFraction)) {
      return fromModel(selected, false)
    }
    return {
      ...base,
      status: isRateLimitedAccount(account) ? 'exhausted' : 'unknown',
      ...(isRateLimitedAccount(account) ? { remainingText: 'Rate limited', approximate: true } : {}),
      detail: selected.displayName
    }
  }

  let best: AntigravityModelQuota | undefined
  for (const model of models) {
    if (typeof model.remainingFraction !== 'number' || !Number.isFinite(model.remainingFraction)) continue
    if (!best || model.remainingFraction > best.remainingFraction!) best = model
  }
  if (best) return fromModel(best, true)
  if (isRateLimitedAccount(account)) {
    return { ...base, remainingText: 'Rate limited', status: 'exhausted', approximate: true }
  }
  return { ...base, status: 'unknown' }
}

function parseDotRateLimits(raw: unknown): DotRateLimitsData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const root = raw as Record<string, unknown>
  const rl =
    root['rateLimits'] && typeof root['rateLimits'] === 'object' && !Array.isArray(root['rateLimits'])
      ? (root['rateLimits'] as Record<string, unknown>)
      : root
  const primary =
    rl['primary'] && typeof rl['primary'] === 'object' && !Array.isArray(rl['primary'])
      ? (rl['primary'] as Record<string, unknown>)
      : undefined
  const secondary =
    rl['secondary'] && typeof rl['secondary'] === 'object' && !Array.isArray(rl['secondary'])
      ? (rl['secondary'] as Record<string, unknown>)
      : undefined
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const primaryUsed = num(primary?.['usedPercent']) ?? num(root['primaryUsedPct'])
  const primaryReset = num(primary?.['resetsAt']) ?? num(root['primaryResetsAt'])
  const secondaryUsed = num(secondary?.['usedPercent']) ?? num(root['secondaryUsedPct'])
  const secondaryReset = num(secondary?.['resetsAt']) ?? num(root['secondaryResetsAt'])
  return {
    ...(typeof rl['planType'] === 'string'
      ? { planType: rl['planType'] }
      : typeof root['planType'] === 'string'
        ? { planType: root['planType'] }
        : {}),
    ...(primaryUsed !== undefined ? { primaryUsedPct: primaryUsed } : {}),
    ...(primaryReset !== undefined ? { primaryResetsAt: primaryReset } : {}),
    ...(secondaryUsed !== undefined ? { secondaryUsedPct: secondaryUsed } : {}),
    ...(secondaryReset !== undefined ? { secondaryResetsAt: secondaryReset } : {})
  }
}

/** Dot exposes 5-hour (primary) and weekly (secondary) used-percent windows; the tighter window governs. */
export function summarizeDotAccountQuota(
  account: BotAccount,
  raw: DotRateLimitsData | unknown
): AccountQuotaSummary {
  const base = { accountId: account.id, platformId: account.platformId, label: accountLabel(account) }
  const data = parseDotRateLimits(raw)
  const windows: Array<{ remaining: number; resetAt?: number }> = []
  if (data?.primaryUsedPct !== undefined) {
    const resetAt = normalizeResetEpochMs(data.primaryResetsAt)
    windows.push({ remaining: clampRatio(1 - data.primaryUsedPct / 100), ...(resetAt !== undefined ? { resetAt } : {}) })
  }
  if (data?.secondaryUsedPct !== undefined) {
    const resetAt = normalizeResetEpochMs(data.secondaryResetsAt)
    windows.push({ remaining: clampRatio(1 - data.secondaryUsedPct / 100), ...(resetAt !== undefined ? { resetAt } : {}) })
  }
  if (windows.length === 0) {
    if (isRateLimitedAccount(account)) {
      return { ...base, remainingText: 'Rate limited', status: 'exhausted', approximate: true }
    }
    return { ...base, status: 'unknown' }
  }
  const tightest = windows.reduce((a, b) => (b.remaining < a.remaining ? b : a))
  return {
    ...base,
    remainingRatio: tightest.remaining,
    remainingText: percentText(tightest.remaining),
    ...(tightest.resetAt !== undefined ? { resetAt: tightest.resetAt } : {}),
    status: quotaStatusFromRemaining(tightest.remaining, windows.some((w) => w.remaining <= 0)),
    ...(data?.planType ? { detail: data.planType } : {})
  }
}

const STATUS_SEVERITY: Record<QuotaStatus, number> = {
  exhausted: 0,
  low: 1,
  ok: 2,
  unknown: 3
}

export function compareQuotaSummaries(a: AccountQuotaSummary, b: AccountQuotaSummary): number {
  const severity = STATUS_SEVERITY[a.status] - STATUS_SEVERITY[b.status]
  if (severity !== 0) return severity
  const approx = Number(Boolean(a.approximate)) - Number(Boolean(b.approximate))
  if (approx !== 0) return approx
  const aRemaining = a.remainingRatio ?? (a.status === 'ok' ? 1 : 0)
  const bRemaining = b.remainingRatio ?? (b.status === 'ok' ? 1 : 0)
  if (aRemaining !== bRemaining) return aRemaining - bRemaining
  return a.platformId.localeCompare(b.platformId) || a.label.localeCompare(b.label) || a.accountId.localeCompare(b.accountId)
}

/**
 * Aggregate per-account quota for platforms that expose usage data today
 * (Muse, Antigravity, and Dot). Other platforms are omitted rather than guessed.
 */
export function collectQuotaOverview(
  accounts: Readonly<Record<string, BotAccount>> | readonly BotAccount[],
  data: QuotaSourceData = {}
): AccountQuotaSummary[] {
  const list = Array.isArray(accounts) ? accounts : Object.values(accounts)
  const summaries: AccountQuotaSummary[] = []
  for (const account of list) {
    switch (account.platformId) {
      case 'meta-muse':
        summaries.push(summarizeMuseAccountQuota(account, data.muse?.[account.id]))
        break
      case 'antigravity':
        summaries.push(summarizeAntigravityAccountQuota(account, data.antigravity?.[account.id]))
        break
      case 'dot':
        summaries.push(summarizeDotAccountQuota(account, data.dot?.[account.id]))
        break
      default:
        break
    }
  }
  summaries.sort(compareQuotaSummaries)
  return summaries
}

function isUsableAccount(account: BotAccount | undefined): account is BotAccount {
  return Boolean(account && isOnlineAccountStatus(account.status) && !account.pending)
}

/**
 * Recommend the best connected account with known remaining quota.
 * Prefers the same platform as `currentAccountId`, highest remaining ratio,
 * and never guesses when quota data is missing, exhausted, or the account is errored/offline.
 */
export function suggestAccount(
  accounts: readonly BotAccount[],
  quotas: readonly AccountQuotaSummary[],
  currentAccountId?: string | null
): AccountQuotaSummary | null {
  const current = currentAccountId ? accounts.find((account) => account.id === currentAccountId) : undefined
  if (currentAccountId && !current) return null

  const byAccountId = new Map(quotas.map((quota) => [quota.accountId, quota]))
  let best: AccountQuotaSummary | null = null
  let bestScore = -Infinity

  for (const account of accounts) {
    if (current && account.platformId !== current.platformId) continue
    if (!isUsableAccount(account)) continue
    const quota = byAccountId.get(account.id)
    if (!quota || (quota.status !== 'ok' && quota.status !== 'low')) continue
    const ratio = quota.remainingRatio ?? (quota.remainingText === 'Unlimited' ? 1 : undefined)
    if (ratio === undefined || ratio <= 0) continue

    const samePlatformBonus = current && account.platformId === current.platformId ? 2 : 0
    const statusBonus = quota.status === 'ok' ? 0.5 : 0
    const keepCurrentBonus = account.id === currentAccountId ? 0.25 : 0
    const score = samePlatformBonus + ratio + statusBonus + keepCurrentBonus
    if (
      score > bestScore ||
      (score === bestScore && best && account.id.localeCompare(best.accountId) < 0)
    ) {
      best = quota
      bestScore = score
    }
  }
  return best
}

/** Short localized remaining label (`72%` / `Unlimited` / `Exhausted` / `Unknown`). */
export function formatQuotaShortText(quota: AccountQuotaSummary | undefined, t: TFn): string {
  if (!quota || quota.status === 'unknown') return t('quotaOverview.unknown')
  if (quota.remainingRatio !== undefined) return `${Math.round(quota.remainingRatio * 100)}%`
  if (quota.remainingText === 'Unlimited') return t('quotaOverview.unlimited')
  if (quota.remainingText === 'Rate limited') return t('quotaOverview.rateLimited')
  if (quota.status === 'exhausted') return t('quotaOverview.exhausted')
  return quota.remainingText ?? t('quotaOverview.unknown')
}

export function formatQuotaRemainingLabel(quota: AccountQuotaSummary, t: TFn): string {
  if (quota.status === 'unknown') return t('quotaOverview.unknown')
  if (quota.remainingRatio !== undefined) {
    if (quota.remainingRatio <= 0) return t('quotaOverview.exhausted')
    return t('quotaOverview.remaining', { pct: Math.round(quota.remainingRatio * 100) })
  }
  if (quota.remainingText === 'Unlimited') return t('quotaOverview.unlimited')
  if (quota.remainingText === 'Rate limited') return t('quotaOverview.rateLimited')
  if (quota.status === 'exhausted') return t('quotaOverview.exhausted')
  return quota.remainingText ?? t('quotaOverview.unknown')
}

export function formatQuotaResetLabel(
  resetAt: number | undefined,
  now: number,
  locale: DisplayLocale,
  t: TFn
): string | undefined {
  if (resetAt === undefined || !Number.isFinite(resetAt) || resetAt <= 0) return undefined
  const date = new Date(resetAt)
  const sameDay = date.toDateString() === new Date(now).toDateString()
  const localeTag =
    locale === 'zh' ? 'zh-CN' : locale === 'ja' ? 'ja-JP' : locale === 'es' ? 'es-ES' : locale === 'ko' ? 'ko-KR' : locale === 'ca' ? 'ca' : 'en-US'
  const time = date.toLocaleString(
    localeTag,
    sameDay ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
  )
  return t('quotaOverview.resetsAt', { time })
}
