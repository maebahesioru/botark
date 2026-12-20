/**
 * Muse Usage / quota via Next.js Server Action (HTTPS + hatch_* cookies).
 * Not Noise RPC. Never logs cookies or tokens.
 */
import type { MuseQuotaErrorCode } from '@shared/ipc'
import type { FetchFn } from './controlPlane'

const ORIGIN = 'https://muse.ai'

/** Known id from docs/museai/QUOTA.md — may change on deploy; we rediscover. */
const FALLBACK_ACTION_ID = '409b972cbb33d3e372f4ca9d3c8332677217064f62'
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const DISCOVERY_BUDGET_MS = 12_000
const TOTAL_QUOTA_BUDGET_MS = 20_000
const MAX_PROBE_CANDIDATES = 16

export interface MuseQuotaTier {
  tierId: string
  name: string
  tierCode: string
  isPaid: boolean
  rank: number
}

export interface MuseQuotaUsage {
  state: string
  percentUsed: number
  resetsAt: number | null
  quotaStatus: string
}

export interface MuseSubscription {
  tier: MuseQuotaTier
  usage: MuseQuotaUsage
  statusSubtitle: string | null
  usageRowLabel: string | null
  usageRowValueLabel: string | null
  usageRowFooter: string | null
  billingSubtitle: string | null
  topupBalance: number | null
  topupTotal: number | null
  topupRowLabel: string | null
  topupRowValueLabel: string | null
  topupEligible: boolean | null
  entryPointCtaLabel: string | null
}

export interface MuseQuotaSnapshot {
  fetchedAt: number
  stale: boolean
  success: boolean
  subscription: MuseSubscription | null
  error?: string
  errorCode?: MuseQuotaErrorCode
  errorStatus?: number
}

export class MuseQuotaError extends Error {
  constructor(
    message: string,
    readonly code: MuseQuotaErrorCode = 'http',
    readonly status?: number
  ) {
    super(message)
    this.name = 'MuseQuotaError'
  }
}

export function sanitizeMuseQuotaErrorText(raw: string): string {
  return raw
    .replace(/\b(hatch_sess|hatch_gw|hatch_vml|ecto_[a-z0-9_]+|authorization|cookie)=?[^;\s]*/gi, '$1=[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

type ActionCacheKey = object | string
const MAX_CACHED_ACTION_IDS = 256
const accountActionIds = new Map<string, string>()
const deploymentActionIds = new WeakMap<object, string>()

function actionCache(key: ActionCacheKey) {
  if (typeof key === 'string') {
    return {
      read: () => accountActionIds.get(key),
      write: (id: string) => {
        accountActionIds.delete(key)
        accountActionIds.set(key, id)
        if (accountActionIds.size > MAX_CACHED_ACTION_IDS) {
          accountActionIds.delete(accountActionIds.keys().next().value!)
        }
      },
      evict: (id: string) => {
        if (accountActionIds.get(key) === id) accountActionIds.delete(key)
      }
    }
  }
  return {
    read: () => deploymentActionIds.get(key),
    write: (id: string) => deploymentActionIds.set(key, id),
    evict: () => deploymentActionIds.delete(key)
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : null
  if (typeof v === 'string') {
    const cleaned = (v.startsWith('$n') ? v.slice(2) : v).trim()
    if (!cleaned || !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(cleaned)) return null
    const parsed = Number(cleaned)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function bool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v
  if (v === 'true' || v === 1 || v === '1') return true
  if (v === 'false' || v === 0 || v === '0') return false
  return null
}

/** Normalize Muse reset timestamps to Unix seconds (accepts seconds, ms, ISO dates, or `$D` flight dates). */
function normalizeResetSeconds(v: unknown): number | null {
  if (typeof v === 'string') {
    const raw = (v.startsWith('$D') ? v.slice(2) : v).trim()
    if (!raw) return null
    const asNum = num(raw)
    if (asNum !== null) return normalizeResetSeconds(asNum)
    const parsed = Date.parse(raw)
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : null
  }
  const asNum = num(v)
  if (asNum === null || asNum <= 0) return null
  return Math.round(asNum >= 100_000_000_000 ? asNum / 1000 : asNum)
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function isUsableSubscription(sub: MuseSubscription | null): sub is MuseSubscription {
  return Boolean(
    sub &&
      (sub.tier.tierId ||
        sub.tier.tierCode ||
        (sub.tier.name && sub.tier.name !== 'Muse') ||
        sub.usage.state !== 'UNKNOWN')
  )
}

function findSubscriptionHolder(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 5 || value == null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findSubscriptionHolder(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  const record = value as Record<string, unknown>
  const directSub = obj(record['subscription'])
  if (Object.keys(directSub).length > 0) return record
  if (looksLikeSubscriptionRecord(record)) return { subscription: record }
  for (const key of ['result', 'value', 'return', 'data', 'payload']) {
    const hit = findSubscriptionHolder(record[key], depth + 1)
    if (hit) return hit
  }
  return null
}

function looksLikeSubscriptionRecord(record: Record<string, unknown>): boolean {
  const usage = obj(record['usage'] ?? record['quota'])
  if (!Object.keys(usage).length) return false
  const hasTier = typeof record['tier'] === 'string' || Object.keys(obj(record['tier'])).length > 0 ||
    typeof record['plan'] === 'string' || Object.keys(obj(record['plan'])).length > 0
  const hasUsageSignal = [
    'state', 'percentUsed', 'percent_used', 'usagePercent', 'usage_percent', 'usedPercent',
    'remaining', 'percentRemaining', 'remainingRatio', 'unlimited', 'isUnlimited', 'quotaStatus'
  ].some((k) => usage[k] !== undefined && usage[k] !== null)
  return hasTier || hasUsageSignal
}

interface FlightRow {
  id: string
  raw: string
  parsed?: unknown
}

function parseFlightRows(text: string): FlightRow[] {
  const rows: FlightRow[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^([0-9a-z]+):([\s\S]*)$/i.exec(line)
    const id = match ? match[1]!.toLowerCase() : `__line_${rows.length}`
    let payload = match ? match[2]!.trim() : line
    // React Flight large-text rows: `<id>:T<byteLengthHex>,<json>`
    const textRow = /^T[0-9a-f]+,([\s\S]*)$/i.exec(payload)
    if (textRow) payload = textRow[1]!
    const row: FlightRow = { id, raw: payload }
    try {
      row.parsed = JSON.parse(payload) as unknown
    } catch {
      /* non-JSON flight row (e.g. debug/stack frame) */
    }
    rows.push(row)
  }
  return rows
}

const FLIGHT_REF_RE = /^\$[@L]?([0-9a-z]+)(?::([\w$.[\]-]+))?$/i

function resolveFlightRefs(
  value: unknown,
  rowMap: ReadonlyMap<string, FlightRow>,
  seen: Set<string>,
  depth = 0
): unknown {
  if (depth > 10 || value == null) return value
  if (typeof value === 'string') {
    if (value === '$undefined') return undefined
    if (value.startsWith('$n')) return num(value) ?? value
    const ref = FLIGHT_REF_RE.exec(value)
    if (!ref) return value
    const id = ref[1]!.toLowerCase()
    if (seen.has(id)) return undefined
    const target = rowMap.get(id)
    if (!target || target.parsed === undefined) return value
    const nextSeen = new Set(seen)
    nextSeen.add(id)
    let resolved = resolveFlightRefs(target.parsed, rowMap, nextSeen, depth + 1)
    if (ref[2]) {
      for (const segment of ref[2].replace(/\[(\d+)\]/g, '.$1').split('.')) {
        if (!segment || resolved == null || typeof resolved !== 'object') {
          resolved = undefined
          break
        }
        resolved = (resolved as Record<string, unknown>)[segment]
      }
    }
    return resolved
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveFlightRefs(item, rowMap, seen, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      const resolved = resolveFlightRefs(item, rowMap, seen, depth + 1)
      if (resolved !== undefined) out[key] = resolved
    }
    return out
  }
  return value
}

function isAuthFailureMessage(text: string): boolean {
  return /authentication required|not signed in|sign in to|hatchAdmissionInvalidated|signed[_ -]?out|unauthoriz|session expired/i.test(text)
}

/** Parse Next Server Action `text/x-component` multi-line body for subscription JSON. */
export function parseSubscriptionActionBody(text: string): { success: boolean; subscription: MuseSubscription | null } {
  const rows = parseFlightRows(text)
  let found: Record<string, unknown> | null = null
  for (const row of rows) {
    if (row.parsed !== undefined) {
      found = findSubscriptionHolder(row.parsed)
      if (found) break
    }
  }
  if (!found && rows.some((r) => r.parsed !== undefined)) {
    const rowMap = new Map(rows.map((r) => [r.id, r]))
    for (const row of rows) {
      if (row.parsed === undefined) continue
      const resolved = resolveFlightRefs(row.parsed, rowMap, new Set([row.id]))
      found = findSubscriptionHolder(resolved)
      if (found) break
    }
  }
  let serverFailure: string | null = null
  if (!found) {
    for (const row of rows) {
      const record = obj(row.parsed)
      if (record['success'] === false) {
        serverFailure = str(record['error'] || record['message'] || record['detail']) || 'unknown error'
        break
      }
    }
  }
  if (!found) {
    if (serverFailure) {
      if (isAuthFailureMessage(serverFailure)) {
        throw new MuseQuotaError('quota: not signed in (401)', 'signed_out', 401)
      }
      throw new MuseQuotaError(`quota: server rejected (${sanitizeMuseQuotaErrorText(serverFailure)})`, 'http')
    }
    throw new MuseQuotaError('subscription action: no subscription JSON in response', 'parse')
  }
  const sub = normalizeSubscription(found['subscription'])
  if (!sub || !isUsableSubscription(sub)) {
    throw new MuseQuotaError('subscription action: empty subscription payload', 'parse')
  }
  return { success: found['success'] !== false, subscription: sub }
}

function extractPercentUsed(usage: Record<string, unknown>): { percentUsed: number; metered: boolean } {
  const direct = num(
    usage['percentUsed'] ??
      usage['percent_used'] ??
      usage['usagePercent'] ??
      usage['usage_percent'] ??
      usage['usedPercent'] ??
      usage['used_percent']
  )
  if (direct !== null) return { percentUsed: direct, metered: true }

  const fraction = num(usage['usageFraction'] ?? usage['usage_fraction'] ?? usage['usedFraction'] ?? usage['used_fraction'])
  if (fraction !== null) return { percentUsed: fraction * 100, metered: true }

  const used = num(usage['used'] ?? usage['usedTokens'] ?? usage['used_tokens'])
  const limit = num(usage['limit'] ?? usage['total'] ?? usage['quota'] ?? usage['allowance'])
  if (used !== null && limit !== null && limit > 0) return { percentUsed: (used / limit) * 100, metered: true }

  const remainingPct = num(
    usage['percentRemaining'] ??
      usage['percent_remaining'] ??
      usage['remainingPercent'] ??
      usage['remaining_percent']
  )
  if (remainingPct !== null) return { percentUsed: 100 - remainingPct, metered: true }

  const remainingRatio = num(
    usage['remainingRatio'] ?? usage['remaining_ratio'] ?? usage['remainingFraction'] ?? usage['remaining_fraction']
  )
  if (remainingRatio !== null) return { percentUsed: 100 - remainingRatio * 100, metered: true }

  const remaining = num(usage['remaining'])
  if (remaining !== null) {
    if (limit !== null && limit > 0) return { percentUsed: ((limit - remaining) / limit) * 100, metered: true }
    if (remaining > 0 && remaining < 1) return { percentUsed: 100 - remaining * 100, metered: true }
    if (remaining >= 0 && remaining <= 100) return { percentUsed: 100 - remaining, metered: true }
  }

  return { percentUsed: 0, metered: false }
}

export function normalizeSubscription(raw: unknown): MuseSubscription | null {
  const s = obj(raw)
  if (!Object.keys(s).length) return null
  const rawTier = s['tier'] ?? s['plan']
  const tier = typeof rawTier === 'string' ? { tierId: rawTier, name: rawTier } : obj(rawTier)
  const usage = obj(s['usage'] ?? s['quota'])
  const unlimited = bool(usage['unlimited'] ?? usage['isUnlimited'] ?? usage['is_unlimited'] ?? s['unlimited']) === true
  const rawState = str(usage['state'] || usage['type']).toUpperCase()
  const { percentUsed, metered } = extractPercentUsed(usage)
  const state = unlimited || rawState === 'UNLIMITED'
    ? 'UNLIMITED'
    : metered
      ? 'METERED'
      : 'UNKNOWN'
  const resetsAt = normalizeResetSeconds(
    usage['resetsAt'] ??
      usage['resets_at'] ??
      usage['resetAt'] ??
      usage['reset_at'] ??
      usage['resetTime'] ??
      usage['reset_time'] ??
      usage['periodEnd'] ??
      usage['period_end'] ??
      usage['currentPeriodEnd'] ??
      usage['current_period_end'] ??
      s['resetsAt'] ??
      s['resetAt']
  )
  return {
    tier: {
      tierId: str(tier['tierId'] || tier['tier_id'] || tier['id']),
      name: str(tier['name'] || tier['displayName'] || tier['display_name'] || tier['label']) || 'Muse',
      tierCode: str(tier['tierCode'] || tier['tier_code'] || tier['code']),
      isPaid: bool(tier['isPaid'] ?? tier['is_paid'] ?? tier['paid']) === true,
      rank: num(tier['rank']) ?? 0
    },
    usage: {
      state,
      percentUsed: Math.max(0, Math.min(100, Math.round(percentUsed))),
      resetsAt,
      quotaStatus: str(usage['quotaStatus'] || usage['quota_status'] || usage['status'])
    },
    statusSubtitle: str(s['statusSubtitle'] || s['status_subtitle']) || null,
    usageRowLabel: str(s['usageRowLabel'] || s['usage_row_label']) || null,
    usageRowValueLabel: str(s['usageRowValueLabel'] || s['usage_row_value_label']) || null,
    usageRowFooter: str(s['usageRowFooter'] || s['usage_row_footer']) || null,
    billingSubtitle: str(s['billingSubtitle'] || s['billing_subtitle']) || null,
    topupBalance: num(s['topupBalance'] ?? s['topup_balance']),
    topupTotal: num(s['topupTotal'] ?? s['topup_total']),
    topupRowLabel: str(s['topupRowLabel'] || s['topup_row_label']) || null,
    topupRowValueLabel: str(s['topupRowValueLabel'] || s['topup_row_value_label']) || null,
    topupEligible: bool(s['topupEligible'] ?? s['topup_eligible']),
    entryPointCtaLabel: str(s['entryPointCtaLabel'] || s['entry_point_cta_label']) || 'Upgrade'
  }
}

const ACTION_NAME_PATTERN =
  '(?:(?:fetch|get|load|read|query)(?:Account|Billing|Plan|User|Viewer)?(?:Subscription|Usage|Quota)(?:Summary|Status|Details|Info)?Action|fetchSubscription|getSubscription)'
const CANONICAL_ACTION_NAME_PATTERN =
  '(?:fetchSubscriptionAction|getSubscriptionAction|fetchUsageAction|getUsageAction)'
const HEX_ID_PATTERN = '(?<![0-9a-fA-F])[0-9a-f]{32,64}(?![0-9a-fA-F])'
const ACTION_ARG_PATTERN = '(?:[0-9a-f]{32,64}(?![0-9a-fA-F])|[A-Za-z0-9_-]{16,128})'
const EXACT_ACTION_RE = new RegExp(
  `(?:createServerReference|registerServerReference|\\.\\w+)\\)?\\(\\s*["'](${ACTION_ARG_PATTERN})["'][\\s\\S]{0,320}?["']${ACTION_NAME_PATTERN}["']|["']${ACTION_NAME_PATTERN}["'][\\s\\S]{0,320}?(?:createServerReference|registerServerReference|\\.\\w+)\\)?\\(\\s*["'](${ACTION_ARG_PATTERN})["']`,
  'gi'
)
const CANONICAL_EXACT_ACTION_RE = new RegExp(
  `(?:createServerReference|registerServerReference|\\.\\w+)\\)?\\(\\s*["'](?:${ACTION_ARG_PATTERN})["'][\\s\\S]{0,320}?["']${CANONICAL_ACTION_NAME_PATTERN}["']|["']${CANONICAL_ACTION_NAME_PATTERN}["'][\\s\\S]{0,320}?(?:createServerReference|registerServerReference|\\.\\w+)\\)?\\(\\s*["'](?:${ACTION_ARG_PATTERN})["']`,
  'i'
)
const ACTION_ID_GLOBAL_RE = /\$ACTION_ID_([A-Za-z0-9_-]{16,128})/g
const LOOSE_FORWARD = new RegExp(`["']${ACTION_NAME_PATTERN}["'][\\s\\S]{0,200}?(${HEX_ID_PATTERN})`, 'gi')
const LOOSE_REVERSE = new RegExp(`(${HEX_ID_PATTERN})[\\s\\S]{0,200}?["']${ACTION_NAME_PATTERN}["']`, 'gi')
const SUBSCRIPTION_HINT_RE =
  /SubscriptionAction|UsageAction|QuotaAction|fetchSubscription|getSubscription|percentUsed|usagePercent|topupBalance|quotaStatus|settings_usage|settings\.subscription|subscription\.usage/i

const DISCOVERY_CHUNK_LIMIT = 320
const DISCOVERY_CONCURRENCY = 8
const DISCOVERY_PAGE_PATHS = [
  '/settings',
  '/',
  '/settings/usage',
  '/settings/billing',
  '/settings/subscription',
  '/account',
  '/usage',
  '/aymh',
  '/chat'
] as const

function normalizeActionId(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const cleaned = raw.trim().replace(/^\$ACTION_ID_/, '')
  return cleaned || undefined
}

function extractActionIdCandidatesByTier(source: string): { exact: string[]; loose: string[]; canonical: boolean } {
  const exact: string[] = []
  const loose: string[] = []
  const pushUnique = (list: string[], id: string | undefined) => {
    const normalized = normalizeActionId(id)
    if (normalized && !list.includes(normalized)) list.push(normalized)
  }
  for (const m of source.matchAll(EXACT_ACTION_RE)) pushUnique(exact, m[1] ?? m[2])
  for (const m of source.matchAll(ACTION_ID_GLOBAL_RE)) pushUnique(exact, m[1])
  for (const m of source.matchAll(LOOSE_FORWARD)) pushUnique(loose, m[1])
  for (const m of source.matchAll(LOOSE_REVERSE)) pushUnique(loose, m[1])
  const exactSet = new Set(exact)
  return {
    exact,
    loose: loose.filter((id) => !exactSet.has(id)),
    canonical: CANONICAL_EXACT_ACTION_RE.test(source)
  }
}

export function extractActionIdCandidatesFromSource(source: string): string[] {
  const { exact, loose } = extractActionIdCandidatesByTier(source)
  return [...exact, ...loose]
}

export function extractActionIdFromSource(source: string): string | null {
  return extractActionIdCandidatesFromSource(source)[0] ?? null
}

function extractDeploymentId(html: string): string | undefined {
  const match = /\bdata-dpl-id=["'](dpl_[A-Za-z0-9_-]+)["']/.exec(html)
  return match?.[1]
}

/** Decode `self.__next_f.push([1,"..."])` (and `(self.__next_f=self.__next_f||[]).push`) flight strings losslessly. */
export function decodeNextFlightPayload(html: string): string {
  const chunks: string[] = []
  const re = /__next_f(?:\s*=\s*self\.__next_f\s*\|\|\s*\[\])?\)?\.push\(\s*\[\s*1\s*,\s*("(?:\\[\s\S]|[^"\\])*")\s*\]\s*\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    try {
      const decoded = JSON.parse(match[1]!) as unknown
      if (typeof decoded === 'string') chunks.push(decoded)
    } catch {
      /* skip malformed flight chunk */
    }
  }
  return chunks.join('')
}

function extractBalancedJsonObject(text: string, braceStart: number, maxLen = 32_768): string | null {
  if (text[braceStart] !== '{') return null
  let depth = 0
  let inStr = false
  let escaped = false
  const end = Math.min(text.length, braceStart + maxLen)
  for (let i = braceStart; i < end; i++) {
    const ch = text[i]!
    if (inStr) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(braceStart, i + 1)
    }
  }
  return null
}

/** Extract an embedded subscription object directly from HTML / Next.js RSC flight chunks if present. */
export function extractSubscriptionFromHtml(html: string): MuseSubscription | null {
  const tryScan = (source: string): MuseSubscription | null => {
    const re = /"subscription"\s*:\s*\{/g
    let m: RegExpExecArray | null
    let attempts = 0
    while ((m = re.exec(source)) !== null && attempts++ < 8) {
      const braceIdx = m.index + m[0].length - 1
      const rawObj = extractBalancedJsonObject(source, braceIdx)
      if (!rawObj) continue
      try {
        const sub = normalizeSubscription(JSON.parse(rawObj) as unknown)
        if (isUsableSubscription(sub)) return sub
      } catch {
        /* keep scanning */
      }
    }
    return null
  }
  const direct = tryScan(html)
  if (direct) return direct
  const decoded = decodeNextFlightPayload(html)
  if (decoded) {
    const fromFlight = tryScan(decoded)
    if (fromFlight) return fromFlight
    if (looksLikeSubscription(decoded)) {
      try {
        const parsed = parseSubscriptionActionBody(decoded)
        if (parsed.subscription) return parsed.subscription
      } catch {
        /* fall through to escaped scan */
      }
    }
  }
  if (html.includes('\\"subscription\\"')) {
    const unescaped = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    return tryScan(unescaped)
  }
  return null
}

function normalizeChunkUrl(rawPath: string): string | null {
  try {
    const url = rawPath.startsWith('http') ? new URL(rawPath) : new URL(rawPath, ORIGIN)
    if (url.hostname !== 'muse.ai' && !url.hostname.endsWith('.muse.ai')) return null
    return url.href
  } catch {
    return null
  }
}

function collectChunkUrlsFromHtml(html: string, seen: Set<string>, queue: string[]): void {
  const push = (rawPath: string) => {
    const url = normalizeChunkUrl(rawPath)
    if (!url || seen.has(url)) return
    seen.add(url)
    queue.push(url)
  }
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    const src = m[1]!
    if (/\.js(\?|$)/.test(src)) push(src)
  }
  for (const m of html.matchAll(/\/_next\/static\/[^"'\\\s<>]+\.js/g)) {
    push(m[0])
  }
}

const WEBPACK_CHUNK_MAP_RE =
  /["']((?:\/_next\/)?static\/(?:immutable\/)?chunks\/)[^"']*["'](?:\s*\+[^+{}]{1,40}){0,4}\s*\+\s*\(?\s*(\{[^{}]{4,4096}\})\s*\[/g
const WEBPACK_CHUNK_ENTRY_RE = /["']?([A-Za-z0-9_-]+)["']?\s*:\s*["']([0-9a-f]{6,32})["']/g

function collectNestedChunkUrls(js: string, seen: Set<string>, queue: string[]): void {
  const push = (normalizedPath: string) => {
    const path = normalizedPath.startsWith('/') ? normalizedPath : `/_next/${normalizedPath}`
    const url = `${ORIGIN}${path}`
    if (!seen.has(url) && seen.size < DISCOVERY_CHUNK_LIMIT * 2) {
      seen.add(url)
      queue.push(url)
    }
  }
  for (const m of js.matchAll(/["']((?:\/_next\/)?static\/(?:immutable\/)?chunks\/[A-Za-z0-9._/-]+\.js)["']/g)) {
    push(m[1]!)
  }
  for (const mapMatch of js.matchAll(WEBPACK_CHUNK_MAP_RE)) {
    const prefix = mapMatch[1]!
    for (const entry of mapMatch[2]!.matchAll(WEBPACK_CHUNK_ENTRY_RE)) {
      push(`${prefix}${entry[1]!}.${entry[2]!}.js`)
    }
  }
}

function withDeploymentQuery(url: string, deploymentId?: string): string {
  if (!deploymentId || url.includes('/_next/static/immutable/') || /[?&]dpl=/.test(url)) return url
  return `${url}${url.includes('?') ? '&' : '?'}dpl=${encodeURIComponent(deploymentId)}`
}

function isHtmlResponse(contentType: string, text: string): boolean {
  if (contentType.includes('text/html')) return true
  const trimmed = text.trimStart()
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) return false
  return trimmed.startsWith('<')
}

function isLoggedOutLanding(res: Response, html: string): boolean {
  const matched = res.headers.get('x-matched-path') ?? ''
  return matched.includes('/oidc/logged-out') || /aria-label=["']Muse landing page["']/.test(html)
}

/** Read a response body while honoring abort/deadline signals so a stalled stream cannot wedge quota refresh. */
function readResponseText(res: Response, signal?: AbortSignal): Promise<string> {
  const cancelBody = () => {
    try {
      void res?.body?.cancel().catch(() => undefined)
    } catch {
      /* stream already closed */
    }
  }
  if (!signal) return res.text()
  if (signal.aborted) {
    cancelBody()
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  }
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      cancelBody()
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    res.text().then(
      (text) => {
        signal.removeEventListener('abort', onAbort)
        resolve(text)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

interface DiscoveryResult {
  candidates: string[]
  deploymentId?: string
  inlineSubscription: MuseSubscription | null
  authenticated: boolean
  authRejected: boolean
  challenge: boolean
  status: number
  pagesOk: number
  chunksScanned: number
}

async function discoverSubscriptionContext(
  fetchFn: FetchFn,
  opts: { signal?: AbortSignal; extraChunkUrls?: readonly string[]; deadline?: number } = {}
): Promise<DiscoveryResult> {
  const { signal } = opts
  const seenScripts = new Set<string>()
  const scriptQueue: string[] = []
  const priorityQueue: string[] = []
  const exactCandidates: string[] = []
  const looseCandidates: string[] = []
  let hasCanonicalCandidate = false
  let inlineSubscription: MuseSubscription | null = null
  let deploymentId: string | undefined
  let authRejected = false
  let challenge = false
  let sawAuthenticatedPage = false
  let pagesOk = 0
  let lastStatus = 0
  let authStatus = 0
  let challengeStatus = 0
  const deadline = Math.min(Date.now() + DISCOVERY_BUDGET_MS, opts.deadline ?? Infinity)

  const addCandidatesFromSource = (source: string): boolean => {
    const tiered = extractActionIdCandidatesByTier(source)
    for (const id of tiered.exact) {
      if (!exactCandidates.includes(id)) exactCandidates.push(id)
      const looseIdx = looseCandidates.indexOf(id)
      if (looseIdx >= 0) looseCandidates.splice(looseIdx, 1)
    }
    for (const id of tiered.loose) {
      if (!exactCandidates.includes(id) && !looseCandidates.includes(id)) looseCandidates.push(id)
    }
    return tiered.canonical
  }
  const orderedCandidates = (): string[] => [...exactCandidates, ...looseCandidates]

  const enqueueObserved = (urls: readonly string[]) => {
    for (const raw of urls) {
      const url = normalizeChunkUrl(raw)
      if (url && !seenScripts.has(url)) {
        seenScripts.add(url)
        priorityQueue.push(url)
      }
    }
  }
  enqueueObserved(opts.extraChunkUrls ?? [])

  for (let i = 0; i < DISCOVERY_PAGE_PATHS.length; i++) {
    if (i >= 2 && (inlineSubscription || hasCanonicalCandidate || (authRejected && !sawAuthenticatedPage))) break
    signal?.throwIfAborted()
    if (Date.now() > deadline) break
    const pagePath = DISCOVERY_PAGE_PATHS[i]!
    try {
      const res = await fetchFn(ORIGIN + pagePath, {
        method: 'GET',
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US', Referer: ORIGIN + '/' },
        signal
      })
      lastStatus = res.status
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
      const text = await readResponseText(res, signal)
      if (res.status === 401 || res.status === 403) {
        if (!isHtmlResponse(contentType, text)) {
          if (res.status === 401 || /Authentication required|hatchAdmissionInvalidated/i.test(text)) {
            authRejected = true
            authStatus ||= res.status
          } else {
            challenge = true
            challengeStatus ||= res.status
          }
        } else {
          challenge = true
          challengeStatus ||= res.status
        }
        continue
      }
      if (!res.ok) continue
      if (isLoggedOutLanding(res, text)) {
        authRejected = true
        authStatus ||= 401
        continue
      }
      sawAuthenticatedPage = true
      pagesOk++
      deploymentId ??= extractDeploymentId(text)
      if (!inlineSubscription) inlineSubscription = extractSubscriptionFromHtml(text)
      if (addCandidatesFromSource(text)) hasCanonicalCandidate = true
      const flight = decodeNextFlightPayload(text)
      if (flight && addCandidatesFromSource(flight)) hasCanonicalCandidate = true
      if (!inlineSubscription) collectChunkUrlsFromHtml(text, seenScripts, scriptQueue)
    } catch (error) {
      signal?.throwIfAborted()
      /* try next page */
    }
  }

  if (authRejected && !sawAuthenticatedPage) {
    return {
      candidates: orderedCandidates(),
      deploymentId,
      inlineSubscription,
      authenticated: false,
      authRejected,
      challenge,
      status: authStatus || challengeStatus || lastStatus || 401,
      pagesOk,
      chunksScanned: 0
    }
  }

  const rankChunk = (url: string): number =>
    /settings|usage|subscription|billing|plan|quota|account|credits|topup/i.test(url) ? 0 : 1
  scriptQueue.sort((a, b) => rankChunk(a) - rankChunk(b))

  let scanned = 0
  while (
    !inlineSubscription &&
    (priorityQueue.length > 0 || scriptQueue.length > 0) &&
    scanned < DISCOVERY_CHUNK_LIMIT &&
    Date.now() < deadline
  ) {
    signal?.throwIfAborted()
    const batch: string[] = []
    while (
      batch.length < DISCOVERY_CONCURRENCY &&
      priorityQueue.length > 0 &&
      scanned + batch.length < DISCOVERY_CHUNK_LIMIT
    ) {
      batch.push(priorityQueue.shift()!)
    }
    while (
      batch.length < DISCOVERY_CONCURRENCY &&
      scriptQueue.length > 0 &&
      scanned + batch.length < DISCOVERY_CHUNK_LIMIT
    ) {
      batch.push(scriptQueue.shift()!)
    }
    if (!batch.length) break
    scanned += batch.length
    const results = await Promise.all(
      batch.map(async (url) => {
        try {
          const r = await fetchFn(withDeploymentQuery(url, deploymentId), {
            headers: { Accept: '*/*', Referer: ORIGIN + '/' },
            signal
          })
          if (!r.ok) return { js: null }
          return { js: await readResponseText(r, signal) }
        } catch (error) {
          signal?.throwIfAborted()
          return { js: null }
        }
      })
    )
    let foundCanonical = false
    for (const item of results) {
      if (!item.js) continue
      if (addCandidatesFromSource(item.js)) foundCanonical = true
      if (SUBSCRIPTION_HINT_RE.test(item.js)) {
        const nested: string[] = []
        collectNestedChunkUrls(item.js, seenScripts, nested)
        priorityQueue.push(...nested)
      } else {
        collectNestedChunkUrls(item.js, seenScripts, scriptQueue)
      }
    }
    if (foundCanonical) break
  }
  return {
    candidates: orderedCandidates(),
    deploymentId,
    inlineSubscription,
    authenticated: sawAuthenticatedPage,
    authRejected,
    challenge,
    status: authStatus || challengeStatus || lastStatus,
    pagesOk,
    chunksScanned: scanned
  }
}

/** Best-effort: scrape muse.ai bundles for the current Server Action id. */
export async function discoverSubscriptionActionId(fetchFn: FetchFn, signal?: AbortSignal): Promise<string | null> {
  const { candidates } = await discoverSubscriptionContext(fetchFn, { signal })
  return candidates[0] ?? null
}

async function tryRscPageSubscription(
  fetchFn: FetchFn,
  fetchedAt: number,
  signal?: AbortSignal
): Promise<MuseQuotaSnapshot | null> {
  for (const pagePath of ['/settings', '/settings/usage', '/account']) {
    signal?.throwIfAborted()
    try {
      const res = await fetchFn(ORIGIN + pagePath, {
        method: 'GET',
        headers: {
          Accept: 'text/x-component',
          RSC: '1',
          'Next-Url': pagePath,
          Referer: ORIGIN + '/'
        },
        signal
      })
      if (!res.ok) continue
      const text = await readResponseText(res, signal)
      if (isLoggedOutLanding(res, text)) continue
      if (!looksLikeSubscription(text)) continue
      const parsed = parseSubscriptionActionBody(text)
      if (parsed.subscription) {
        return { fetchedAt, stale: false, success: true, subscription: parsed.subscription }
      }
    } catch (error) {
      signal?.throwIfAborted()
      /* try next */
    }
  }
  return null
}

async function tryRestSubscriptionEndpoints(
  fetchFn: FetchFn,
  fetchedAt: number,
  signal?: AbortSignal
): Promise<{ snapshot: MuseQuotaSnapshot | null; authRejected: boolean; status: number }> {
  let authRejected = false
  let lastStatus = 0
  for (const endpoint of ['/api/subscription', '/api/hatch/subscription', '/api/billing/subscription', '/api/hatch/usage', '/api/usage']) {
    signal?.throwIfAborted()
    try {
      const res = await fetchFn(ORIGIN + endpoint, {
        method: 'GET',
        headers: { Accept: 'application/json', Origin: ORIGIN, Referer: ORIGIN + '/' },
        signal
      })
      lastStatus = res.status
      const text = await readResponseText(res, signal)
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
      if (res.status === 401 && !isHtmlResponse(contentType, text)) {
        authRejected = true
        continue
      }
      if (!res.ok) continue
      if (isLoggedOutLanding(res, text)) {
        authRejected = true
        lastStatus = 401
        continue
      }
      const json = JSON.parse(text) as unknown
      const root = obj(json)
      const sub = normalizeSubscription(root['subscription'] ?? root['result'] ?? root)
      if (isUsableSubscription(sub)) {
        return { snapshot: { fetchedAt, stale: false, success: true, subscription: sub }, authRejected, status: res.status }
      }
    } catch (error) {
      signal?.throwIfAborted()
      /* try next */
    }
  }
  return { snapshot: null, authRejected, status: lastStatus }
}

interface ActionAttempt {
  ok: boolean
  text: string
  status: number
  authRejected: boolean
  challenge: boolean
  actionNotFound: boolean
}

async function postAction(
  fetchFn: FetchFn,
  actionId: string,
  includeAgreement: boolean,
  opts: { allowEmptyArgsRetry?: boolean; deploymentId?: string; signal?: AbortSignal } = {}
): Promise<ActionAttempt> {
  const bodies = opts.allowEmptyArgsRetry
    ? [JSON.stringify([{ includeAgreement }]), '[]']
    : [JSON.stringify([{ includeAgreement }])]
  let authRejected = false
  let challenge = false
  let actionNotFound = false
  let lastStatus = 0
  let lastText = ''
  let authStatus = 0
  let challengeStatus = 0

  for (const body of bodies) {
    for (const actionPath of ['/', '/settings']) {
      opts.signal?.throwIfAborted()
      const res = await fetchFn(ORIGIN + actionPath, {
        method: 'POST',
        headers: {
          Accept: 'text/x-component',
          'Content-Type': 'text/plain;charset=UTF-8',
          'Next-Action': actionId,
          'Next-Url': actionPath,
          Origin: ORIGIN,
          Referer: ORIGIN + actionPath,
          ...(opts.deploymentId ? { 'x-deployment-id': opts.deploymentId } : {})
        },
        body,
        signal: opts.signal
      })
      const text = await readResponseText(res, opts.signal)
      const contentType = res.headers.get('content-type')?.toLowerCase() ?? ''
      lastStatus = res.status
      lastText = text
      if (res.status >= 200 && res.status < 300 && isLoggedOutLanding(res, text)) {
        authRejected = true
        authStatus ||= 401
        continue
      }
      if (res.status >= 200 && res.status < 300 && looksLikeSubscription(text)) {
        return { ok: true, text, status: res.status, authRejected: false, challenge: false, actionNotFound: false }
      }
      if (res.status === 401 || res.status === 403) {
        if (isHtmlResponse(contentType, text)) {
          challenge = true
          challengeStatus ||= res.status
        } else if (res.status === 401 || isAuthFailureMessage(text)) {
          authRejected = true
          authStatus ||= res.status
        } else {
          challenge = true
          challengeStatus ||= res.status
        }
        continue
      }
      if (res.status === 404 || res.status === 400 || res.status === 409 || res.headers.get('x-nextjs-action-not-found') === '1') {
        actionNotFound = true
      }
    }
  }
  const status = authRejected ? authStatus : challenge ? challengeStatus : lastStatus
  return { ok: false, text: lastText, status, authRejected, challenge, actionNotFound }
}

function looksLikeSubscription(text: string): boolean {
  if (/"(?:subscription|percentUsed|percent_used|usagePercent|usage_percent|quotaStatus|quota_status|topupBalance|topup_balance|tierId|tier_id)"\s*:/.test(text)) {
    return true
  }
  return /"(?:usage|quota)"\s*:/.test(text) && /"(?:state|remaining|unlimited|isUnlimited|resetsAt|resetAt)"\s*:/.test(text)
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'TimeoutError' || /timed?\s*out|timeout/i.test(error.message)
}

function wrapQuotaError(error: unknown): MuseQuotaError {
  if (error instanceof MuseQuotaError) return error
  if (isTimeoutError(error)) return new MuseQuotaError('quota: request timed out', 'timeout')
  const detail = sanitizeMuseQuotaErrorText(error instanceof Error ? error.message : String(error))
  return new MuseQuotaError(`quota: ${detail || 'request failed'}`, 'http')
}

/**
 * Fetch current subscription / usage for the account whose cookies the fetchFn carries.
 */
export async function fetchSubscription(
  fetchFn: FetchFn,
  opts: {
    includeAgreement?: boolean
    rediscover?: boolean
    accountId?: string
    deployment?: string
    signal?: AbortSignal
    extraChunkUrls?: readonly string[]
    budgetMs?: number
  } = {}
): Promise<MuseQuotaSnapshot> {
  const includeAgreement = opts.includeAgreement === true
  const fetchedAt = Date.now()
  const baseCacheKey = opts.accountId === undefined
    ? fetchFn
    : JSON.stringify([opts.accountId, opts.deployment ?? ORIGIN])
  let cache = actionCache(baseCacheKey)
  const cached = cache.read()
  const tryIds = [cached ?? FALLBACK_ACTION_ID, FALLBACK_ACTION_ID].filter((id, idx, arr) => arr.indexOf(id) === idx)
  let lastStatus = 0
  let sawAuthRejected = false
  let sawChallenge = false
  let parseError: MuseQuotaError | undefined
  const diag = { pagesOk: 0, chunksScanned: 0, candidatesFound: 0, probed: 0, dpl: Boolean(opts.deployment) }
  const formatDiag = () =>
    `pages=${diag.pagesOk} chunks=${diag.chunksScanned} candidates=${diag.candidatesFound} probed=${diag.probed} dpl=${diag.dpl ? 'yes' : 'no'}`

  const budgetController = new AbortController()
  const budgetTimer = setTimeout(
    () => budgetController.abort(new MuseQuotaError('quota: request timed out', 'timeout')),
    opts.budgetMs ?? TOTAL_QUOTA_BUDGET_MS
  )
  const signal = opts.signal ? AbortSignal.any([opts.signal, budgetController.signal]) : budgetController.signal
  const deadline = Date.now() + (opts.budgetMs ?? TOTAL_QUOTA_BUDGET_MS)

  const tryAction = async (id: string, deploymentId?: string, allowEmptyArgsRetry = false): Promise<MuseQuotaSnapshot | undefined> => {
    signal.throwIfAborted()
    diag.probed++
    let attempt: ActionAttempt
    try {
      attempt = await postAction(fetchFn, id, includeAgreement, { allowEmptyArgsRetry, deploymentId, signal })
    } catch (error) {
      signal.throwIfAborted()
      throw wrapQuotaError(error)
    }
    signal.throwIfAborted()
    lastStatus = attempt.status || lastStatus
    if (attempt.actionNotFound) cache.evict(id)
    if (attempt.authRejected) {
      sawAuthRejected = true
      throw new MuseQuotaError(`quota: not signed in (${attempt.status || 401})`, 'signed_out', attempt.status || 401)
    }
    if (attempt.challenge) sawChallenge = true
    if (!attempt.ok) return
    try {
      const parsed = parseSubscriptionActionBody(attempt.text)
      if (parsed.success && parsed.subscription) {
        cache.write(id)
        if (opts.accountId !== undefined && deploymentId) {
          actionCache(JSON.stringify([opts.accountId, deploymentId])).write(id)
        }
      }
      return { fetchedAt, stale: false, success: parsed.success, subscription: parsed.subscription }
    } catch (error) {
      if (!(error instanceof MuseQuotaError) || error.code !== 'parse') throw error
      parseError = error
    }
  }

  try {
    for (const id of tryIds) {
      const snapshot = await tryAction(id, opts.deployment)
      if (snapshot) return snapshot
    }
    let inlineSubscription: MuseSubscription | null = null
    let discoveredDeployment = opts.deployment
    if (opts.rediscover !== false) {
      const discovered = await discoverSubscriptionContext(fetchFn, {
        signal,
        extraChunkUrls: opts.extraChunkUrls,
        deadline
      })
      signal.throwIfAborted()
      inlineSubscription = discovered.inlineSubscription
      discoveredDeployment ??= discovered.deploymentId
      diag.pagesOk = discovered.pagesOk
      diag.chunksScanned = discovered.chunksScanned
      diag.candidatesFound = discovered.candidates.length
      diag.dpl ||= Boolean(discoveredDeployment)
      if (discoveredDeployment && opts.accountId !== undefined) {
        cache = actionCache(JSON.stringify([opts.accountId, discoveredDeployment]))
      }
      if (discovered.challenge) sawChallenge = true
      if (discovered.status) lastStatus ||= discovered.status
      if (discovered.authRejected && !discovered.authenticated) {
        if (!inlineSubscription) {
          const status = discovered.status === 403 ? 403 : 401
          throw new MuseQuotaError(`quota: not signed in (${status})`, 'signed_out', status)
        }
        sawAuthRejected = true
      }
      for (const candidate of discovered.candidates.slice(0, MAX_PROBE_CANDIDATES)) {
        if (tryIds.includes(candidate)) continue
        const snapshot = await tryAction(candidate, discoveredDeployment, true)
        if (snapshot) return snapshot
      }
      if (!inlineSubscription) {
        const viaRsc = await tryRscPageSubscription(fetchFn, fetchedAt, signal)
        if (viaRsc) return viaRsc
      }
    }

    const viaRest = await tryRestSubscriptionEndpoints(fetchFn, fetchedAt, signal)
    signal.throwIfAborted()
    if (viaRest.snapshot) return viaRest.snapshot
    if (viaRest.authRejected) {
      sawAuthRejected = true
      lastStatus = viaRest.status || lastStatus
    }
    if (inlineSubscription) {
      return { fetchedAt, stale: false, success: true, subscription: inlineSubscription }
    }
    if (sawAuthRejected) {
      const status = lastStatus === 401 || lastStatus === 403 ? lastStatus : 401
      throw new MuseQuotaError(`quota: not signed in (${status})`, 'signed_out', status)
    }
    if (parseError) throw parseError
    if (sawChallenge) {
      throw new MuseQuotaError(`quota: blocked by Muse security check (HTTP ${lastStatus || 403})`, 'challenge', lastStatus || 403)
    }
    throw new MuseQuotaError(
      `quota: fetchSubscriptionAction unavailable (HTTP ${lastStatus || 'n/a'}; ${formatDiag()})`,
      'action_not_found',
      lastStatus || undefined
    )
  } catch (error) {
    opts.signal?.throwIfAborted()
    if (budgetController.signal.aborted) {
      throw new MuseQuotaError(`quota: request timed out (${formatDiag()})`, 'timeout')
    }
    throw wrapQuotaError(error)
  } finally {
    clearTimeout(budgetTimer)
  }
}

export const QUOTA_REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS

/** @deprecated Prefer invite.ts; kept for quota poll compatibility. */
export { fetchInviteSummary } from './invite'
