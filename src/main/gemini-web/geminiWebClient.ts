/**
 * Electron main-process client for Gemini Web (`https://gemini.google.com/`).
 *
 * Reads BardChatUi bootstrap state via browser-navigation `GET /app` and calls
 * `/_/BardChatUi/data/batchexecute` and `StreamGenerate` through the account's
 * isolated Electron session partition (`ses.fetch`), so per-account proxies and
 * Google cookies (SID / __Secure-1PSID / host-only OSID) are honored automatically
 * and never exposed to the renderer.
 *
 * Never logs cookie, token, or Authorization header values; `[gemini-web-auth]`
 * diagnostics record only redacted cookie-presence flags and status codes.
 */

import { session as electronSession } from 'electron'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  buildGoogleAuthUserCandidates,
  isGoogleSigningCookie,
  parseGoogleAuthUser
} from '../googleFirstPartyAuth'
import {
  buildGoogleFirefoxCompatUa,
  cleanChromeUserAgentForGoogle,
  isGoogleFirefoxCompatMode
} from '../googleOAuthUaGuard'
import { inferMediaMime } from '../mediaMime'
import { applyProxyToPartition } from '../muse/accountProxy'
import { partitionForAccount } from '../webContentsViewManager'
import {
  classifyGeminiWebRedirectUrl,
  getGeminiWebProxyModeForDiagnostics,
  logGeminiWebAuthDiagnostic,
  summarizeGeminiWebCookies,
  type GeminiWebAuthOutcome,
  type GeminiWebAuthStage,
  type GeminiWebRedirectKind
} from './geminiWebDiagnostics'
import {
  buildBatchexecuteBody,
  buildDeleteConversationPayload,
  buildGeminiWebBatchexecuteUrl,
  buildGeminiWebSapisidHeader,
  buildGeminiWebStreamGenerateUrl,
  buildGeminiWebUploadHeaders,
  buildGeminiWebUploadStartUrl,
  buildGetConversationPayload,
  buildListConversationsPayload,
  buildRenameConversationPayload,
  buildStreamGenerateBody,
  buildStreamGeneratePayload,
  extractGeminiWebBootstrap,
  GEMINI_WEB_APP_URL,
  GEMINI_WEB_BATCH_EXTENSION_HEADERS,
  GEMINI_WEB_COOKIE_ORIGINS,
  GEMINI_WEB_MAX_IMAGE_BYTES,
  GEMINI_WEB_ORIGIN,
  GEMINI_WEB_RPC_IDS,
  GeminiWebBatchexecuteParser,
  GeminiWebStreamAccumulator,
  geminiWebAppUrl,
  isAllowedGeminiWebMediaUrl,
  isAllowedGeminiWebUploadUrl,
  mergeGeminiWebCookies,
  parseGeminiWebConversation,
  parseGeminiWebConversations,
  parseGeminiWebUploadResponse,
  validateGeminiWebAttachments,
  type GeminiWebAttachmentRef,
  type GeminiWebBootstrap,
  type GeminiWebConversationSummary,
  type GeminiWebConversationTranscript,
  type GeminiWebOutgoingAttachment,
  type GeminiWebSupportedImageMime,
  type GeminiWebTurnCursor,
  type GeminiWebTurnEvent,
  type GeminiWebUserProfile
} from './geminiWebProtocol'

export interface GeminiWebAccountPrefs {
  gemId?: string
  gemName?: string
}

interface ActiveRun {
  controller: AbortController
  sessionId?: string
  cancel: () => void
}

const RPC_TIMEOUT_MS = 25_000
const UPLOAD_TIMEOUT_MS = 60_000
const STREAM_IDLE_TIMEOUT_MS = 45_000
const TURN_TIMEOUT_MS = 300_000
const BOOTSTRAP_TTL_MS = 5 * 60_000

const accountPrefs = new Map<string, GeminiWebAccountPrefs>()
const activeRuns = new Map<string, ActiveRun>()
const knownAccounts = new Set<string>()
const bootstrapCache = new Map<string, { bootstrap: GeminiWebBootstrap; fetchedAt: number }>()
const sessionCursors = new Map<string, GeminiWebTurnCursor>()
let reqIdCounter = Math.floor(100000 + Math.random() * 800000)

// Reserved origin cookie stores the verified Google multi-account index inside
// the account's partition so it survives restarts and follows sign-out cleanup.
export const GEMINI_WEB_AUTH_USER_HOST = 'gemini-web.botark.invalid'
const AUTH_USER_COOKIE_URL = `https://${GEMINI_WEB_AUTH_USER_HOST}/`
const AUTH_USER_COOKIE_NAME = 'botark-gemini-web-authuser'
const AUTH_USER_COOKIE_LIFETIME_SECONDS = 400 * 86400

let serverClockOffsetMs = 0

function observeServerClock(headers: Headers): void {
  const rawDate = headers.get('date')
  if (!rawDate) return
  const serverMs = Date.parse(rawDate)
  if (!Number.isFinite(serverMs)) return
  const offset = serverMs - Date.now()
  if (Math.abs(offset) <= 24 * 3600 * 1000) serverClockOffsetMs = offset
}

export function getGeminiWebServerClockOffsetMs(): number {
  return serverClockOffsetMs
}

export async function getGeminiWebAuthUser(accountId: string): Promise<string | undefined> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const cookies = await ses.cookies.get({ url: AUTH_USER_COOKIE_URL, name: AUTH_USER_COOKIE_NAME })
  return parseGoogleAuthUser(cookies.find((cookie) => cookie.name === AUTH_USER_COOKIE_NAME)?.value)
}

async function setGeminiWebAuthUser(accountId: string, authUser: string): Promise<void> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  await ses.cookies.set({
    url: AUTH_USER_COOKIE_URL,
    name: AUTH_USER_COOKIE_NAME,
    value: authUser,
    secure: true,
    httpOnly: true,
    sameSite: 'strict',
    expirationDate: Math.floor(Date.now() / 1000) + AUTH_USER_COOKIE_LIFETIME_SECONDS
  })
}

export function getGeminiWebAccountPrefs(accountId: string): GeminiWebAccountPrefs {
  return accountPrefs.get(accountId) ?? {}
}

export function setGeminiWebAccountPrefs(accountId: string, patch: Partial<GeminiWebAccountPrefs>): GeminiWebAccountPrefs {
  const next: GeminiWebAccountPrefs = {
    ...getGeminiWebAccountPrefs(accountId),
    ...patch,
    ...(patch.gemId !== undefined && !patch.gemId ? { gemId: undefined, gemName: undefined } : {})
  }
  accountPrefs.set(accountId, next)
  return next
}

export function listGeminiWebAccounts(): string[] {
  return [...knownAccounts]
}

export function clearGeminiWebAccountState(accountId: string): void {
  cancelGeminiWebRun(accountId)
  accountPrefs.delete(accountId)
  knownAccounts.delete(accountId)
  for (const key of [...bootstrapCache.keys()]) {
    if (key.startsWith(`${accountId}:`)) bootstrapCache.delete(key)
  }
  for (const key of [...sessionCursors.keys()]) {
    if (key.startsWith(`${accountId}:`)) sessionCursors.delete(key)
  }
}

export function cancelGeminiWebRun(accountId: string): void {
  const run = activeRuns.get(accountId)
  if (!run) return
  activeRuns.delete(accountId)
  run.controller.abort()
  run.cancel()
}

export function cancelAllGeminiWebRuns(target: string): void {
  if (target === '*') {
    for (const id of [...activeRuns.keys()]) cancelGeminiWebRun(id)
  } else {
    cancelGeminiWebRun(target)
  }
}

export function invalidateGeminiWebBootstrap(accountId: string): void {
  for (const key of [...bootstrapCache.keys()]) {
    if (key.startsWith(`${accountId}:`)) bootstrapCache.delete(key)
  }
}

export class GeminiWebRpcError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly redirectKind?: GeminiWebRedirectKind
  ) {
    super(message)
    this.name = 'GeminiWebRpcError'
  }
}

const MAX_BOOTSTRAP_REDIRECTS = 5

async function getPartitionCookies(accountId: string): Promise<Array<{ name: string; value: string }>> {
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const cookieGroups = await Promise.all(GEMINI_WEB_COOKIE_ORIGINS.map((origin) =>
    ses.cookies.get({ url: origin === GEMINI_WEB_ORIGIN ? GEMINI_WEB_APP_URL : origin }).catch(() => [])
  ))
  return mergeGeminiWebCookies(cookieGroups)
}

export async function listGeminiWebCookieNames(accountId: string): Promise<string[]> {
  const cookies = await getPartitionCookies(accountId)
  return cookies.map((c) => c.name)
}

interface PreparedGeminiWebSession {
  ses: Electron.Session
  userAgent: string
  authUser: string
}

async function prepareGeminiWebSession(accountId: string, authUser?: string): Promise<PreparedGeminiWebSession | null> {
  await applyProxyToPartition(accountId)
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const userAgent = isGoogleFirefoxCompatMode(ses)
    ? buildGoogleFirefoxCompatUa()
    : cleanChromeUserAgentForGoogle(ses.getUserAgent())
  const cookies = await getPartitionCookies(accountId)
  if (!cookies.some((c) => c.value && isGoogleSigningCookie(c.name))) return null
  const selectedAuthUser = parseGoogleAuthUser(authUser) ?? await getGeminiWebAuthUser(accountId) ?? '0'
  return { ses, userAgent, authUser: selectedAuthUser }
}

/**
 * `GET /app` is a browser document navigation authenticated by Google session cookies
 * (SID / __Secure-1PSID / host-only OSID). Sending XHR headers such as
 * `Authorization: SAPISIDHASH` or `X-Same-Domain` here makes Google validate the
 * signature instead of the session and return HTTP 401 on clock skew or cookie drift.
 */
export function buildGeminiWebNavigationHeaders(userAgent: string): Record<string, string> {
  return {
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    Referer: `${GEMINI_WEB_ORIGIN}/`,
    'User-Agent': userAgent
  }
}

/** Same-origin `batchexecute` / `StreamGenerate` POSTs authenticate with cookies + `at` (`SNlM0e`). */
export function buildGeminiWebRpcHeaders(userAgent: string): Record<string, string> {
  return {
    Accept: '*/*',
    'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'X-Same-Domain': '1',
    ...GEMINI_WEB_BATCH_EXTENSION_HEADERS,
    Origin: GEMINI_WEB_ORIGIN,
    Referer: `${GEMINI_WEB_ORIGIN}/`,
    'User-Agent': userAgent
  }
}

async function withDeadline<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort!: () => void
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function cacheKey(accountId: string, authUser: string, pathKey = 'app'): string {
  return `${accountId}:${authUser}:${pathKey}`
}

function responseHasSetCookie(headers: Headers): boolean {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie().length > 0
  return Boolean(headers.get('set-cookie'))
}

async function fetchBootstrapOnce(
  prepared: PreparedGeminiWebSession,
  startUrl: string,
  requestedAuthUser: string,
  signal: AbortSignal
): Promise<{ res: Response; html: string; finalUrl: string; redirectHops: number; redirectKind?: GeminiWebRedirectKind; cookiesRotated: boolean }> {
  let currentUrl = startUrl
  let previousUrl = `${GEMINI_WEB_ORIGIN}/`
  let cookiesRotated = false
  let redirectKind: GeminiWebRedirectKind | undefined
  for (let hop = 0; hop <= MAX_BOOTSTRAP_REDIRECTS; hop++) {
    const headers = buildGeminiWebNavigationHeaders(prepared.userAgent)
    if (hop > 0) {
      const nextOrigin = new URL(currentUrl).origin
      headers['Sec-Fetch-Site'] = nextOrigin === GEMINI_WEB_ORIGIN ? 'same-origin' : 'same-site'
      headers.Referer = previousUrl
    }
    const res = await prepared.ses.fetch(currentUrl, {
      method: 'GET',
      credentials: 'include',
      redirect: 'manual',
      headers,
      signal
    })
    observeServerClock(res.headers)
    if (responseHasSetCookie(res.headers)) cookiesRotated = true

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      void res.body?.cancel().catch(() => undefined)
      if (!location || hop === MAX_BOOTSTRAP_REDIRECTS) {
        throw new GeminiWebRpcError(401, 'Gemini Web redirected too many times during session verification', 'SIGN_IN_REDIRECT', redirectKind)
      }
      let nextUrl: string
      try {
        nextUrl = new URL(location, currentUrl).href
      } catch {
        throw new GeminiWebRpcError(502, 'Invalid Gemini Web bootstrap redirect')
      }
      const kind = classifyGeminiWebRedirectUrl(nextUrl)
      if (!kind) {
        throw new GeminiWebRpcError(502, 'Gemini Web redirected to a non-Google host')
      }
      redirectKind = kind
      if (kind === 'captcha') {
        throw new GeminiWebRpcError(429, 'Gemini Web triggered a Google security check (/sorry)', 'CAPTCHA_BLOCKED', kind)
      }
      if (kind === 'cookie-mismatch') {
        throw new GeminiWebRpcError(401, 'Google rejected the cookies for this domain (CookieMismatch)', 'COOKIE_MISMATCH', kind)
      }
      if (kind === 'account-chooser' || kind === 'google-signin') {
        throw new GeminiWebRpcError(401, 'Gemini Web session expired or not signed in', 'SIGN_IN_REDIRECT', kind)
      }
      // A non-existent secondary /u/N/ slot redirects back to /app (or /u/0/...); try the next index.
      if (requestedAuthUser !== '0' && kind === 'gemini-app') {
        const path = new URL(nextUrl).pathname
        if (!path.startsWith(`/u/${requestedAuthUser}/`) && path !== `/u/${requestedAuthUser}`) {
          throw new GeminiWebRpcError(401, `Google account index ${requestedAuthUser} is not active`, 'AUTH_USER_NOT_FOUND', kind)
        }
      }
      previousUrl = currentUrl
      currentUrl = nextUrl
      continue
    }

    const html = await res.text()
    signal.throwIfAborted()
    return { res, html, finalUrl: res.url || currentUrl, redirectHops: hop, redirectKind, cookiesRotated }
  }
  throw new GeminiWebRpcError(502, 'Gemini Web bootstrap failed')
}

export async function fetchGeminiWebBootstrap(
  accountId: string,
  opts?: {
    conversationId?: string
    authUser?: string
    gemId?: string
    forceRefresh?: boolean
    signal?: AbortSignal
  }
): Promise<{ bootstrap: GeminiWebBootstrap; authUser: string }> {
  opts?.signal?.throwIfAborted()
  const prepared = await withDeadline(
    prepareGeminiWebSession(accountId, opts?.authUser),
    opts?.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(RPC_TIMEOUT_MS)]) : AbortSignal.timeout(RPC_TIMEOUT_MS)
  )
  if (!prepared) {
    throw new GeminiWebRpcError(401, 'Not signed in to Gemini Web (missing SAPISID cookies)', 'CREDENTIALS_MISSING')
  }
  const pathKey = opts?.gemId ? `gem:${opts.gemId}` : opts?.conversationId ? `conv:${opts.conversationId}` : 'app'
  const key = cacheKey(accountId, prepared.authUser, pathKey)
  const cached = bootstrapCache.get(key)
  if (!opts?.forceRefresh && !opts?.conversationId && cached && Date.now() - cached.fetchedAt < BOOTSTRAP_TTL_MS && cached.bootstrap.atToken) {
    return { bootstrap: cached.bootstrap, authUser: prepared.authUser }
  }

  const deadline = AbortSignal.timeout(RPC_TIMEOUT_MS)
  const signal = opts?.signal ? AbortSignal.any([opts.signal, deadline]) : deadline
  const startUrl = geminiWebAppUrl(opts?.conversationId, prepared.authUser, opts?.gemId)
  let lastRedirectKind: GeminiWebRedirectKind | undefined
  let lastRedirectHops = 0
  let sawCookieRotation = false
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { res, html, finalUrl, redirectHops, redirectKind, cookiesRotated } = await fetchBootstrapOnce(
        prepared,
        startUrl,
        prepared.authUser,
        signal
      )
      lastRedirectKind = redirectKind
      lastRedirectHops = redirectHops
      sawCookieRotation ||= cookiesRotated
      if (!res.ok) {
        if (res.status === 429) throw new GeminiWebRpcError(429, 'Gemini Web rate limit reached (HTTP 429). Try again shortly.', 'RATE_LIMITED')
        if (res.status === 401 || res.status === 403) {
          throw new GeminiWebRpcError(res.status, `Gemini Web session rejected (HTTP ${res.status})`, 'UNAUTHORIZED')
        }
        throw new GeminiWebRpcError(res.status, `Gemini Web bootstrap HTTP ${res.status}`, res.status === 404 ? 'NOT_FOUND' : undefined)
      }
      const bootstrap = extractGeminiWebBootstrap(html, finalUrl)
      if (!bootstrap.signedIn) {
        if (/\/sorry\/|unusual traffic|异常流量/i.test(html)) {
          throw new GeminiWebRpcError(429, 'Gemini Web triggered a Google security check', 'CAPTCHA_BLOCKED', 'captcha')
        }
        // SetOSID / cookie rotation during bootstrap can land on a transient shell before the
        // newly issued host cookies are sent; retry once with the updated partition jar.
        if (attempt === 0 && sawCookieRotation) continue
        throw new GeminiWebRpcError(
          401,
          'Gemini Web session expired or not signed in',
          redirectKind === 'google-signin' || redirectKind === 'account-chooser' ? 'SIGN_IN_REDIRECT' : 'SESSION_EXPIRED',
          redirectKind
        )
      }
      bootstrap.authUser = prepared.authUser
      if (!opts?.conversationId) bootstrapCache.set(key, { bootstrap, fetchedAt: Date.now() })
      return { bootstrap, authUser: prepared.authUser }
    }
    throw new GeminiWebRpcError(401, 'Gemini Web session expired or not signed in', 'SESSION_EXPIRED', lastRedirectKind)
  } catch (error) {
    if (opts?.signal?.aborted) throw error
    if (error instanceof GeminiWebRpcError) {
      if (error.code === 'CAPTCHA_BLOCKED' || error.code === 'COOKIE_MISMATCH' || error.code === 'AUTH_USER_NOT_FOUND') {
        lastRedirectKind = error.redirectKind ?? lastRedirectKind
      }
      void logBootstrapFailureDiagnostic(accountId, error, prepared.authUser, lastRedirectKind, lastRedirectHops, sawCookieRotation)
      throw error
    }
    const msg = error instanceof Error && error.name === 'TimeoutError'
      ? 'Gemini Web bootstrap timed out'
      : error instanceof Error ? error.message : String(error)
    const wrapped = new GeminiWebRpcError(504, msg, 'NETWORK')
    void logBootstrapFailureDiagnostic(accountId, wrapped, prepared.authUser, lastRedirectKind, lastRedirectHops, sawCookieRotation)
    throw wrapped
  }
}

async function logBootstrapFailureDiagnostic(
  accountId: string,
  error: GeminiWebRpcError,
  authUser: string,
  redirectKind: GeminiWebRedirectKind | undefined,
  redirectHops: number,
  cookiesRotated: boolean
): Promise<void> {
  try {
    const ses = electronSession.fromPartition(partitionForAccount(accountId))
    const [cookies, proxyMode] = await Promise.all([
      getPartitionCookies(accountId),
      getGeminiWebProxyModeForDiagnostics(accountId)
    ])
    const outcome: GeminiWebAuthOutcome = error.status === 429
      ? error.code === 'CAPTCHA_BLOCKED' ? 'captcha-blocked' : 'rate-limited'
      : error.code === 'COOKIE_MISMATCH' ? 'cookie-mismatch'
        : error.code === 'SIGN_IN_REDIRECT' ? 'sign-in-redirect'
          : error.code === 'SESSION_EXPIRED' ? 'session-expired'
            : error.status === 401 ? 'unauthorized'
              : error.status === 403 ? 'forbidden'
                : error.code === 'NETWORK' ? 'network' : 'error'
    logGeminiWebAuthDiagnostic({
      stage: 'bootstrap',
      outcome,
      endpoint: 'bootstrap',
      httpStatus: error.status,
      errorCode: error.code,
      redirectKind,
      redirectHops,
      authUser,
      cookiePresence: summarizeGeminiWebCookies(cookies),
      cookiesRotatedDuringBootstrap: cookiesRotated,
      clockSkewMs: serverClockOffsetMs,
      proxyMode,
      firefoxCompat: isGoogleFirefoxCompatMode(ses)
    })
  } catch {
    /* diagnostics must never break auth */
  }
}

async function callGeminiWebRpc(
  accountId: string,
  opts: {
    rpcId: string
    payload: unknown
    sourcePath?: string
    gemId?: string
    signal?: AbortSignal
    retryOnAuth?: boolean
  }
): Promise<unknown> {
  opts.signal?.throwIfAborted()
  const { bootstrap, authUser } = await fetchGeminiWebBootstrap(accountId, {
    gemId: opts.gemId,
    signal: opts.signal
  })
  const prepared = await prepareGeminiWebSession(accountId, authUser)
  if (!prepared) throw new GeminiWebRpcError(401, 'Not signed in to Gemini Web', 'CREDENTIALS_MISSING')

  const url = buildGeminiWebBatchexecuteUrl({
    rpcId: opts.rpcId,
    bootstrap,
    authUser,
    sourcePath: opts.sourcePath,
    requestId: (reqIdCounter += 1000)
  })
  const deadline = AbortSignal.timeout(RPC_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline
  let res: Response
  try {
    res = await prepared.ses.fetch(url, {
      method: 'POST',
      credentials: 'include',
      redirect: 'error',
      headers: buildGeminiWebRpcHeaders(prepared.userAgent),
      body: buildBatchexecuteBody([{ rpcId: opts.rpcId, payload: opts.payload }], bootstrap.atToken),
      signal
    })
  } catch (error) {
    if (opts.signal?.aborted) throw error
    const msg = error instanceof Error && error.name === 'TimeoutError'
      ? `Gemini Web ${opts.rpcId} timed out`
      : error instanceof Error ? error.message : String(error)
    throw new GeminiWebRpcError(504, msg, 'NETWORK')
  }
  observeServerClock(res.headers)
  const text = await res.text()
  signal.throwIfAborted()
  if (!res.ok) {
    if ((res.status === 401 || res.status === 403) && opts.retryOnAuth !== false) {
      invalidateGeminiWebBootstrap(accountId)
      return callGeminiWebRpc(accountId, { ...opts, retryOnAuth: false })
    }
    if (res.status === 429) throw new GeminiWebRpcError(429, 'Gemini Web rate limit reached (HTTP 429)', 'RATE_LIMITED')
    throw new GeminiWebRpcError(res.status, `Gemini Web RPC HTTP ${res.status}`)
  }

  const parser = new GeminiWebBatchexecuteParser()
  const events = [...parser.push(text), ...parser.finish()]
  for (const event of events) {
    if (event.kind === 'error') {
      if ((event.code === 16 || event.code === 401 || event.code === 403) && opts.retryOnAuth !== false) {
        invalidateGeminiWebBootstrap(accountId)
        return callGeminiWebRpc(accountId, { ...opts, retryOnAuth: false })
      }
      const status = event.code === 16 || event.code === 401 ? 401 : event.code === 403 || event.code === 7 ? 403 : 502
      throw new GeminiWebRpcError(status, event.message)
    }
    if (event.kind === 'rpc' && event.rpcId === opts.rpcId) return event.payload
  }
  const firstRpc = events.find((e) => e.kind === 'rpc')
  if (firstRpc && firstRpc.kind === 'rpc') return firstRpc.payload
  return null
}

export type GeminiWebSessionProbe =
  | { signedIn: true; profile: GeminiWebUserProfile; bootstrap: GeminiWebBootstrap }
  | { signedIn: false; reason: 'no-cookies' | 'unauthorized' | 'network' | 'rate-limited'; message: string }

export async function probeGeminiWebSession(
  accountId: string,
  preferredAuthUser?: string,
  stage: GeminiWebAuthStage = 'auth-status'
): Promise<GeminiWebSessionProbe> {
  let cookies: Array<{ name: string; value: string }>
  try {
    cookies = await getPartitionCookies(accountId)
  } catch {
    logGeminiWebAuthDiagnostic({
      stage,
      outcome: 'network',
      cookiePresence: summarizeGeminiWebCookies([])
    })
    return { signedIn: false, reason: 'network', message: '无法读取 Gemini 网页版的 Google 会话。请重试。' }
  }
  const cookiePresence = summarizeGeminiWebCookies(cookies)
  const { hasSigningCookie: hasSigning, hasSessionCookie: hasSession } = cookiePresence
  const logProbeDiagnostic = async (
    outcome: GeminiWebAuthOutcome,
    extra: Partial<Parameters<typeof logGeminiWebAuthDiagnostic>[0]> = {}
  ) => {
    try {
      const ses = electronSession.fromPartition(partitionForAccount(accountId))
      const proxyMode = await getGeminiWebProxyModeForDiagnostics(accountId)
      logGeminiWebAuthDiagnostic({
        stage,
        outcome,
        endpoint: 'bootstrap',
        cookiePresence,
        clockSkewMs: serverClockOffsetMs,
        proxyMode,
        firefoxCompat: isGoogleFirefoxCompatMode(ses),
        ...extra
      })
    } catch {
      /* diagnostics must never break auth */
    }
  }

  if (!hasSigning) {
    await logProbeDiagnostic('no-cookies')
    return { signedIn: false, reason: 'no-cookies', message: '未找到 Google 登录 Cookie（SAPISID）。' }
  }
  let savedAuthUser: string | undefined
  try {
    savedAuthUser = await getGeminiWebAuthUser(accountId)
  } catch {
    savedAuthUser = undefined
  }

  const attemptedAuthUsers: string[] = []
  let lastError: GeminiWebRpcError | undefined
  for (const authUser of buildGoogleAuthUserCandidates(preferredAuthUser, savedAuthUser)) {
    attemptedAuthUsers.push(authUser)
    try {
      const { bootstrap } = await fetchGeminiWebBootstrap(accountId, { authUser, forceRefresh: true })
      if (authUser !== savedAuthUser) {
        try {
          await setGeminiWebAuthUser(accountId, authUser)
        } catch {
          await logProbeDiagnostic('network', { errorCode: 'AUTH_USER_SAVE_FAILED', authUser, attemptedAuthUsers })
          return { signedIn: false, reason: 'network', message: '无法保存 Gemini 网页版的 Google 账号索引。请重试。' }
        }
      }
      knownAccounts.add(accountId)
      await logProbeDiagnostic('ok', { httpStatus: 200, authUser, attemptedAuthUsers })
      return { signedIn: true, profile: bootstrap.profile, bootstrap }
    } catch (error) {
      // 404 on /u/N/app means that secondary Google account slot does not exist; keep probing.
      if (error instanceof GeminiWebRpcError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        lastError = error
        invalidateGeminiWebBootstrap(accountId)
        continue
      }
      if (error instanceof GeminiWebRpcError && error.status === 429) {
        const captcha = error.code === 'CAPTCHA_BLOCKED'
        await logProbeDiagnostic(captcha ? 'captcha-blocked' : 'rate-limited', {
          httpStatus: 429,
          errorCode: error.code,
          authUser,
          attemptedAuthUsers
        })
        return {
          signedIn: false,
          reason: 'rate-limited',
          message: captcha
            ? 'Google 触发了人机验证或安全拦截（/sorry）。请检查账号代理 IP 是否被限流，或稍后再试。'
            : 'Gemini 网页版请求过于频繁（HTTP 429），请稍后再试。'
        }
      }
      await logProbeDiagnostic('network', {
        httpStatus: error instanceof GeminiWebRpcError ? error.status : undefined,
        errorCode: error instanceof GeminiWebRpcError ? error.code : 'FETCH_FAILED',
        authUser,
        attemptedAuthUsers
      })
      return { signedIn: false, reason: 'network', message: '无法连接 Gemini 网页版验证 Google 会话。请检查网络或账号代理后重试。' }
    }
  }

  const status = lastError?.status === 403 ? 403 : 401
  let message = `Gemini 网页版拒绝验证 Google 会话（HTTP ${status}）。`
  if (lastError?.code === 'COOKIE_MISMATCH') {
    message += ' Google 提示 Cookie 域名不匹配（CookieMismatch）：请在已登录的 gemini.google.com/app 页面打开开发者工具 Network 面板，复制发往 gemini.google.com 请求的完整 Cookie 标头或「Copy as cURL」。'
  } else if (status === 401 && hasSigning && !hasSession) {
    message += ' 当前缺少 SID / __Secure-1PSID 会话 Cookie：如果使用粘贴导入，请在浏览器开发者工具 Network 面板复制请求的 Cookie 标头或「Copy as cURL」（不要只复制 document.cookie）。'
  } else if (status === 401 && !cookiePresence.hasOsidCookie && !cookiePresence.hasAccountsCookie) {
    message += ' 当前缺少 gemini.google.com 的 OSID 会话 Cookie：请确认从 gemini.google.com/app 的请求复制完整 Cookie（不要只复制 google.com 域）。若从 Chrome 复制后很快失效，可在无痕窗口登录并复制后立即关闭该无痕窗口。'
  }
  await logProbeDiagnostic(
    lastError?.code === 'COOKIE_MISMATCH' ? 'cookie-mismatch'
      : lastError?.code === 'SIGN_IN_REDIRECT' ? 'sign-in-redirect'
        : status === 403 ? 'forbidden' : 'unauthorized',
    {
      httpStatus: status,
      errorCode: lastError?.code,
      redirectKind: lastError?.redirectKind,
      attemptedAuthUsers
    }
  )
  return { signedIn: false, reason: 'unauthorized', message }
}

export async function fetchGeminiWebProfile(accountId: string): Promise<GeminiWebUserProfile | null> {
  const { bootstrap } = await fetchGeminiWebBootstrap(accountId)
  return bootstrap.profile
}

export async function fetchGeminiWebConversations(
  accountId: string,
  pageSize = 30
): Promise<GeminiWebConversationSummary[]> {
  try {
    const raw = await callGeminiWebRpc(accountId, {
      rpcId: GEMINI_WEB_RPC_IDS.LIST_CONVERSATIONS,
      payload: buildListConversationsPayload(pageSize)
    })
    const parsed = parseGeminiWebConversations(raw).conversations
    if (parsed.length > 0) return parsed
  } catch (error) {
    if (error instanceof GeminiWebRpcError && (error.status === 401 || error.status === 403 || error.status === 429)) {
      throw error
    }
    // Fall back to the conversation list embedded in /app bootstrap when the RPC id rotates.
  }
  const { bootstrap } = await fetchGeminiWebBootstrap(accountId, { forceRefresh: true })
  return bootstrap.conversations
}

function cursorKey(accountId: string, conversationId: string): string {
  return `${accountId}:${conversationId}`
}

export function normalizeGeminiWebConversationId(conversationId: string): string {
  const trimmed = conversationId.trim()
  return trimmed.startsWith('c_') ? trimmed : `c_${trimmed}`
}

export async function fetchGeminiWebConversation(
  accountId: string,
  conversationId: string
): Promise<GeminiWebConversationTranscript> {
  const normalizedId = normalizeGeminiWebConversationId(conversationId)
  const { bootstrap } = await fetchGeminiWebBootstrap(accountId, { conversationId: normalizedId, forceRefresh: true })
  let transcript = parseGeminiWebConversation(bootstrap.initData, normalizedId)
  if (transcript.messages.length === 0) {
    try {
      const raw = await callGeminiWebRpc(accountId, {
        rpcId: GEMINI_WEB_RPC_IDS.GET_CONVERSATION,
        payload: buildGetConversationPayload(normalizedId),
        sourcePath: `${'/app'}/${normalizedId.replace(/^c_/, '')}`
      })
      const fromRpc = parseGeminiWebConversation(raw, normalizedId)
      if (fromRpc.messages.length > 0) transcript = fromRpc
    } catch (error) {
      if (error instanceof GeminiWebRpcError && (error.status === 401 || error.status === 403)) throw error
    }
  }
  if (transcript.lastTurn?.responseId) {
    sessionCursors.set(cursorKey(accountId, normalizedId), transcript.lastTurn)
  }
  return transcript
}

export async function renameGeminiWebConversation(
  accountId: string,
  conversationId: string,
  title: string
): Promise<void> {
  const normalizedId = normalizeGeminiWebConversationId(conversationId)
  await callGeminiWebRpc(accountId, {
    rpcId: GEMINI_WEB_RPC_IDS.RENAME_CONVERSATION,
    payload: buildRenameConversationPayload(normalizedId, title)
  })
}

export async function deleteGeminiWebConversation(
  accountId: string,
  conversationId: string
): Promise<void> {
  const normalizedId = normalizeGeminiWebConversationId(conversationId)
  await callGeminiWebRpc(accountId, {
    rpcId: GEMINI_WEB_RPC_IDS.DELETE_CONVERSATION,
    payload: buildDeleteConversationPayload(normalizedId)
  })
  sessionCursors.delete(cursorKey(accountId, normalizedId))
}

export const GEMINI_WEB_MAX_MEDIA_BYTES = 20 * 1024 * 1024
const MAX_MEDIA_REDIRECTS = 3

/**
 * Downloads an image/file from Google's media hosts through the account's
 * isolated partition so renderer CSP (`img-src 'self' data: blob:`) can render
 * it from a data/blob URL without exposing cookies.
 */
export async function fetchGeminiWebMedia(
  accountId: string,
  rawUrl: string,
  name?: string,
  maxBytes = GEMINI_WEB_MAX_MEDIA_BYTES
): Promise<{ dataBase64: string; mimeType: string; filename: string }> {
  if (!isAllowedGeminiWebMediaUrl(rawUrl)) {
    throw new GeminiWebRpcError(400, 'Unsupported Gemini Web media URL')
  }
  await applyProxyToPartition(accountId)
  const ses = electronSession.fromPartition(partitionForAccount(accountId))
  const headers = {
    Accept: 'image/*, application/pdf, */*;q=0.8',
    Referer: `${GEMINI_WEB_ORIGIN}/`,
    'User-Agent': cleanChromeUserAgentForGoogle(ses.getUserAgent())
  }

  let currentUrl = rawUrl.trim()
  let res: Response | undefined
  const deadline = AbortSignal.timeout(RPC_TIMEOUT_MS)
  try {
    for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop++) {
      res = await ses.fetch(currentUrl, {
        method: 'GET',
        credentials: 'include',
        redirect: 'manual',
        headers,
        signal: deadline
      })
      observeServerClock(res.headers)
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        void res.body?.cancel().catch(() => undefined)
        if (!location || hop === MAX_MEDIA_REDIRECTS) {
          throw new GeminiWebRpcError(502, 'Too many Gemini Web media redirects')
        }
        let nextUrl: string
        try {
          nextUrl = new URL(location, currentUrl).href
        } catch {
          throw new GeminiWebRpcError(400, 'Invalid Gemini Web media redirect')
        }
        if (!isAllowedGeminiWebMediaUrl(nextUrl)) {
          throw new GeminiWebRpcError(400, 'Gemini Web media redirected to a disallowed host')
        }
        currentUrl = nextUrl
        continue
      }
      break
    }
  } catch (error) {
    if (error instanceof GeminiWebRpcError) throw error
    const msg = error instanceof Error && error.name === 'TimeoutError'
      ? 'Gemini Web media download timed out'
      : error instanceof Error ? error.message : String(error)
    throw new GeminiWebRpcError(504, msg, 'NETWORK')
  }

  if (!res) throw new GeminiWebRpcError(502, 'Gemini Web media download failed')
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined)
    throw new GeminiWebRpcError(res.status, `Gemini Web media HTTP ${res.status}`)
  }
  const declaredLength = Number(res.headers.get('content-length') || 0)
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    void res.body?.cancel().catch(() => undefined)
    throw new GeminiWebRpcError(413, 'Gemini Web media exceeds size limit')
  }
  if (!res.body) throw new GeminiWebRpcError(502, 'Gemini Web media returned an empty body')

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await withDeadline(reader.read(), deadline)
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        throw new GeminiWebRpcError(413, 'Gemini Web media exceeds size limit')
      }
      chunks.push(value)
    }
  } finally {
    try {
      void reader.cancel().catch(() => undefined)
    } finally {
      reader.releaseLock()
    }
  }

  const bytes = Buffer.concat(chunks, total)
  const lastSegment = new URL(currentUrl).pathname.split('/').pop() || ''
  let decodedSegment = lastSegment
  try {
    decodedSegment = decodeURIComponent(lastSegment)
  } catch {
    /* keep raw segment when percent-encoding is malformed */
  }
  const rawSegment = decodedSegment.replace(/[\\/]/g, '').slice(0, 120)
  const filename = (name?.trim().replace(/[\\/]/g, '').slice(0, 120)) || rawSegment || 'gemini-media'
  const headerMime = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  const safeHeaderMime = headerMime && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(headerMime) ? headerMime : undefined
  const mimeType = inferMediaMime({ headerMime: safeHeaderMime, nameOrPath: filename, bytes })
  return { dataBase64: bytes.toString('base64'), mimeType, filename }
}

function throwIfGeminiWebUploadAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new GeminiWebRpcError(499, 'Gemini Web turn cancelled', 'ABORTED')
}

function geminiWebUploadAuthorization(cookies: ReadonlyArray<{ name: string; value: string }>): string {
  const nowSec = Math.floor((Date.now() + serverClockOffsetMs) / 1000)
  const header = buildGeminiWebSapisidHeader(cookies, nowSec)
  if (!header) throw new GeminiWebRpcError(401, '需要重新登录 Gemini 网页版', 'CREDENTIALS_MISSING')
  return header
}

function mapGeminiWebUploadHttpError(status: number): GeminiWebRpcError {
  const limitMb = GEMINI_WEB_MAX_IMAGE_BYTES / (1024 * 1024)
  if (status === 401 || status === 403) {
    return new GeminiWebRpcError(status, `Gemini 网页版拒绝了图片上传（HTTP ${status}），请重新登录`, 'UPLOAD_UNAUTHORIZED')
  }
  if (status === 413) {
    return new GeminiWebRpcError(413, `图片超过 Gemini 网页版 ${limitMb} MB 上传上限`, 'TOO_LARGE')
  }
  if (status === 415) {
    return new GeminiWebRpcError(415, 'Gemini 网页版目前仅支持发送图片附件（PNG、JPEG、WebP、GIF）', 'UNSUPPORTED_TYPE')
  }
  if (status === 429) {
    return new GeminiWebRpcError(429, 'Gemini 网页版图片上传过于频繁（HTTP 429），请稍后再试', 'RATE_LIMITED')
  }
  return new GeminiWebRpcError(status || 502, `Gemini 网页版图片上传失败（HTTP ${status}）`, 'UPLOAD_FAILED')
}

async function uploadOneGeminiWebImage(
  accountId: string,
  prepared: PreparedGeminiWebSession,
  item: { name: string; mimeType: GeminiWebSupportedImageMime },
  bytes: Uint8Array,
  signal: AbortSignal
): Promise<string> {
  const postUpload = async (url: string, command: 'start' | 'upload, finalize', body?: Uint8Array): Promise<Response> => {
    throwIfGeminiWebUploadAborted(signal)
    const cookies = await getPartitionCookies(accountId)
    const authorization = geminiWebUploadAuthorization(cookies)
    const deadline = AbortSignal.timeout(UPLOAD_TIMEOUT_MS)
    try {
      return await prepared.ses.fetch(url, {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        headers: buildGeminiWebUploadHeaders({
          userAgent: prepared.userAgent,
          authorization,
          command,
          mimeType: item.mimeType,
          contentLength: bytes.byteLength
        }),
        ...(body ? { body } : {}),
        signal: AbortSignal.any([signal, deadline])
      })
    } catch (error) {
      throwIfGeminiWebUploadAborted(signal)
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new GeminiWebRpcError(504, 'Gemini 网页版图片上传超时，请检查网络或账号代理后重试', 'NETWORK')
      }
      const msg = error instanceof Error ? error.message : String(error)
      throw new GeminiWebRpcError(504, `Gemini 网页版图片上传失败：${msg}`, 'NETWORK')
    }
  }

  const startRes = await postUpload(buildGeminiWebUploadStartUrl(prepared.authUser), 'start')
  observeServerClock(startRes.headers)
  if (!startRes.ok) {
    void startRes.body?.cancel().catch(() => undefined)
    if (startRes.status === 401 || startRes.status === 403) invalidateGeminiWebBootstrap(accountId)
    throw mapGeminiWebUploadHttpError(startRes.status)
  }
  const uploadStatus = startRes.headers.get('x-goog-upload-status')
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  void startRes.body?.cancel().catch(() => undefined)
  throwIfGeminiWebUploadAborted(signal)
  if ((uploadStatus && uploadStatus.trim().toLowerCase() !== 'active') || !uploadUrl) {
    throw new GeminiWebRpcError(502, 'Gemini 网页版图片上传未返回有效的文件引用', 'UPLOAD_PROTOCOL')
  }
  if (!isAllowedGeminiWebUploadUrl(uploadUrl)) {
    throw new GeminiWebRpcError(502, 'Gemini 网页版图片上传返回了不在允许列表中的上传地址', 'UPLOAD_HOST_BLOCKED')
  }

  const finalRes = await postUpload(uploadUrl, 'upload, finalize', bytes)
  observeServerClock(finalRes.headers)
  if (!finalRes.ok) {
    void finalRes.body?.cancel().catch(() => undefined)
    if (finalRes.status === 401 || finalRes.status === 403) invalidateGeminiWebBootstrap(accountId)
    throw mapGeminiWebUploadHttpError(finalRes.status)
  }
  let rawBody: string
  try {
    rawBody = await withDeadline(finalRes.text(), AbortSignal.any([signal, AbortSignal.timeout(RPC_TIMEOUT_MS)]))
  } catch (error) {
    throwIfGeminiWebUploadAborted(signal)
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new GeminiWebRpcError(504, 'Gemini 网页版图片上传超时，请检查网络或账号代理后重试', 'NETWORK')
    }
    const msg = error instanceof Error ? error.message : String(error)
    throw new GeminiWebRpcError(504, `Gemini 网页版图片上传失败：${msg}`, 'NETWORK')
  }
  throwIfGeminiWebUploadAborted(signal)
  const fileId = parseGeminiWebUploadResponse(rawBody, finalRes.headers.get('x-goog-upload-status'))
  if (!fileId) {
    throw new GeminiWebRpcError(502, 'Gemini 网页版图片上传未返回有效的文件引用', 'UPLOAD_PROTOCOL')
  }
  return fileId
}

/**
 * Uploads image attachments via Google's resumable `content-push.googleapis.com/upload/`
 * (`push-id: feeds/upload`, `x-tenant-id: bard-storage`) inside the account's partition
 * (`ses.fetch` + `SAPISIDHASH` signed for `https://gemini.google.com`).
 * Validates every attachment (including magic bytes) before sending any bytes.
 */
export async function uploadGeminiWebAttachments(
  accountId: string,
  attachments: ReadonlyArray<GeminiWebOutgoingAttachment>,
  opts?: { authUser?: string; signal?: AbortSignal }
): Promise<GeminiWebAttachmentRef[]> {
  const preflight = validateGeminiWebAttachments(attachments)
  if (!preflight.ok) {
    throw new GeminiWebRpcError(preflight.failure.status, preflight.failure.message, preflight.failure.code)
  }
  if (preflight.items.length === 0) return []
  const signal = opts?.signal ?? new AbortController().signal
  throwIfGeminiWebUploadAborted(signal)
  const prepared = await prepareGeminiWebSession(accountId, opts?.authUser)
  if (!prepared) throw new GeminiWebRpcError(401, '需要重新登录 Gemini 网页版', 'CREDENTIALS_MISSING')
  return uploadGeminiWebAttachmentsWithSession(accountId, prepared, preflight.items, signal)
}

async function uploadGeminiWebAttachmentsWithSession(
  accountId: string,
  prepared: PreparedGeminiWebSession,
  items: ReadonlyArray<{ name: string; mimeType: GeminiWebSupportedImageMime; size: number; dataBase64: string }>,
  signal: AbortSignal,
  onUploadStart?: () => void
): Promise<GeminiWebAttachmentRef[]> {
  const decoded: Array<{ item: { name: string; mimeType: GeminiWebSupportedImageMime }; bytes: Uint8Array }> = []
  for (const item of items) {
    throwIfGeminiWebUploadAborted(signal)
    const bytes = new Uint8Array(Buffer.from(item.dataBase64, 'base64'))
    const verified = validateGeminiWebAttachments([item], [bytes])
    if (!verified.ok) {
      throw new GeminiWebRpcError(verified.failure.status, verified.failure.message, verified.failure.code)
    }
    decoded.push({ item: verified.items[0]!, bytes })
  }
  if (decoded.length === 0) return []
  onUploadStart?.()
  const refs: GeminiWebAttachmentRef[] = []
  for (const { item, bytes } of decoded) {
    const fileId = await uploadOneGeminiWebImage(accountId, prepared, item, bytes, signal)
    refs.push({ fileId, name: item.name, mimeType: item.mimeType })
  }
  return refs
}

export interface SendGeminiWebMessageParams {
  accountId: string
  conversationId: string
  sessionId?: string
  text: string
  attachments?: ReadonlyArray<GeminiWebOutgoingAttachment>
  clientMessageId?: string
  gemId?: string
  onEvent: (event: GeminiWebTurnEvent) => void
}

/**
 * Starts a `StreamGenerate` turn and streams chunks via `onEvent`.
 * Resolves once the HTTP stream has been accepted (or rejects pre-acceptance on
 * HTTP errors); turn completion arrives as `{ type: 'stream', done: true }`.
 */
export async function sendAndStreamGeminiWebMessage(
  params: SendGeminiWebMessageParams
): Promise<{ sessionId: string; messageId: string }> {
  const { accountId, conversationId, text } = params
  const attachments = params.attachments ?? []
  if (!text.trim() && attachments.length === 0) throw new GeminiWebRpcError(400, 'Gemini 网页版消息内容不能为空')
  const preflight = validateGeminiWebAttachments(attachments)
  if (!preflight.ok) {
    throw new GeminiWebRpcError(preflight.failure.status, preflight.failure.message, preflight.failure.code)
  }
  const messageId = params.clientMessageId || randomUUID()
  cancelGeminiWebRun(accountId)

  const controller = new AbortController()
  const sessionId = params.sessionId?.trim() ? normalizeGeminiWebConversationId(params.sessionId) : ''

  const run: ActiveRun = {
    controller,
    sessionId: sessionId || undefined,
    cancel: () => params.onEvent({
      type: 'stream', accountId, conversationId, sessionId: run.sessionId, messageId,
      text: '', done: true, error: { status: 499, message: 'Gemini Web turn cancelled' }
    })
  }
  activeRuns.set(accountId, run)
  const ownsRun = () => activeRuns.get(accountId) === run && !controller.signal.aborted
  const onEvent: SendGeminiWebMessageParams['onEvent'] = (event) => {
    if (ownsRun()) params.onEvent(event)
  }

  const prefs = getGeminiWebAccountPrefs(accountId)
  const gemId = params.gemId ?? prefs.gemId

  try {
    let cursor: GeminiWebTurnCursor | undefined = sessionId ? sessionCursors.get(cursorKey(accountId, sessionId)) : undefined
    if (sessionId && !cursor) {
      const history = await fetchGeminiWebConversation(accountId, sessionId)
      controller.signal.throwIfAborted()
      cursor = history.lastTurn
    }

    const { bootstrap, authUser } = await fetchGeminiWebBootstrap(accountId, {
      gemId,
      signal: controller.signal
    })
    controller.signal.throwIfAborted()
    const prepared = await prepareGeminiWebSession(accountId, authUser)
    if (!prepared) throw new GeminiWebRpcError(401, 'Not signed in to Gemini Web', 'CREDENTIALS_MISSING')

    const uploadedAttachments = preflight.items.length > 0
      ? await uploadGeminiWebAttachmentsWithSession(accountId, prepared, preflight.items, controller.signal, () => {
        onEvent({
          type: 'activity',
          accountId,
          messageId,
          activityCode: 'uploading',
          activityText: null,
          busy: true
        })
      })
      : []

    const clientTurnId = randomUUID().toUpperCase()
    const url = buildGeminiWebStreamGenerateUrl({
      bootstrap,
      authUser,
      requestId: (reqIdCounter += 1000)
    })
    const payload = buildStreamGeneratePayload({
      text,
      attachments: uploadedAttachments,
      conversationId: cursor?.conversationId || sessionId || undefined,
      responseId: cursor?.responseId || undefined,
      candidateId: cursor?.candidateId || undefined,
      gemId,
      language: bootstrap.language,
      clientTurnId
    })

    onEvent({
      type: 'activity',
      accountId,
      messageId,
      activityCode: 'thinking',
      activityText: null,
      busy: true
    })

    const connectDeadline = AbortSignal.timeout(RPC_TIMEOUT_MS)
    let response: Response
    try {
      response = await prepared.ses.fetch(url, {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        headers: {
          ...buildGeminiWebRpcHeaders(prepared.userAgent),
          'x-goog-ext-525005358-jspb': JSON.stringify([clientTurnId, 1]),
          Accept: 'text/plain, */*'
        },
        body: buildStreamGenerateBody(payload, bootstrap.atToken),
        signal: AbortSignal.any([controller.signal, connectDeadline])
      })
    } catch (error) {
      if (controller.signal.aborted) throw new GeminiWebRpcError(499, 'Gemini Web turn cancelled')
      const msg = error instanceof Error && error.name === 'TimeoutError'
        ? 'Gemini Web StreamGenerate timed out'
        : error instanceof Error ? error.message : String(error)
      throw new GeminiWebRpcError(504, msg, 'NETWORK')
    }
    observeServerClock(response.headers)
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      if (response.status === 401 || response.status === 403) invalidateGeminiWebBootstrap(accountId)
      if (response.status === 429) throw new GeminiWebRpcError(429, 'Gemini Web rate limit reached (HTTP 429)', 'RATE_LIMITED')
      throw new GeminiWebRpcError(response.status, `Gemini Web StreamGenerate HTTP ${response.status}`)
    }
    if (!response.body) throw new GeminiWebRpcError(502, 'Gemini Web stream has no response body')

    void consumeGeminiWebStream({
      accountId,
      conversationId,
      initialSessionId: sessionId,
      messageId,
      promptText: text,
      body: response.body,
      run,
      signal: controller.signal,
      onEvent
    }).catch((error: unknown) => {
      if (!ownsRun()) return
      const status = error instanceof GeminiWebRpcError ? error.status
        : error instanceof Error && error.name === 'TimeoutError' ? 504 : 502
      const message = status === 504 ? 'Gemini Web timed out while streaming its response'
        : error instanceof Error ? error.message : String(error)
      onEvent({
        type: 'stream', accountId, conversationId, sessionId: run.sessionId, messageId,
        text: '', done: true, error: { status, message }
      })
    }).finally(() => {
      if (activeRuns.get(accountId) === run) activeRuns.delete(accountId)
    })

    return { sessionId, messageId }
  } catch (error) {
    onEvent({ type: 'activity', accountId, messageId, activityCode: 'idle', activityText: null, busy: false })
    if (activeRuns.get(accountId) === run) activeRuns.delete(accountId)
    throw error
  }
}

async function consumeGeminiWebStream(opts: {
  accountId: string
  conversationId: string
  initialSessionId: string
  messageId: string
  promptText: string
  body: ReadableStream<Uint8Array>
  run: ActiveRun
  signal: AbortSignal
  onEvent: (event: GeminiWebTurnEvent) => void
}): Promise<void> {
  const { accountId, conversationId, messageId, body, run, signal, onEvent } = opts
  const accumulator = new GeminiWebStreamAccumulator()
  const parser = new GeminiWebBatchexecuteParser()
  const transport = new AbortController()
  const streamSignal = AbortSignal.any([signal, transport.signal])
  const withIdle = <T>(op: Promise<T>) =>
    withDeadline(op, AbortSignal.any([streamSignal, AbortSignal.timeout(STREAM_IDLE_TIMEOUT_MS)]))
  const overallDeadline = AbortSignal.timeout(TURN_TIMEOUT_MS)
  const overallSignal = AbortSignal.any([streamSignal, overallDeadline])

  let accepted = false
  let lastText = ''
  let lastMetaSig = ''
  let replyId = ''
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined

  const markAccepted = (sid: string) => {
    if (sid) {
      run.sessionId = sid
      knownAccounts.add(accountId)
    }
    if (accepted) return
    accepted = true
    onEvent({
      type: 'accepted',
      accountId,
      conversationId,
      sessionId: run.sessionId,
      messageId
    })
  }

  const publish = (done: boolean) => {
    const snap = accumulator.snapshot(done)
    if (!snap) return
    if (snap.conversationId) markAccepted(snap.conversationId)
    if (!replyId) {
      replyId = snap.candidateId.startsWith('rc_') ? `geminiweb_${snap.candidateId}` : `geminiweb_reply_${messageId}`
    }
    const metaSig = JSON.stringify([snap.thought, snap.tools, snap.media])
    if (!done && snap.text === lastText && metaSig === lastMetaSig) return
    if (snap.text.length > lastText.length || done) lastText = snap.text
    lastMetaSig = metaSig
    if (done && snap.conversationId && snap.candidateId.startsWith('rc_')) {
      sessionCursors.set(cursorKey(accountId, snap.conversationId), {
        conversationId: snap.conversationId,
        responseId: snap.responseId,
        candidateId: snap.candidateId
      })
    }
    onEvent({
      type: 'stream',
      accountId,
      conversationId,
      sessionId: snap.conversationId || run.sessionId || opts.initialSessionId,
      messageId,
      replyId,
      text: snap.text,
      done,
      thought: snap.thought,
      tools: snap.tools.length > 0 ? snap.tools : undefined,
      media: snap.media.length > 0 ? snap.media : undefined,
      richWidgets: snap.richWidgets.length > 0 ? snap.richWidgets : undefined
    })
  }

  let recoveryAttempted = false

  const toStreamRpcError = (event: Extract<import('./geminiWebProtocol').BatchexecuteEvent, { kind: 'error' }>): GeminiWebRpcError => {
    const status = event.code === 16 || event.code === 401 ? 401
      : event.code === 7 || event.code === 403 ? 403
        : event.code === 8 || event.code === 429 ? 429 : 502
    if (status === 401 || status === 403) invalidateGeminiWebBootstrap(accountId)
    return new GeminiWebRpcError(status, event.message)
  }

  const handleChunk = (chunk: string) => {
    for (const event of parser.push(chunk)) {
      overallSignal.throwIfAborted()
      if (event.kind === 'error') {
        throw toStreamRpcError(event)
      }
      accumulator.push(event.payload)
      markAccepted(run.sessionId || accumulator.snapshot(false)?.conversationId || '')
      publish(false)
    }
  }

  try {
    reader = body.getReader()
    const decoder = new TextDecoder()
    for (;;) {
      const { value, done } = await withIdle(reader.read())
      overallSignal.throwIfAborted()
      if (done) {
        const tail = decoder.decode()
        if (tail) handleChunk(tail)
        for (const event of parser.finish()) {
          if (event.kind === 'error') throw toStreamRpcError(event)
          accumulator.push(event.payload)
        }
        break
      }
      if (value) handleChunk(decoder.decode(value, { stream: true }))
    }
    const finalSnap = accumulator.snapshot(true)
    const hasFinalContent = Boolean(finalSnap && (finalSnap.text || finalSnap.media.length > 0 || finalSnap.tools.length > 0))
    if (!hasFinalContent) {
      recoveryAttempted = true
      const recovered = await recoverGeminiWebReplyFromHistory(accountId, conversationId, messageId, run.sessionId, opts.promptText, replyId, overallSignal)
      if (recovered) {
        markAccepted(run.sessionId || '')
        onEvent(recovered)
        return
      }
      if (!finalSnap || (!finalSnap.conversationId && !finalSnap.text && !finalSnap.media.length && !finalSnap.tools.length)) {
        const emptyError = new GeminiWebRpcError(502, 'Gemini Web returned no StreamGenerate payload')
        if (!accepted) throw emptyError
        onEvent({
          type: 'stream', accountId, conversationId, sessionId: run.sessionId, messageId,
          text: '', done: true, error: { status: emptyError.status, message: emptyError.message }
        })
        return
      }
    }
    markAccepted(run.sessionId || '')
    publish(true)
  } catch (error) {
    if (signal.aborted) throw error
    if (error instanceof GeminiWebRpcError && (error.status === 401 || error.status === 403 || error.status === 429)) {
      throw error
    }
    if (accepted && run.sessionId && !recoveryAttempted) {
      const recovered = await recoverGeminiWebReplyFromHistory(accountId, conversationId, messageId, run.sessionId, opts.promptText, replyId, signal)
        .catch(() => null)
      if (recovered) {
        onEvent(recovered)
        return
      }
    }
    throw error
  } finally {
    transport.abort()
    if (reader) {
      try {
        void reader.cancel().catch(() => undefined)
      } finally {
        reader.releaseLock()
      }
    } else if (!body.locked) {
      void body.cancel().catch(() => undefined)
    }
  }
}

/**
 * Fallback when the streaming transport closes early or omits frames: read the
 * conversation's own bootstrap history and emit the assistant turn after our prompt.
 */
async function recoverGeminiWebReplyFromHistory(
  accountId: string,
  conversationId: string,
  messageId: string,
  sessionId: string | undefined,
  promptText: string,
  fallbackReplyId: string,
  signal: AbortSignal
): Promise<GeminiWebTurnEvent | null> {
  if (!sessionId) return null
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted()
    if (attempt > 0) await sleep(1200 * attempt, undefined, { signal })
    const transcript = await fetchGeminiWebConversation(accountId, sessionId)
    signal.throwIfAborted()
    const normalizedPrompt = promptText.trim()
    const promptIdx = transcript.messages.findLastIndex((m) =>
      m.role === 'user' &&
      (normalizedPrompt ? m.text.trim() === normalizedPrompt : !m.text.trim() && Boolean(m.media?.length))
    )
    if (promptIdx < 0) continue
    const reply = transcript.messages.slice(promptIdx + 1).find((m) => m.role === 'assistant' && (m.text || m.media?.length))
    if (!reply) continue
    return {
      type: 'stream',
      accountId,
      conversationId,
      sessionId,
      messageId,
      replyId: fallbackReplyId || (reply.id.startsWith('rc_') ? `geminiweb_${reply.id}` : reply.id),
      text: reply.text,
      done: true,
      thought: reply.thought,
      tools: reply.tools,
      media: reply.media,
      richWidgets: reply.richWidgets
    }
  }
  return null
}
