import { describe, expect, it } from 'vitest'
import type { PlatformId } from '@adapters/types'
import type { MuseQuotaSnapshot } from '@shared/ipc'
import { summarizeMuseQuotaSnapshot } from '@/components/muse/quotaDisplay'
import type { BotAccount } from '@/types'
import {
  collectQuotaOverview,
  isQuotaExhaustedError,
  quotaStatusFromRemaining,
  suggestAccount,
  summarizeAntigravityAccountQuota,
  summarizeDotAccountQuota,
  summarizeMuseAccountQuota,
  type AccountQuotaSummary,
  type AntigravityQuotaData
} from './quotaOverview'

function account(id: string, platformId: PlatformId = 'meta-muse', overrides: Partial<BotAccount> = {}): BotAccount {
  return {
    id,
    platformId,
    displayName: `Account ${id}`,
    handle: `@${id}`,
    status: 'online',
    ...overrides
  }
}

function museSnapshot(percentUsed: number, overrides: Partial<MuseQuotaSnapshot> = {}): MuseQuotaSnapshot {
  return {
    fetchedAt: 1_760_000_000_000,
    stale: false,
    success: true,
    subscription: {
      tier: { tierId: 'pro', name: 'Muse Pro', tierCode: 'PRO', isPaid: true, rank: 1 },
      usage: { state: 'METERED', percentUsed, resetsAt: 1_794_231_590, quotaStatus: 'SUFFICIENT' },
      statusSubtitle: null,
      usageRowLabel: null,
      usageRowValueLabel: null,
      usageRowFooter: null,
      billingSubtitle: null,
      topupBalance: null,
      topupTotal: null,
      topupRowLabel: null,
      topupRowValueLabel: null,
      topupEligible: null,
      entryPointCtaLabel: null
    },
    ...overrides
  }
}

describe('summarizeMuseQuotaSnapshot', () => {
  it('normalizes metered usage into remaining ratio, ok/low/exhausted status, and millisecond reset timestamps', () => {
    const healthy = summarizeMuseQuotaSnapshot(museSnapshot(28))
    expect(healthy).toEqual({
      level: 'ok',
      remainingRatio: 0.72,
      resetAt: 1_794_231_590_000,
      tierName: 'Muse Pro',
      stale: false,
      unlimited: false,
      rateLimited: false
    })

    expect(summarizeMuseQuotaSnapshot(museSnapshot(80)).level).toBe('low')
    expect(summarizeMuseQuotaSnapshot(museSnapshot(95)).level).toBe('low')
    expect(summarizeMuseQuotaSnapshot(museSnapshot(100)).level).toBe('exhausted')
    expect(summarizeMuseQuotaSnapshot(museSnapshot(79)).level).toBe('ok')
  })

  it('treats UNLIMITED plans as ok without inventing a metered percentage', () => {
    const snap = museSnapshot(0)
    snap.subscription!.usage.state = 'UNLIMITED'
    const summary = summarizeMuseAccountQuota(account('m1'), snap)
    expect(summary.status).toBe('ok')
    expect(summary.remainingText).toBe('Unlimited')
    expect(summary.remainingRatio).toBeUndefined()
    expect(summarizeMuseQuotaSnapshot(snap).unlimited).toBe(true)
  })

  it('keeps UNKNOWN usage and missing snapshots as unknown, but flags HTTP 429 as exhausted', () => {
    expect(summarizeMuseAccountQuota(account('m1'), null).status).toBe('unknown')

    const unknownSnap = museSnapshot(0)
    unknownSnap.subscription!.usage.state = 'UNKNOWN'
    expect(summarizeMuseAccountQuota(account('m1'), unknownSnap).status).toBe('unknown')

    const insufficient = museSnapshot(40)
    insufficient.subscription!.usage.quotaStatus = 'SUFFICIENT'
    expect(summarizeMuseQuotaSnapshot(insufficient).level).toBe('ok')
    insufficient.subscription!.usage.quotaStatus = 'INSUFFICIENT'
    expect(summarizeMuseQuotaSnapshot(insufficient).level).toBe('exhausted')

    const rateLimited: MuseQuotaSnapshot = {
      fetchedAt: 1,
      stale: false,
      success: false,
      subscription: null,
      error: 'Muse rate limit reached (HTTP 429)',
      errorCode: 'http',
      errorStatus: 429
    }
    const limited = summarizeMuseAccountQuota(account('m1'), rateLimited)
    expect(limited.status).toBe('exhausted')
    expect(limited.remainingText).toBe('Rate limited')
  })

  it('marks stale cached snapshots as approximate', () => {
    const summary = summarizeMuseAccountQuota(account('m1'), museSnapshot(50, { stale: true }))
    expect(summary).toMatchObject({ status: 'ok', remainingRatio: 0.5, approximate: true })
  })
})

describe('summarizeAntigravityAccountQuota', () => {
  const models: AntigravityQuotaData = {
    selectedModelEnum: 2,
    models: [
      { modelEnum: 1, displayName: 'Gemini Flash', isDefault: false, remainingFraction: 0.9, resetTimeMs: 1_800_000_000_000 },
      { modelEnum: 2, displayName: 'Claude Sonnet', isDefault: true, remainingFraction: 0.15, resetTimeMs: 1_800_003_600_000 },
      { modelEnum: 3, displayName: 'GPT-OSS', isDefault: false, remainingFraction: 0.65 }
    ]
  }

  it('uses the selected model quota and reset time when available', () => {
    const summary = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), models)
    expect(summary).toEqual({
      accountId: 'agy',
      platformId: 'antigravity',
      label: 'Account agy',
      remainingRatio: 0.15,
      remainingText: '15%',
      resetAt: 1_800_003_600_000,
      status: 'low',
      detail: 'Claude Sonnet'
    })
  })

  it('falls back to the default model when no explicit selection exists, and never guesses when selected model has no fraction', () => {
    const byDefault = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), {
      models: models.models
    })
    expect(byDefault).toMatchObject({ status: 'low', remainingRatio: 0.15, detail: 'Claude Sonnet' })

    const unknownSelected = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), {
      selectedModelEnum: 2,
      models: [
        models.models[0]!,
        { modelEnum: 2, displayName: 'Claude Sonnet', isDefault: true }
      ]
    })
    expect(unknownSelected.status).toBe('unknown')
    expect(unknownSelected.remainingRatio).toBeUndefined()
  })

  it('falls back to the best known model as approximate only when no selected or default model exists', () => {
    const fallback = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), {
      models: models.models.map((m) => ({ ...m, isDefault: false }))
    })
    expect(fallback).toMatchObject({ remainingRatio: 0.9, status: 'ok', detail: 'Gemini Flash', approximate: true })

    const empty = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), { models: [] })
    expect(empty.status).toBe('unknown')
  })

  it('clamps out-of-range fractions and classifies zero remaining as exhausted', () => {
    const zero = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), {
      models: [{ modelEnum: 1, displayName: 'Pro', isDefault: true, remainingFraction: 0 }]
    })
    expect(zero).toMatchObject({ remainingRatio: 0, remainingText: '0%', status: 'exhausted' })

    const over = summarizeAntigravityAccountQuota(account('agy', 'antigravity'), {
      models: [{ modelEnum: 1, displayName: 'Pro', isDefault: true, remainingFraction: 1.4 }]
    })
    expect(over).toMatchObject({ remainingRatio: 1, remainingText: '100%', status: 'ok' })
  })
})

describe('summarizeDotAccountQuota', () => {
  it('uses the tighter of the 5-hour and weekly windows and converts reset seconds to milliseconds', () => {
    const summary = summarizeDotAccountQuota(account('dot', 'dot'), {
      rateLimits: {
        planType: 'pro',
        primary: { usedPercent: 30, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 92, resetsAt: 1_800_500_000 }
      }
    })
    expect(summary).toEqual({
      accountId: 'dot',
      platformId: 'dot',
      label: 'Account dot',
      remainingRatio: 0.08,
      remainingText: '8%',
      resetAt: 1_800_500_000_000,
      status: 'low',
      detail: 'pro'
    })
  })

  it('marks an exhausted secondary window as exhausted even if primary has headroom', () => {
    const summary = summarizeDotAccountQuota(account('dot', 'dot'), {
      primaryUsedPct: 10,
      secondaryUsedPct: 100
    })
    expect(summary.status).toBe('exhausted')
    expect(summary.remainingRatio).toBe(0)
  })
})

describe('isQuotaExhaustedError & quotaStatusFromRemaining', () => {
  it('recognizes rate-limit and quota errors without flagging unrelated network failures', () => {
    expect(isQuotaExhaustedError('HTTP 429 Too Many Requests')).toBe(true)
    expect(isQuotaExhaustedError('Gemini rate_limit exceeded, retry later')).toBe(true)
    expect(isQuotaExhaustedError('RESOURCE_EXHAUSTED: quota exceeded')).toBe(true)
    expect(isQuotaExhaustedError('Insufficient credits on plan')).toBe(true)
    expect(isQuotaExhaustedError('HTTP 503 Service Unavailable')).toBe(false)
    expect(isQuotaExhaustedError('WebSocket disconnected')).toBe(false)
    expect(isQuotaExhaustedError(undefined)).toBe(false)

    expect(quotaStatusFromRemaining(0)).toBe('exhausted')
    expect(quotaStatusFromRemaining(0.2)).toBe('low')
    expect(quotaStatusFromRemaining(0.21)).toBe('ok')
  })
})

describe('collectQuotaOverview', () => {
  it('aggregates supported platforms, skips unsupported platforms instead of guessing, and sorts by urgency', () => {
    const accounts: Record<string, BotAccount> = {
      museOk: account('museOk', 'meta-muse', { label: 'Muse Work' }),
      museLow: account('museLow', 'meta-muse', { label: 'Muse Personal' }),
      agyOut: account('agyOut', 'antigravity', { label: 'AGY Main' }),
      grok: account('grok', 'grok'),
      agyErr: account('agyErr', 'antigravity', { status: 'error', statusDetail: 'HTTP 429 rate limit' })
    }
    const overview = collectQuotaOverview(accounts, {
      muse: {
        museOk: museSnapshot(25),
        museLow: museSnapshot(88)
      },
      antigravity: {
        agyOut: { models: [{ modelEnum: 1, displayName: 'Pro', isDefault: true, remainingFraction: 0 }] }
      }
    })
    expect(overview.map((q) => [q.accountId, q.status])).toEqual([
      ['agyOut', 'exhausted'],
      ['agyErr', 'exhausted'],
      ['museLow', 'low'],
      ['museOk', 'ok']
    ])
    expect(overview.some((q) => q.platformId === 'grok')).toBe(false)
  })
})

describe('suggestAccount', () => {
  const accounts = [
    account('m-exhausted', 'meta-muse', { label: 'Exhausted' }),
    account('m-low', 'meta-muse', { label: 'Low' }),
    account('m-best', 'meta-muse', { label: 'Best' }),
    account('m-unknown', 'meta-muse', { label: 'Unknown' }),
    account('m-offline', 'meta-muse', { label: 'Offline', status: 'offline' }),
    account('m-error', 'meta-muse', { label: 'Errored', status: 'error' }),
    account('m-pending', 'meta-muse', { label: 'Pending', status: 'online', pending: true }),
    account('agy-full', 'antigravity', { label: 'AGY Full' })
  ]
  const quotas: AccountQuotaSummary[] = [
    { accountId: 'm-exhausted', platformId: 'meta-muse', label: 'Exhausted', remainingRatio: 0, status: 'exhausted' },
    { accountId: 'm-low', platformId: 'meta-muse', label: 'Low', remainingRatio: 0.15, status: 'low' },
    { accountId: 'm-best', platformId: 'meta-muse', label: 'Best', remainingRatio: 0.8, status: 'ok' },
    { accountId: 'm-unknown', platformId: 'meta-muse', label: 'Unknown', status: 'unknown' },
    { accountId: 'm-offline', platformId: 'meta-muse', label: 'Offline', remainingRatio: 1, status: 'ok' },
    { accountId: 'm-error', platformId: 'meta-muse', label: 'Errored', remainingRatio: 1, status: 'ok' },
    { accountId: 'm-pending', platformId: 'meta-muse', label: 'Pending', remainingRatio: 1, status: 'ok' },
    { accountId: 'agy-full', platformId: 'antigravity', label: 'AGY Full', remainingRatio: 1, status: 'ok' }
  ]

  it('recommends the same-platform account with the highest known remaining quota', () => {
    expect(suggestAccount(accounts, quotas, 'm-exhausted')?.accountId).toBe('m-best')
    expect(suggestAccount(accounts, quotas, 'm-low')?.accountId).toBe('m-best')
  })

  it('prefers staying on the current account when it already has healthy quota', () => {
    expect(suggestAccount(accounts, quotas, 'm-best')?.accountId).toBe('m-best')
    const nearlyTied: AccountQuotaSummary[] = quotas.map((q) =>
      q.accountId === 'm-best' ? { ...q, remainingRatio: 0.82 } : q
    )
    expect(suggestAccount(accounts, nearlyTied, 'm-best')?.accountId).toBe('m-best')
  })

  it('never guesses when quota data is unknown, missing, exhausted, offline, or errored', () => {
    expect(
      suggestAccount(
        [account('a1'), account('a2')],
        [
          { accountId: 'a1', platformId: 'meta-muse', label: 'A1', remainingRatio: 0, status: 'exhausted' },
          { accountId: 'a2', platformId: 'meta-muse', label: 'A2', status: 'unknown' }
        ],
        'a1'
      )
    ).toBeNull()

    expect(
      suggestAccount(
        [account('a1'), account('a2', 'meta-muse', { status: 'error' })],
        [
          { accountId: 'a1', platformId: 'meta-muse', label: 'A1', remainingRatio: 0, status: 'exhausted' },
          { accountId: 'a2', platformId: 'meta-muse', label: 'A2', remainingRatio: 0.9, status: 'ok' }
        ],
        'a1'
      )
    ).toBeNull()

    expect(suggestAccount(accounts, quotas, 'does-not-exist')).toBeNull()
    expect(suggestAccount([account('solo')], [], 'solo')).toBeNull()
  })

  it('ignores higher-quota accounts on a different platform when a current account is set', () => {
    const onlyOtherPlatform = [
      account('m1', 'meta-muse'),
      account('agy1', 'antigravity')
    ]
    const crossQuotas: AccountQuotaSummary[] = [
      { accountId: 'm1', platformId: 'meta-muse', label: 'M1', remainingRatio: 0, status: 'exhausted' },
      { accountId: 'agy1', platformId: 'antigravity', label: 'AGY1', remainingRatio: 1, status: 'ok' }
    ]
    expect(suggestAccount(onlyOtherPlatform, crossQuotas, 'm1')).toBeNull()
    expect(suggestAccount(onlyOtherPlatform, crossQuotas, null)?.accountId).toBe('agy1')
  })
})
