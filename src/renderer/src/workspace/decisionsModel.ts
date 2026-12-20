import type { MuseApproval, MuseApprovalOption, PlatformAdapter, PlatformId } from '@adapters/types'
import { extractApprovalMetadata, isUploadApproval, resolveApprovalOptions } from '@shared/museApprovals'
import type {
  MobileApprovalOptionDetailView,
  MobileDecisionDecideCommand,
  MobileDecisionDecideResult,
  MobilePlatformId,
  MobileSyncedApproval,
  MobileSyncedDecision,
  MobileSyncedDecisionOption
} from '@shared/mobileSync'

export type DecisionSourceKind = 'hermes' | 'muse-sentinel' | 'internal'
export type DecisionStatus = 'pending' | 'resolved' | 'expired'
export type DecisionOptionStyle = 'primary' | 'danger' | 'default'

export interface DecisionOption {
  id: string
  label: string
  style?: DecisionOptionStyle
}

export type DecisionOptionLabelVariant =
  | 'uploads'
  | 'site'
  | 'item'
  | 'recipient'
  | 'destination'
  | 'connector_service'
  | 'connector_all'
  | 'always'

/** Adapter routing payload for one option (kept out of the mobile wire unless needed). */
export interface DecisionOptionRoute {
  decision: string
  scope?: string
  opensUrl?: string
  value?: unknown
  /** Set when the label was generated from a canonical allow_always variant (not a custom server label). */
  labelVariant?: DecisionOptionLabelVariant
  serviceName?: string
}

export interface DecisionItem {
  id: string
  source: DecisionSourceKind
  botId?: string
  roomId?: string
  accountId: string
  platformId: PlatformId
  title: string
  detail?: string
  createdAt: number
  expiresAt?: number
  status: DecisionStatus
  options: DecisionOption[]
  /** Upstream approval identifier when backed by Hermes / Muse Sentinel. */
  approvalId?: string
  resolvedOptionId?: string
  optionRoutes?: Record<string, DecisionOptionRoute>
}

export type DecisionDecideErrorCode =
  | 'invalid_option'
  | 'unknown_decision'
  | 'already_resolved'
  | 'decision_expired'
  | 'unavailable'
  | 'failed'

export type DecisionDecideOutcome =
  | { ok: true; status: 'resolved'; optionId: string; alreadyResolved?: boolean }
  | { ok: false; code: DecisionDecideErrorCode; message: string }

/**
 * Pluggable decision provider. Hermes and Muse Sentinel are wired through
 * `createAdapterApprovalDecisionSource`; MCP / portal / internal confirmations
 * can register additional sources without changing the inbox or mobile sync.
 */
export interface DecisionSource {
  readonly id: string
  readonly kind: DecisionSourceKind
  matches(item: DecisionItem): boolean
  list?(): Promise<DecisionItem[]> | DecisionItem[]
  decide(item: DecisionItem, optionId: string): Promise<DecisionDecideOutcome>
}

export interface DecisionSourceRegistry {
  register(source: DecisionSource): () => void
  listSources(): readonly DecisionSource[]
  list(): Promise<DecisionItem[]>
  sourceFor(item: DecisionItem): DecisionSource | undefined
  decide(item: DecisionItem, optionId: string, now?: number): Promise<DecisionDecideOutcome>
}

export const DECISION_RESOLVED_FEEDBACK_MS = 2_500
export const DECISION_EXPIRED_FEEDBACK_MS = 6_000

const TERMINAL_RESOLVED_STATUSES = new Set([
  'approved',
  'allowed',
  'denied',
  'rejected',
  'cancelled',
  'canceled',
  'resolved',
  'decided'
])

const TERMINAL_EXPIRED_STATUSES = new Set(['timed_out', 'expired'])

export function isResolvedApprovalStatus(status: string | undefined): boolean {
  return Boolean(status && TERMINAL_RESOLVED_STATUSES.has(status.trim().toLowerCase()))
}

export function isExpiredApprovalStatus(status: string | undefined): boolean {
  return Boolean(status && TERMINAL_EXPIRED_STATUSES.has(status.trim().toLowerCase()))
}

export function isDecisionExpired(item: Pick<DecisionItem, 'status' | 'expiresAt'>, now: number): boolean {
  return item.status === 'expired' || (typeof item.expiresAt === 'number' && item.expiresAt > 0 && item.expiresAt <= now)
}

export function decisionOptionId(kind: string, scope?: string, index = 0): string {
  const cleanKind = kind.trim()
  const cleanScope = scope?.trim()
  if (!cleanKind) return `option_${index}`
  return cleanScope ? `${cleanKind}:${cleanScope}` : cleanKind
}

export function isDangerDecisionKind(kind: string): boolean {
  return /^(?:deny|deny_always|reject|block|decline)/i.test(kind.trim())
}

export function decisionOptionStyle(kind: string, index: number): DecisionOptionStyle {
  if (isDangerDecisionKind(kind)) return 'danger'
  if (index === 0 && /^(?:allow|approve|confirm|accept|yes|proceed|open)/i.test(kind.trim())) return 'primary'
  return 'default'
}

export function defaultDecisionOptionLabel(
  kind: string,
  opts?: { scope?: string; serviceName?: string; host?: string; isUpload?: boolean }
): string {
  switch (kind) {
    case 'allow_once':
    case 'approve':
      return 'Allow once'
    case 'allow_session':
      return 'Allow for this task'
    case 'allow_always':
      switch (opts?.scope) {
        case 'connector_all_actions':
          return opts?.serviceName ? `Always allow all ${opts.serviceName} actions` : 'Always allow all connector actions'
        case 'entity':
          return 'Always allow for this item'
        case 'recipient':
          return 'Always allow this recipient'
        case 'destination':
          return 'Always allow this destination'
        case 'destination_domain':
          return opts?.isUpload ? 'Always allow uploads to this site' : 'Always allow this site'
        default:
          return opts?.host
            ? opts.isUpload
              ? 'Always allow uploads to this site'
              : 'Always allow this site'
            : 'Always allow'
      }
    case 'deny':
    case 'reject':
      return 'Deny'
    case 'deny_always':
      return 'Always deny'
    case 'confirm':
      return 'Confirm'
    case 'cancel':
      return 'Cancel'
    default:
      return kind
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

export function extractApprovalCreatedAt(approval: Partial<MobileSyncedApproval>): number | undefined {
  if (typeof approval.createdAt === 'number' && Number.isFinite(approval.createdAt) && approval.createdAt > 0) {
    return approval.createdAt
  }
  const raw = asRecord(approval.raw)
  if (!raw) return undefined
  return (
    parseTimestampMs(raw['created_at_ms']) ??
    parseTimestampMs(raw['requested_at_ms']) ??
    parseTimestampMs(raw['createdAt']) ??
    parseTimestampMs(raw['created_at']) ??
    parseTimestampMs(raw['timestamp'])
  )
}

export function extractApprovalExpiresAt(approval: Partial<MobileSyncedApproval>): number | undefined {
  if (typeof approval.expiresAt === 'number' && Number.isFinite(approval.expiresAt) && approval.expiresAt > 0) {
    return approval.expiresAt
  }
  const raw = asRecord(approval.raw)
  if (!raw) return undefined
  return parseTimestampMs(raw['expires_at_ms']) ?? parseTimestampMs(raw['expiresAt']) ?? parseTimestampMs(raw['expires_at'])
}

/**
 * Remembers the first time an approval was seen when the upstream platform does
 * not provide a creation timestamp, so elapsed time is stable across polls.
 */
export function createDecisionTimestampTracker() {
  const seen = new Map<string, number>()

  return {
    resolve(key: string, approval: Partial<MobileSyncedApproval>, now: number): number {
      const explicit = extractApprovalCreatedAt(approval)
      if (explicit !== undefined) {
        seen.set(key, explicit)
        return explicit
      }
      const existing = seen.get(key)
      if (existing !== undefined) return existing
      seen.set(key, now)
      return now
    },
    prune(activeKeys: ReadonlySet<string>): void {
      for (const key of seen.keys()) {
        if (!activeKeys.has(key)) seen.delete(key)
      }
    },
    clear(): void {
      seen.clear()
    }
  }
}

export type DecisionTimestampTracker = ReturnType<typeof createDecisionTimestampTracker>

export interface ApprovalDecisionTarget {
  accountId: string
  platformId: PlatformId
  botId?: string
}

function formatDecisionTitle(approval: MuseApproval): string {
  if (approval.hasExplicitTitle || !approval.host) return approval.title
  return `Allow Muse to share information with ${approval.host}?`
}

function allowAlwaysLabelVariant(opts?: {
  scope?: string
  serviceName?: string
  host?: string
  isUpload?: boolean
}): DecisionOptionLabelVariant {
  switch (opts?.scope) {
    case 'connector_all_actions':
      return opts.serviceName ? 'connector_service' : 'connector_all'
    case 'entity':
      return 'item'
    case 'recipient':
      return 'recipient'
    case 'destination':
      return 'destination'
    case 'destination_domain':
      return opts.isUpload ? 'uploads' : 'site'
    default:
      return opts?.host ? (opts.isUpload ? 'uploads' : 'site') : 'always'
  }
}

function buildOptions(
  options: readonly MuseApprovalOption[],
  context?: { serviceName?: string; host?: string; isUpload?: boolean }
): { options: DecisionOption[]; routes: Record<string, DecisionOptionRoute> } {
  const seen = new Set<string>()
  const out: DecisionOption[] = []
  const routes: Record<string, DecisionOptionRoute> = {}
  options.forEach((opt, index) => {
    const id = decisionOptionId(opt.kind, opt.scope, index)
    if (seen.has(id)) return
    seen.add(id)
    out.push({
      id,
      label: opt.label || defaultDecisionOptionLabel(opt.kind, { ...context, scope: opt.scope }),
      style: decisionOptionStyle(opt.kind, out.length)
    })
    const variant = !opt.label && opt.kind === 'allow_always'
      ? allowAlwaysLabelVariant({ ...context, scope: opt.scope })
      : undefined
    routes[id] = {
      decision: opt.kind,
      ...(opt.scope ? { scope: opt.scope } : {}),
      ...(opt.opensUrl ? { opensUrl: opt.opensUrl } : {}),
      ...(variant ? { labelVariant: variant } : {}),
      ...(variant === 'connector_service' && context?.serviceName ? { serviceName: context.serviceName } : {})
    }
  })
  return { options: out, routes }
}

function approvalDecisionStatus(approval: Partial<MobileSyncedApproval>, now: number): DecisionStatus | null {
  if (isResolvedApprovalStatus(approval.status)) return null
  if (isExpiredApprovalStatus(approval.status)) return 'expired'
  const expiresAt = extractApprovalExpiresAt(approval)
  if (expiresAt !== undefined && expiresAt <= now) return 'expired'
  return 'pending'
}

export function mapHermesApprovalToDecision(
  target: ApprovalDecisionTarget,
  approval: MuseApproval | MobileSyncedApproval,
  now = Date.now(),
  tracker?: DecisionTimestampTracker
): DecisionItem | null {
  const status = approvalDecisionStatus(approval, now)
  if (!status) return null
  const key = `hermes:${target.accountId}:${approval.id}`
  const kinds = approval.decisionOptions?.length
    ? approval.decisionOptions
    : (['allow_once', 'allow_session', 'allow_always', 'deny'] as const)
  const { options, routes } = buildOptions(
    kinds.map((kind) => ({ kind })),
    { host: approval.host }
  )
  const createdAt = tracker ? tracker.resolve(key, approval, now) : (extractApprovalCreatedAt(approval) ?? now)
  const expiresAt = extractApprovalExpiresAt(approval)
  const detail = approval.detail ?? approval.reason
  return {
    id: key,
    source: 'hermes',
    ...(target.botId ? { botId: target.botId } : {}),
    accountId: target.accountId,
    platformId: 'hermes',
    approvalId: approval.id,
    title: approval.title,
    ...(detail ? { detail } : {}),
    createdAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    status,
    options,
    optionRoutes: routes
  }
}

export function mapMuseSentinelApprovalToDecision(
  target: ApprovalDecisionTarget,
  approval: MuseApproval | MobileSyncedApproval,
  now = Date.now(),
  tracker?: DecisionTimestampTracker
): DecisionItem | null {
  const status = approvalDecisionStatus(approval, now)
  if (!status) return null
  const key = `muse-sentinel:${target.accountId}:${approval.id}`
  const meta = extractApprovalMetadata(approval as MuseApproval)
  const resolvedOptions: MuseApprovalOption[] = approval.decisionOptionDetails?.length
    ? approval.decisionOptionDetails
    : resolveApprovalOptions(approval as MuseApproval)
  const { options, routes } = buildOptions(resolvedOptions, {
    serviceName: meta.serviceName,
    host: approval.host,
    isUpload: isUploadApproval(approval as MuseApproval)
  })
  const createdAt = tracker ? tracker.resolve(key, approval, now) : (extractApprovalCreatedAt(approval) ?? now)
  const expiresAt = extractApprovalExpiresAt(approval)
  const detail = approval.detail ?? approval.reason
  return {
    id: key,
    source: 'muse-sentinel',
    ...(target.botId ? { botId: target.botId } : {}),
    accountId: target.accountId,
    platformId: 'meta-muse',
    approvalId: approval.id,
    title: formatDecisionTitle(approval as MuseApproval),
    ...(detail ? { detail } : {}),
    createdAt,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    status,
    options,
    optionRoutes: routes
  }
}

export function mapApprovalToDecision(
  target: ApprovalDecisionTarget,
  approval: MuseApproval | MobileSyncedApproval,
  now = Date.now(),
  tracker?: DecisionTimestampTracker
): DecisionItem | null {
  if (target.platformId === 'hermes') return mapHermesApprovalToDecision(target, approval, now, tracker)
  if (target.platformId === 'meta-muse') return mapMuseSentinelApprovalToDecision(target, approval, now, tracker)
  return null
}

/**
 * Maps pending account approvals from approval-capable platforms into sorted
 * `DecisionItem`s (pending first, oldest waiting first, expired last).
 */
export function collectApprovalDecisions(
  byAccount: Record<string, readonly (MuseApproval | MobileSyncedApproval)[]>,
  targets: readonly ApprovalDecisionTarget[],
  now = Date.now(),
  tracker?: DecisionTimestampTracker
): DecisionItem[] {
  const out: DecisionItem[] = []
  const seen = new Set<string>()
  const activeKeys = new Set<string>()
  for (const target of targets) {
    const list = byAccount[target.accountId]
    if (!list) continue
    for (const approval of list) {
      const dedupKey = `${target.accountId}:${approval.id}`
      if (seen.has(dedupKey)) continue
      seen.add(dedupKey)
      const mapped = mapApprovalToDecision(target, approval, now, tracker)
      if (!mapped) continue
      activeKeys.add(mapped.id)
      out.push(mapped)
    }
  }
  tracker?.prune(activeKeys)
  return sortDecisions(out)
}

export function sortDecisions(items: readonly DecisionItem[]): DecisionItem[] {
  const rank = (status: DecisionStatus) => (status === 'pending' ? 0 : status === 'expired' ? 1 : 2)
  return [...items].sort(
    (a, b) => rank(a.status) - rank(b.status) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  )
}

/** Enriches an approval for `decisions-v1` mobile clients (stripped for legacy clients). */
export function toMobileSyncedApproval(
  approval: MuseApproval | MobileSyncedApproval,
  createdAt?: number
): MobileSyncedApproval {
  const expiresAt = extractApprovalExpiresAt(approval)
  const detailOptions: MobileApprovalOptionDetailView[] | undefined = approval.decisionOptionDetails?.map((opt) => ({
    kind: opt.kind,
    ...(opt.label ? { label: opt.label } : {}),
    ...(opt.labelKind ? { labelKind: opt.labelKind } : {}),
    ...(opt.scope ? { scope: opt.scope } : {}),
    ...(opt.opensUrl ? { opensUrl: opt.opensUrl } : {})
  }))
  return {
    id: approval.id,
    status: approval.status,
    title: approval.title,
    ...(approval.detail !== undefined ? { detail: approval.detail } : {}),
    ...(approval.approvalType !== undefined ? { approvalType: approval.approvalType } : {}),
    ...(approval.host !== undefined ? { host: approval.host } : {}),
    ...(approval.decisionOptions !== undefined ? { decisionOptions: approval.decisionOptions } : {}),
    ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
    ...(approval.raw !== undefined ? { raw: approval.raw } : {}),
    ...(approval.hasExplicitTitle !== undefined ? { hasExplicitTitle: approval.hasExplicitTitle } : {}),
    ...(detailOptions?.length ? { decisionOptionDetails: detailOptions } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {})
  }
}

export function toMobileSyncedDecision(item: DecisionItem): MobileSyncedDecision {
  const options: MobileSyncedDecisionOption[] = item.options.map((opt) => {
    const route = item.optionRoutes?.[opt.id]
    return {
      id: opt.id,
      label: opt.label,
      ...(opt.style ? { style: opt.style } : {}),
      ...(route?.decision ? { decision: route.decision } : {}),
      ...(route?.scope ? { scope: route.scope } : {}),
      ...(route?.opensUrl ? { opensUrl: route.opensUrl } : {}),
      ...(route?.labelVariant ? { labelVariant: route.labelVariant } : {}),
      ...(route?.serviceName ? { serviceName: route.serviceName } : {})
    }
  })
  return {
    id: item.id,
    source: item.source,
    ...(item.botId ? { botId: item.botId } : {}),
    ...(item.roomId ? { roomId: item.roomId } : {}),
    accountId: item.accountId,
    platformId: item.platformId as MobilePlatformId,
    ...(item.approvalId ? { approvalId: item.approvalId } : {}),
    title: item.title,
    ...(item.detail ? { detail: item.detail } : {}),
    createdAt: item.createdAt,
    ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
    status: item.status,
    ...(item.resolvedOptionId ? { resolvedOptionId: item.resolvedOptionId } : {}),
    options
  }
}

export function fromMobileSyncedDecision(item: MobileSyncedDecision): DecisionItem {
  const optionRoutes: Record<string, DecisionOptionRoute> = {}
  for (const opt of item.options) {
    optionRoutes[opt.id] = {
      decision: opt.decision ?? opt.id,
      ...(opt.scope ? { scope: opt.scope } : {}),
      ...(opt.opensUrl ? { opensUrl: opt.opensUrl } : {}),
      ...(opt.labelVariant ? { labelVariant: opt.labelVariant as DecisionOptionLabelVariant } : {}),
      ...(opt.serviceName ? { serviceName: opt.serviceName } : {})
    }
  }
  return {
    id: item.id,
    source: item.source,
    ...(item.botId ? { botId: item.botId } : {}),
    ...(item.roomId ? { roomId: item.roomId } : {}),
    accountId: item.accountId,
    platformId: item.platformId,
    ...(item.approvalId ? { approvalId: item.approvalId } : {}),
    title: item.title,
    ...(item.detail ? { detail: item.detail } : {}),
    createdAt: item.createdAt,
    ...(item.expiresAt !== undefined ? { expiresAt: item.expiresAt } : {}),
    status: item.status,
    ...(item.resolvedOptionId ? { resolvedOptionId: item.resolvedOptionId } : {}),
    options: item.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      ...(opt.style ? { style: opt.style } : {})
    })),
    optionRoutes
  }
}

type ApprovalCapableAdapter = Pick<PlatformAdapter, 'listApprovals' | 'decideApproval'>

export function createAdapterApprovalDecisionSource(
  getAdapter: (platformId: PlatformId) => ApprovalCapableAdapter | undefined,
  onResolved?: (accountId: string, approvalId: string) => void
): DecisionSource {
  return {
    id: 'adapter-approvals',
    kind: 'hermes',
    matches: (item) => (item.source === 'hermes' || item.source === 'muse-sentinel') && Boolean(item.approvalId),
    async decide(item, optionId) {
      if (!item.approvalId) {
        return { ok: false, code: 'unknown_decision', message: 'Approval ID is missing' }
      }
      const route = item.optionRoutes?.[optionId]
      if (!route) {
        return { ok: false, code: 'invalid_option', message: 'Option is not valid for this decision' }
      }
      const adapter = getAdapter(item.platformId)
      if (!adapter?.decideApproval) {
        return { ok: false, code: 'unavailable', message: 'This bot platform cannot resolve approvals right now' }
      }
      try {
        await adapter.decideApproval(item.accountId, item.approvalId, route.decision, {
          ...(route.scope ? { scope: route.scope } : {}),
          ...(route.opensUrl ? { opensUrl: route.opensUrl } : {})
        })
        onResolved?.(item.accountId, item.approvalId)
        return { ok: true, status: 'resolved', optionId }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const meta = error && typeof error === 'object'
          ? (error as { status?: unknown; upstreamCode?: unknown; code?: unknown })
          : undefined
        const status = typeof meta?.status === 'number' ? meta.status : undefined
        const upstreamCode =
          typeof meta?.upstreamCode === 'string'
            ? meta.upstreamCode
            : typeof meta?.code === 'string' && meta.code.includes('_')
              ? meta.code
              : undefined
        const code =
          upstreamCode === 'approval_in_progress' ||
          status === 409 ||
          /approval_in_progress|already|resolved|正在处理/i.test(message)
            ? 'already_resolved'
            : status === 410 || /expired|timed.?out/i.test(message)
              ? 'decision_expired'
              : 'failed'
        return { ok: false, code, message }
      }
    }
  }
}

export function createDecisionSourceRegistry(initial: readonly DecisionSource[] = []): DecisionSourceRegistry {
  const sources: DecisionSource[] = [...initial]
  return {
    register(source) {
      const existing = sources.findIndex((candidate) => candidate.id === source.id)
      if (existing >= 0) sources[existing] = source
      else sources.push(source)
      return () => {
        const index = sources.indexOf(source)
        if (index >= 0) sources.splice(index, 1)
      }
    },
    listSources() {
      return sources
    },
    async list() {
      const lists = await Promise.all(
        sources.map(async (source) => {
          try {
            return (await source.list?.()) ?? []
          } catch {
            return []
          }
        })
      )
      const byId = new Map<string, DecisionItem>()
      for (const item of lists.flat()) {
        if (!byId.has(item.id)) byId.set(item.id, item)
      }
      return sortDecisions([...byId.values()])
    },
    sourceFor(item) {
      return sources.find((source) => source.matches(item))
    },
    async decide(item, optionId, now = Date.now()) {
      if (isDecisionExpired(item, now)) {
        return { ok: false, code: 'decision_expired', message: 'This decision has expired' }
      }
      if (item.status === 'resolved') {
        return item.resolvedOptionId === optionId
          ? { ok: true, status: 'resolved', optionId, alreadyResolved: true }
          : { ok: false, code: 'already_resolved', message: 'This decision was already resolved' }
      }
      if (!item.options.some((opt) => opt.id === optionId)) {
        return { ok: false, code: 'invalid_option', message: 'Option is not valid for this decision' }
      }
      const source = sources.find((candidate) => candidate.matches(item))
      if (!source) {
        return { ok: false, code: 'unavailable', message: 'No decision handler is registered for this item' }
      }
      return source.decide(item, optionId)
    }
  }
}

export function findDecisionForCommand(
  decisions: readonly DecisionItem[],
  command: Pick<MobileDecisionDecideCommand, 'decisionId' | 'accountId' | 'approvalId'>
): DecisionItem | undefined {
  const direct = decisions.find((item) => item.id === command.decisionId)
  if (direct) return direct
  if (command.approvalId) {
    return decisions.find(
      (item) => item.accountId === command.accountId && item.approvalId === command.approvalId
    )
  }
  return undefined
}

export function toMobileDecisionDecideResult(
  decisionId: string,
  outcome: DecisionDecideOutcome
): MobileDecisionDecideResult {
  if (outcome.ok) {
    return {
      ok: true,
      decisionId,
      optionId: outcome.optionId,
      status: 'resolved',
      ...(outcome.alreadyResolved ? { alreadyResolved: true } : {})
    }
  }
  const status =
    outcome.code === 'invalid_option'
      ? 400
      : outcome.code === 'unknown_decision'
        ? 404
        : outcome.code === 'already_resolved'
          ? 409
          : outcome.code === 'decision_expired'
            ? 410
            : 503
  return { ok: false, status, code: outcome.code, message: outcome.message }
}

// ---------------- Pure inbox state (optimistic pending, double-click guard, feedback) ----------------

export type DecisionFeedbackKind = 'resolved' | 'already_resolved' | 'expired' | 'error'

export interface DecisionFeedback {
  kind: DecisionFeedbackKind
  optionId?: string
  optionLabel?: string
  title?: string
  source?: DecisionSourceKind
  botId?: string
  roomId?: string
  accountId?: string
  platformId?: PlatformId
  message?: string
  at: number
}

export interface DecisionInboxState {
  pendingById: Readonly<Record<string, { optionId: string; startedAt: number }>>
  feedbackById: Readonly<Record<string, DecisionFeedback>>
}

export const EMPTY_DECISION_INBOX_STATE: DecisionInboxState = {
  pendingById: {},
  feedbackById: {}
}

export type DecisionInboxAction =
  | { type: 'begin'; id: string; optionId: string; at: number }
  | { type: 'settle'; id: string; item?: DecisionItem; outcome: DecisionDecideOutcome; at: number }
  | { type: 'dismissFeedback'; id: string }
  | { type: 'prune'; at: number }

export function canBeginDecision(
  state: DecisionInboxState,
  item: Pick<DecisionItem, 'id' | 'status' | 'expiresAt'>,
  now: number
): boolean {
  return !state.pendingById[item.id] && item.status === 'pending' && !isDecisionExpired(item, now)
}

export function reduceDecisionInboxState(state: DecisionInboxState, action: DecisionInboxAction): DecisionInboxState {
  switch (action.type) {
    case 'begin': {
      if (state.pendingById[action.id]) return state
      const { [action.id]: _cleared, ...restFeedback } = state.feedbackById
      return {
        pendingById: { ...state.pendingById, [action.id]: { optionId: action.optionId, startedAt: action.at } },
        feedbackById: restFeedback
      }
    }
    case 'settle': {
      if (!state.pendingById[action.id]) return state
      const { [action.id]: _removed, ...restPending } = state.pendingById
      const outcomeOptionId = action.outcome.ok ? action.outcome.optionId : undefined
      const chosenOption = action.item?.options.find((opt) => opt.id === outcomeOptionId)
      const itemMeta = action.item
        ? {
            title: action.item.title,
            source: action.item.source,
            ...(action.item.botId ? { botId: action.item.botId } : {}),
            ...(action.item.roomId ? { roomId: action.item.roomId } : {}),
            accountId: action.item.accountId,
            platformId: action.item.platformId
          }
        : {}
      const feedback: DecisionFeedback = action.outcome.ok
        ? {
            kind: action.outcome.alreadyResolved ? 'already_resolved' : 'resolved',
            optionId: action.outcome.optionId,
            ...(chosenOption ? { optionLabel: chosenOption.label } : {}),
            ...itemMeta,
            at: action.at
          }
        : action.outcome.code === 'decision_expired'
          ? { kind: 'expired', ...itemMeta, message: action.outcome.message, at: action.at }
          : action.outcome.code === 'already_resolved' || action.outcome.code === 'unknown_decision'
            ? { kind: 'already_resolved', ...itemMeta, message: action.outcome.message, at: action.at }
            : { kind: 'error', ...itemMeta, message: action.outcome.message, at: action.at }
      return {
        pendingById: restPending,
        feedbackById: { ...state.feedbackById, [action.id]: feedback }
      }
    }
    case 'dismissFeedback': {
      if (!state.feedbackById[action.id]) return state
      const { [action.id]: _removed, ...rest } = state.feedbackById
      return { ...state, feedbackById: rest }
    }
    case 'prune': {
      let changed = false
      const nextFeedback: Record<string, DecisionFeedback> = {}
      for (const [id, fb] of Object.entries(state.feedbackById)) {
        const ttl =
          fb.kind === 'resolved' || fb.kind === 'already_resolved'
            ? DECISION_RESOLVED_FEEDBACK_MS
            : fb.kind === 'expired'
              ? DECISION_EXPIRED_FEEDBACK_MS
              : Number.POSITIVE_INFINITY
        if (action.at - fb.at >= ttl) {
          changed = true
          continue
        }
        nextFeedback[id] = fb
      }
      return changed ? { ...state, feedbackById: nextFeedback } : state
    }
  }
}

export interface DecisionInboxViewRow {
  item: DecisionItem
  effectiveStatus: DecisionStatus | 'submitting'
  pendingOptionId?: string
  feedback?: DecisionFeedback
  disabled: boolean
}

/**
 * Overlays optimistic in-flight submissions and settled feedback onto the live
 * decision list so resolved/expired cards give immediate feedback before
 * disappearing from the queue.
 */
export function buildDecisionInboxRows(
  items: readonly DecisionItem[],
  state: DecisionInboxState,
  now: number
): DecisionInboxViewRow[] {
  const byId = new Map(items.map((item) => [item.id, item]))
  const rows: DecisionInboxViewRow[] = []

  for (const item of items) {
    const pending = state.pendingById[item.id]
    const feedback = state.feedbackById[item.id]
    const expired = isDecisionExpired(item, now)
    const baseStatus: DecisionStatus = expired && item.status === 'pending' ? 'expired' : item.status
    if (pending && baseStatus === 'pending') {
      rows.push({ item, effectiveStatus: 'submitting', pendingOptionId: pending.optionId, disabled: true })
      continue
    }
    const freshFeedback =
      feedback &&
      (feedback.kind === 'error' ||
        now - feedback.at <
          (feedback.kind === 'expired' ? DECISION_EXPIRED_FEEDBACK_MS : DECISION_RESOLVED_FEEDBACK_MS))
        ? feedback
        : undefined
    if (freshFeedback && (freshFeedback.kind === 'resolved' || freshFeedback.kind === 'already_resolved')) {
      rows.push({ item, effectiveStatus: 'resolved', feedback: freshFeedback, disabled: true })
      continue
    }
    if (freshFeedback?.kind === 'expired' || baseStatus === 'expired') {
      rows.push({ item, effectiveStatus: 'expired', ...(freshFeedback ? { feedback: freshFeedback } : {}), disabled: true })
      continue
    }
    rows.push({
      item: { ...item, status: baseStatus },
      effectiveStatus: baseStatus,
      ...(freshFeedback ? { feedback: freshFeedback } : {}),
      disabled: baseStatus !== 'pending'
    })
  }

  for (const [id, feedback] of Object.entries(state.feedbackById)) {
    if (byId.has(id)) continue
    if (feedback.kind === 'resolved' || feedback.kind === 'already_resolved') {
      const ttl = DECISION_RESOLVED_FEEDBACK_MS
      if (now - feedback.at < ttl) {
        rows.push({
          item: {
            id,
            source: feedback.source ?? 'internal',
            ...(feedback.botId ? { botId: feedback.botId } : {}),
            ...(feedback.roomId ? { roomId: feedback.roomId } : {}),
            accountId: feedback.accountId ?? '',
            platformId: feedback.platformId ?? 'hermes',
            title: feedback.title ?? id,
            createdAt: feedback.at,
            status: 'resolved',
            options: [],
            ...(feedback.optionId ? { resolvedOptionId: feedback.optionId } : {})
          },
          effectiveStatus: 'resolved',
          feedback,
          disabled: true
        })
      }
    }
  }

  return rows
}
