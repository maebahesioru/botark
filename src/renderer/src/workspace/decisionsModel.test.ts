import { describe, expect, it, vi } from 'vitest'
import type { MuseApproval } from '@adapters/types'
import {
  buildDecisionInboxRows,
  canBeginDecision,
  collectApprovalDecisions,
  createAdapterApprovalDecisionSource,
  createDecisionSourceRegistry,
  createDecisionTimestampTracker,
  DECISION_RESOLVED_FEEDBACK_MS,
  EMPTY_DECISION_INBOX_STATE,
  findDecisionForCommand,
  fromMobileSyncedDecision,
  mapHermesApprovalToDecision,
  mapMuseSentinelApprovalToDecision,
  reduceDecisionInboxState,
  toMobileDecisionDecideResult,
  toMobileSyncedApproval,
  toMobileSyncedDecision,
  type DecisionItem,
  type DecisionSource
} from './decisionsModel'

const NOW = 1_800_000_000_000

describe('decisionsModel: Hermes mapping', () => {
  it('maps Hermes approvals with explicit gateway choices into quick-reply options', () => {
    const decision = mapHermesApprovalToDecision(
      { accountId: 'acc_h1', platformId: 'hermes', botId: 'bot_h1' },
      {
        id: 'req_42',
        status: 'pending',
        title: 'Allow command: git push',
        detail: 'Push current branch to origin',
        decisionOptions: ['allow_once', 'deny']
      },
      NOW
    )
    expect(decision).toMatchObject({
      id: 'hermes:acc_h1:req_42',
      source: 'hermes',
      botId: 'bot_h1',
      accountId: 'acc_h1',
      platformId: 'hermes',
      approvalId: 'req_42',
      title: 'Allow command: git push',
      detail: 'Push current branch to origin',
      createdAt: NOW,
      status: 'pending',
      options: [
        { id: 'allow_once', label: 'Allow once', style: 'primary' },
        { id: 'deny', label: 'Deny', style: 'danger' }
      ],
      optionRoutes: {
        allow_once: { decision: 'allow_once' },
        deny: { decision: 'deny' }
      }
    })
  })

  it('falls back to the standard Hermes choices and skips terminal approvals', () => {
    const pending = mapHermesApprovalToDecision(
      { accountId: 'acc_h1', platformId: 'hermes' },
      { id: 'req_default', status: 'pending', title: 'Run command' },
      NOW
    )
    expect(pending?.options.map((o) => o.id)).toEqual(['allow_once', 'allow_session', 'allow_always', 'deny'])
    expect(pending?.options.map((o) => o.style)).toEqual(['primary', 'default', 'default', 'danger'])

    for (const status of ['approved', 'denied', 'resolved', 'decided', 'cancelled']) {
      expect(
        mapHermesApprovalToDecision({ accountId: 'acc_h1', platformId: 'hermes' }, { id: 'x', status, title: 'Done' }, NOW)
      ).toBeNull()
    }
  })
})

describe('decisionsModel: Muse Sentinel mapping', () => {
  it('preserves Sentinel option labels, scopes, opensUrl, and explicit titles', () => {
    const approval: MuseApproval = {
      id: 'appr_checkout',
      status: 'pending',
      title: 'Complete checkout?',
      hasExplicitTitle: true,
      detail: 'Muse wants to open the Stripe checkout page.',
      approvalType: 'browser_checkout',
      host: 'checkout.stripe.com',
      decisionOptionDetails: [
        { kind: 'open_checkout', label: 'Open checkout', opensUrl: 'https://checkout.stripe.com/pay/cs_1' },
        { kind: 'deny', label: 'Not now' }
      ],
      raw: { created_at_ms: NOW - 5_000 }
    }
    const decision = mapMuseSentinelApprovalToDecision(
      { accountId: 'acc_m1', platformId: 'meta-muse', botId: 'bot_m1' },
      approval,
      NOW
    )
    expect(decision).toMatchObject({
      id: 'muse-sentinel:acc_m1:appr_checkout',
      source: 'muse-sentinel',
      title: 'Complete checkout?',
      createdAt: NOW - 5_000,
      options: [
        { id: 'open_checkout', label: 'Open checkout', style: 'primary' },
        { id: 'deny', label: 'Not now', style: 'danger' }
      ],
      optionRoutes: {
        open_checkout: { decision: 'open_checkout', opensUrl: 'https://checkout.stripe.com/pay/cs_1' },
        deny: { decision: 'deny' }
      }
    })
  })

  it('encodes distinct option IDs for scoped allow_always / deny_always options', () => {
    const decision = mapMuseSentinelApprovalToDecision(
      { accountId: 'acc_m1', platformId: 'meta-muse' },
      {
        id: 'appr_space',
        status: 'pending',
        title: 'Share this item?',
        decisionOptionDetails: [
          { kind: 'allow_always', scope: 'entity' },
          { kind: 'deny_always', scope: 'entity' }
        ]
      },
      NOW
    )
    expect(decision?.options.map((o) => o.id)).toEqual(['allow_always:entity', 'deny_always:entity'])
    expect(decision?.options[0]?.label).toBe('Always allow for this item')
    expect(decision?.optionRoutes?.['allow_always:entity']).toEqual({
      decision: 'allow_always',
      scope: 'entity',
      labelVariant: 'item'
    })
  })

  it('marks timed-out or past-expiry approvals as expired and orders pending FIFO', () => {
    const tracker = createDecisionTimestampTracker()
    const targets = [
      { accountId: 'acc_h1', platformId: 'hermes' as const, botId: 'bot_h1' },
      { accountId: 'acc_m1', platformId: 'meta-muse' as const, botId: 'bot_m1' }
    ]
    const initial = collectApprovalDecisions(
      {
        acc_m1: [{ id: 'm_new', status: 'pending', title: 'Newer Muse' }],
        acc_h1: [{ id: 'h_old', status: 'pending', title: 'Older Hermes' }]
      },
      targets,
      NOW,
      tracker
    )
    const later = collectApprovalDecisions(
      {
        acc_h1: [{ id: 'h_old', status: 'pending', title: 'Older Hermes' }],
        acc_m1: [
          { id: 'm_new', status: 'pending', title: 'Newer Muse' },
          { id: 'm_expired', status: 'pending', title: 'Expired Muse', raw: { expires_at_ms: NOW + 500 } }
        ]
      },
      targets,
      NOW + 1_000,
      tracker
    )
    expect(initial.map((d) => d.id)).toEqual(['hermes:acc_h1:h_old', 'muse-sentinel:acc_m1:m_new'])
    expect(later.map((d) => [d.id, d.status])).toEqual([
      ['hermes:acc_h1:h_old', 'pending'],
      ['muse-sentinel:acc_m1:m_new', 'pending'],
      ['muse-sentinel:acc_m1:m_expired', 'expired']
    ])
    expect(later[0]?.createdAt).toBe(NOW)
    expect(later[1]?.createdAt).toBe(NOW)
  })
})

describe('decisionsModel: mobile wire conversion', () => {
  it('round-trips decisions and enriched approvals without losing option routes', () => {
    const decision = mapMuseSentinelApprovalToDecision(
      { accountId: 'acc_m1', platformId: 'meta-muse', botId: 'bot_m1' },
      {
        id: 'appr_net',
        status: 'pending',
        title: 'Connect to api.github.com',
        host: 'api.github.com',
        decisionOptionDetails: [{ kind: 'allow_always', scope: 'destination_domain' }, { kind: 'deny' }],
        raw: { created_at_ms: NOW - 1000, expires_at_ms: NOW + 60_000 }
      },
      NOW
    )!
    const wire = toMobileSyncedDecision(decision)
    expect(wire.options[0]).toEqual({
      id: 'allow_always:destination_domain',
      label: 'Always allow this site',
      style: 'primary',
      decision: 'allow_always',
      scope: 'destination_domain',
      labelVariant: 'site'
    })
    expect(wire.expiresAt).toBe(NOW + 60_000)

    const restored = fromMobileSyncedDecision(wire)
    expect(restored).toEqual(decision)

    const enriched = toMobileSyncedApproval(
      {
        id: 'appr_net',
        status: 'pending',
        title: 'Connect',
        hasExplicitTitle: true,
        decisionOptions: ['allow_always', 'deny'],
        decisionOptionDetails: [{ kind: 'allow_always', scope: 'destination_domain', label: 'Always allow' }]
      },
      NOW - 1000
    )
    expect(enriched).toMatchObject({
      id: 'appr_net',
      hasExplicitTitle: true,
      createdAt: NOW - 1000,
      decisionOptionDetails: [{ kind: 'allow_always', scope: 'destination_domain', label: 'Always allow' }]
    })
  })
})

describe('decisionsModel: DecisionSource registry', () => {
  const hermesItem: DecisionItem = {
    id: 'hermes:acc_h1:req_1',
    source: 'hermes',
    accountId: 'acc_h1',
    platformId: 'hermes',
    approvalId: 'req_1',
    title: 'Allow command: ls',
    createdAt: NOW,
    status: 'pending',
    options: [{ id: 'allow_once', label: 'Allow once', style: 'primary' }, { id: 'deny', label: 'Deny', style: 'danger' }],
    optionRoutes: { allow_once: { decision: 'allow_once' }, deny: { decision: 'deny' } }
  }

  it('routes Hermes and Sentinel decisions to the platform adapter with scope and opensUrl', async () => {
    const decideApproval = vi.fn().mockResolvedValue(undefined)
    const onResolved = vi.fn()
    const registry = createDecisionSourceRegistry([
      createAdapterApprovalDecisionSource(() => ({ decideApproval }), onResolved)
    ])
    const sentinel: DecisionItem = {
      ...hermesItem,
      id: 'muse-sentinel:acc_m1:appr_1',
      source: 'muse-sentinel',
      accountId: 'acc_m1',
      platformId: 'meta-muse',
      approvalId: 'appr_1',
      options: [{ id: 'allow_always:entity', label: 'Always allow for this item', style: 'primary' }],
      optionRoutes: { 'allow_always:entity': { decision: 'allow_always', scope: 'entity', opensUrl: 'https://muse.ai/x' } }
    }
    expect(await registry.decide(sentinel, 'allow_always:entity', NOW)).toEqual({
      ok: true,
      status: 'resolved',
      optionId: 'allow_always:entity'
    })
    expect(decideApproval).toHaveBeenCalledWith('acc_m1', 'appr_1', 'allow_always', {
      scope: 'entity',
      opensUrl: 'https://muse.ai/x'
    })
    expect(onResolved).toHaveBeenCalledWith('acc_m1', 'appr_1')
  })

  it('maps Hermes approval_in_progress (HTTP 409) to already_resolved instead of unavailable/failed', async () => {
    const { HermesAdapter } = await import('@adapters/hermes/HermesAdapter')
    vi.stubGlobal('window', {
      electron: {
        hermes: {
          onEvent: () => () => undefined,
          rpc: async () => ({ ok: false, status: 409, code: 'approval_in_progress', message: 'Hermes 审批正在处理' })
        }
      }
    })
    try {
      const hermesAdapter = new HermesAdapter()
      const registry = createDecisionSourceRegistry([
        createAdapterApprovalDecisionSource((id) => (id === 'hermes' ? hermesAdapter : undefined))
      ])
      const outcome = await registry.decide(hermesItem, 'allow_once', NOW)
      expect(outcome).toMatchObject({ ok: false, code: 'already_resolved' })
      expect(toMobileDecisionDecideResult(hermesItem.id, outcome)).toMatchObject({ ok: false, status: 409, code: 'already_resolved' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('validates options, expiry, and unsupported sources with structured outcomes', async () => {
    const emptyRegistry = createDecisionSourceRegistry()
    expect(await emptyRegistry.decide(hermesItem, 'allow_once', NOW)).toMatchObject({ ok: false, code: 'unavailable' })

    const registry = createDecisionSourceRegistry([createAdapterApprovalDecisionSource(() => ({ decideApproval: vi.fn() }))])
    expect(await registry.decide(hermesItem, 'nope', NOW)).toMatchObject({ ok: false, code: 'invalid_option' })
    expect(await registry.decide({ ...hermesItem, expiresAt: NOW - 1 }, 'allow_once', NOW)).toMatchObject({
      ok: false,
      code: 'decision_expired'
    })
    expect(await registry.decide({ ...hermesItem, status: 'resolved', resolvedOptionId: 'deny' }, 'allow_once', NOW)).toMatchObject({
      ok: false,
      code: 'already_resolved'
    })
    expect(await registry.decide({ ...hermesItem, status: 'resolved', resolvedOptionId: 'allow_once' }, 'allow_once', NOW)).toEqual({
      ok: true,
      status: 'resolved',
      optionId: 'allow_once',
      alreadyResolved: true
    })
  })

  it('supports pluggable internal sources (for future MCP/portal confirmations) and maps command lookups', async () => {
    const internalItem: DecisionItem = {
      id: 'internal:portal:confirm_1',
      source: 'internal',
      roomId: 'room_1',
      accountId: '',
      platformId: 'orca',
      title: 'Allow portal dispatch?',
      createdAt: NOW,
      status: 'pending',
      options: [{ id: 'confirm', label: 'Confirm', style: 'primary' }, { id: 'cancel', label: 'Cancel' }]
    }
    const decide = vi.fn(async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'confirm' }))
    const source: DecisionSource = {
      id: 'portal',
      kind: 'internal',
      matches: (item) => item.source === 'internal',
      list: () => [internalItem],
      decide
    }
    const registry = createDecisionSourceRegistry()
    const unregister = registry.register(source)
    expect(await registry.list()).toEqual([internalItem])
    expect(findDecisionForCommand([internalItem], { decisionId: 'internal:portal:confirm_1', accountId: '' })).toBe(internalItem)
    expect(await registry.decide(internalItem, 'confirm', NOW)).toEqual({ ok: true, status: 'resolved', optionId: 'confirm' })
    expect(toMobileDecisionDecideResult(internalItem.id, { ok: false, code: 'decision_expired', message: 'Expired' })).toEqual({
      ok: false,
      status: 410,
      code: 'decision_expired',
      message: 'Expired'
    })
    unregister()
    expect(await registry.list()).toEqual([])
  })
})

describe('decisionsModel: inbox state machine', () => {
  const item: DecisionItem = {
    id: 'hermes:acc_h1:req_1',
    source: 'hermes',
    botId: 'bot_h1',
    accountId: 'acc_h1',
    platformId: 'hermes',
    title: 'Allow command: npm test',
    createdAt: NOW,
    status: 'pending',
    options: [{ id: 'allow_once', label: 'Allow once', style: 'primary' }, { id: 'deny', label: 'Deny', style: 'danger' }]
  }

  it('guards double-clicks, shows optimistic submitting state, and keeps resolved feedback briefly', () => {
    expect(canBeginDecision(EMPTY_DECISION_INBOX_STATE, item, NOW)).toBe(true)
    const submitting = reduceDecisionInboxState(EMPTY_DECISION_INBOX_STATE, {
      type: 'begin',
      id: item.id,
      optionId: 'allow_once',
      at: NOW
    })
    expect(canBeginDecision(submitting, item, NOW)).toBe(false)
    // Duplicate begin is a no-op.
    expect(
      reduceDecisionInboxState(submitting, { type: 'begin', id: item.id, optionId: 'deny', at: NOW + 1 })
    ).toBe(submitting)

    const optimisticRows = buildDecisionInboxRows([item], submitting, NOW)
    expect(optimisticRows[0]).toMatchObject({ effectiveStatus: 'submitting', pendingOptionId: 'allow_once', disabled: true })

    const settled = reduceDecisionInboxState(submitting, {
      type: 'settle',
      id: item.id,
      item,
      outcome: { ok: true, status: 'resolved', optionId: 'allow_once' },
      at: NOW + 50
    })
    // Approval disappears from the live list immediately, but resolved feedback stays visible briefly.
    const afterRemoval = buildDecisionInboxRows([], settled, NOW + 100)
    expect(afterRemoval).toHaveLength(1)
    expect(afterRemoval[0]).toMatchObject({
      effectiveStatus: 'resolved',
      item: { title: 'Allow command: npm test', botId: 'bot_h1' },
      feedback: { kind: 'resolved', optionId: 'allow_once', optionLabel: 'Allow once' }
    })

    expect(buildDecisionInboxRows([], settled, NOW + 100 + DECISION_RESOLVED_FEEDBACK_MS)).toHaveLength(0)
  })

  it('surfaces expired and error feedback and re-enables retry on transient failure', () => {
    const submitting = reduceDecisionInboxState(EMPTY_DECISION_INBOX_STATE, {
      type: 'begin',
      id: item.id,
      optionId: 'allow_once',
      at: NOW
    })
    const failed = reduceDecisionInboxState(submitting, {
      type: 'settle',
      id: item.id,
      item,
      outcome: { ok: false, code: 'failed', message: 'Gateway timeout' },
      at: NOW + 10
    })
    const failedRow = buildDecisionInboxRows([item], failed, NOW + 20)[0]!
    expect(failedRow.effectiveStatus).toBe('pending')
    expect(failedRow.disabled).toBe(false)
    expect(failedRow.feedback).toMatchObject({ kind: 'error', message: 'Gateway timeout' })

    const retry = reduceDecisionInboxState(failed, { type: 'begin', id: item.id, optionId: 'allow_once', at: NOW + 30 })
    const expired = reduceDecisionInboxState(retry, {
      type: 'settle',
      id: item.id,
      item,
      outcome: { ok: false, code: 'decision_expired', message: 'Expired' },
      at: NOW + 40
    })
    expect(buildDecisionInboxRows([item], expired, NOW + 50)[0]).toMatchObject({
      effectiveStatus: 'expired',
      disabled: true,
      feedback: { kind: 'expired' }
    })
  })
})
