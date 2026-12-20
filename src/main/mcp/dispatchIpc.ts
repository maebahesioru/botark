import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import {
  DISPATCH_MCP_CHANNEL,
  type DispatchAgentTarget,
  type DispatchMcpRequest,
  type DispatchMcpStateView
} from '@shared/dispatchMcp'
import { nativeDisplayCopy } from '../nativeDisplayCopy'
import { startCloudflaredQuickTunnel } from './cloudflaredTunnel'
import { listGrokAgentsForAccounts, runDelegatedGrokTask } from './dispatchGrok'
import {
  generateDispatchToken,
  hashDispatchToken,
  startDispatchMcpServer,
  type RunningDispatchServer
} from './dispatchServer'
import { loadDispatchMcpConfig, sanitizeDispatchTargets, saveDispatchMcpConfig, type StoredDispatchMcpConfig } from './dispatchStore'

const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000
const LOOPBACK_HOST = '127.0.0.1'
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i
const MIN_ENV_TOKEN_LEN = 16

/**
 * Optional environment variables for server / headless deployments (ignored for manual UI starts):
 * - `BOTARK_DISPATCH_AUTOSTART=1` — start automatically when the app is ready (no tunnel unless enabled below).
 * - `BOTARK_DISPATCH_PERSISTENT=1` — disable idle auto-shutdown and omit `expiresAt`.
 * - `BOTARK_DISPATCH_IDLE_TIMEOUT_MS=<ms>` — validated non-negative integer (`0` = persistent, `> 0` = custom idle timeout).
 * - `BOTARK_DISPATCH_HOST` — listener bind address (defaults to `127.0.0.1`).
 * - `BOTARK_DISPATCH_PORT` — fixed listener port (`1..65535`; invalid/unset uses an ephemeral port).
 * - `BOTARK_DISPATCH_TOKEN_SHA256` (preferred 64-char hex digest) or `BOTARK_DISPATCH_TOKEN` (>= 16 chars, hashed in memory only).
 * - `BOTARK_DISPATCH_TUNNEL=1` — opt in to starting a `cloudflared` quick tunnel during headless autostart
 *   (intentionally skips the desktop confirmation dialog).
 */
export interface DispatchServerEnvConfig {
  autostart: boolean
  persistent: boolean
  tunnel: boolean
  host: string
  port: number
  /** Custom idle timeout in milliseconds parsed from `BOTARK_DISPATCH_IDLE_TIMEOUT_MS` (`0` = persistent). */
  idleTimeoutMs?: number
  /** Pre-hashed or in-memory SHA-256 digest derived from env; plaintext is never persisted or logged. */
  tokenSha256?: string
  /** Warning if an env token was supplied but rejected (e.g. too short). */
  tokenWarning?: string
  /** Validation warnings for any ignored env values. */
  warnings: string[]
}

function isEnvTruthy(raw: string | undefined): boolean {
  return Boolean(raw && /^(1|true|yes|on)$/i.test(raw.trim()))
}

export function readDispatchServerEnvConfig(
  env: Readonly<Record<string, string | undefined>> = process.env
): DispatchServerEnvConfig {
  const warnings: string[] = []
  const rawPort = env['BOTARK_DISPATCH_PORT']?.trim()
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : 0
  const port =
    rawPort && /^\d+$/.test(rawPort) && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65_535
      ? parsedPort
      : 0
  if (rawPort && port === 0) {
    warnings.push('BOTARK_DISPATCH_PORT must be an integer between 1 and 65535; ignoring.')
  }

  const host = env['BOTARK_DISPATCH_HOST']?.trim() || LOOPBACK_HOST
  const rawIdle = env['BOTARK_DISPATCH_IDLE_TIMEOUT_MS']?.trim()
  let parsedIdleTimeoutMs: number | undefined
  if (rawIdle) {
    const n = Number(rawIdle)
    if (/^\d+$/.test(rawIdle) && Number.isSafeInteger(n) && n >= 0) {
      parsedIdleTimeoutMs = n
    } else {
      warnings.push('BOTARK_DISPATCH_IDLE_TIMEOUT_MS must be a non-negative integer; ignoring.')
    }
  }
  const persistent = isEnvTruthy(env['BOTARK_DISPATCH_PERSISTENT']) || parsedIdleTimeoutMs === 0

  let tokenSha256: string | undefined
  let tokenWarning: string | undefined
  const envHash = env['BOTARK_DISPATCH_TOKEN_SHA256']?.trim()
  const envToken = env['BOTARK_DISPATCH_TOKEN']?.trim()
  if (envHash) {
    if (SHA256_HEX_RE.test(envHash)) {
      tokenSha256 = envHash.toLowerCase()
    } else {
      tokenWarning = 'BOTARK_DISPATCH_TOKEN_SHA256 must be a 64-character hex SHA-256 digest; ignoring.'
      warnings.push(tokenWarning)
    }
  } else if (envToken) {
    if (envToken.length >= MIN_ENV_TOKEN_LEN) {
      tokenSha256 = hashDispatchToken(envToken)
    } else {
      tokenWarning = `BOTARK_DISPATCH_TOKEN must be at least ${MIN_ENV_TOKEN_LEN} characters; ignoring.`
      warnings.push(tokenWarning)
    }
  }

  return {
    autostart: isEnvTruthy(env['BOTARK_DISPATCH_AUTOSTART']),
    persistent,
    tunnel: isEnvTruthy(env['BOTARK_DISPATCH_TUNNEL']),
    host,
    port,
    ...(parsedIdleTimeoutMs !== undefined ? { idleTimeoutMs: parsedIdleTimeoutMs } : {}),
    ...(tokenSha256 ? { tokenSha256 } : {}),
    ...(tokenWarning ? { tokenWarning } : {}),
    warnings
  }
}

interface ActiveConnector {
  server: RunningDispatchServer
  tunnel: ChildProcessByStdio<null, Readable, Readable> | null
  mcpUrl: string
  persistent: boolean
  idleTimeoutMs: number
  expiresAt?: number
  idleTimer: ReturnType<typeof setTimeout> | null
  /** SHA-256 hash committed after a headless server starts cleanly (memory only); cleared by explicit UI token rotation. */
  envTokenHash?: string
}

let cachedConfig: StoredDispatchMcpConfig | undefined
/** Kept only in main-process memory for the current session so the user can copy it; never logged or written to disk. */
let sessionToken: string | undefined
/** Last start/autostart failure surfaced in `stateView()` until a successful start or explicit stop. */
let lastRuntimeError: string | undefined
let active: ActiveConnector | undefined
let pendingStart: { generation: number; promise: Promise<DispatchMcpStateView> } | undefined
let stopGeneration = 0
let currentOwner: (() => BrowserWindow | null) | null = null
let tunnelEnabled = true
let idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS
let registered = false

function config(): StoredDispatchMcpConfig {
  if (!cachedConfig) cachedConfig = loadDispatchMcpConfig()
  return cachedConfig
}

function persist(next: StoredDispatchMcpConfig): void {
  saveDispatchMcpConfig(next)
  cachedConfig = next
}

function ensureSessionToken(): string {
  const cfg = config()
  if (sessionToken && cfg.tokenSha256 && hashDispatchToken(sessionToken) === cfg.tokenSha256) {
    return sessionToken
  }
  const token = generateDispatchToken()
  persist({
    ...cfg,
    tokenSha256: hashDispatchToken(token),
    tokenCreatedAtMs: Date.now()
  })
  sessionToken = token
  return token
}

function touchConnector(): void {
  if (!active) return
  if (active.idleTimer) {
    clearTimeout(active.idleTimer)
    active.idleTimer = null
  }
  if (active.persistent || active.idleTimeoutMs <= 0) {
    active.expiresAt = undefined
    return
  }
  active.expiresAt = Date.now() + active.idleTimeoutMs
  active.idleTimer = setTimeout(() => {
    void stopDispatchConnector()
  }, active.idleTimeoutMs)
  active.idleTimer.unref?.()
}

function stateView(opts: { includeToken?: boolean; error?: string } = {}): DispatchMcpStateView {
  const cfg = config()
  const envHash = active?.envTokenHash
  const error = opts.error ?? (!active ? lastRuntimeError : undefined)
  return {
    config: {
      allowedTargets: cfg.allowedTargets,
      confirmEachTask: cfg.confirmEachTask,
      hasToken: Boolean(envHash || cfg.tokenSha256),
      ...(cfg.tokenCreatedAtMs ? { tokenCreatedAtMs: cfg.tokenCreatedAtMs } : {})
    },
    runtime: {
      running: Boolean(active),
      ...(active ? { mcpUrl: active.mcpUrl } : {}),
      ...(active?.expiresAt !== undefined ? { expiresAt: active.expiresAt } : {}),
      ...(error ? { error } : {})
    },
    ...(opts.includeToken && sessionToken && !envHash ? { token: sessionToken } : {})
  }
}

async function confirmPublicTunnel(owner: BrowserWindow, agentCount: number): Promise<boolean> {
  const idleMinutes = Math.max(1, Math.round(idleTimeoutMs / 60_000))
  const choice = await dialog.showMessageBox(owner, {
    type: 'question',
    message: nativeDisplayCopy(
      '为 ChatGPT / Dot 开启 BotArk 跨平台调度连接器？',
      'Enable the BotArk dispatch connector for ChatGPT / Dot?'
    ),
    detail:
      nativeDisplayCopy(
        '开启后将通过临时 HTTPS 隧道（trycloudflare.com）发布一个专用 MCP 连接器，供你在 ChatGPT / Dot 私聊中把任务委派给已授权的 {0} 个 Grok Bot 智能体。\n\n',
        'This publishes a dedicated MCP connector through a temporary HTTPS tunnel (trycloudflare.com) so you can delegate tasks from a ChatGPT / Dot private chat to your {0} allowed Grok Bot agents.\n\n',
        [agentCount]
      ) +
      nativeDisplayCopy(
        '• 仅允许访问你在设置中勾选的智能体，每次任务都在全新独立对话中运行\n• 每个请求都必须携带随机 256 位 Bearer Token（本地仅存哈希）\n• 空闲 {0} 分钟后或点击停止、退出应用时自动关闭',
        '• Only the agents you checked in Settings are reachable; each task runs in a fresh, isolated conversation.\n• Every request requires a random 256-bit Bearer token (only its hash is stored on disk).\n• Closes automatically after {0} minutes of inactivity, when you click Stop, or when BotArk quits.',
        [idleMinutes]
      ),
    buttons: [
      nativeDisplayCopy('取消', 'Cancel'),
      nativeDisplayCopy('开启连接器', 'Enable connector')
    ],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  return choice.response === 1
}

async function confirmTaskDispatch(info: { agentName: string; task: string }): Promise<boolean> {
  const owner = currentOwner?.()
  if (!owner || owner.isDestroyed()) return false
  const preview = info.task.length > 1200 ? `${info.task.slice(0, 1200)}…` : info.task
  const choice = await dialog.showMessageBox(owner, {
    type: 'question',
    message: nativeDisplayCopy(
      'Dot / ChatGPT 请求委派任务给 {0}',
      'Dot / ChatGPT wants to delegate a task to {0}',
      [info.agentName]
    ),
    detail:
      nativeDisplayCopy(
        '以下内容将作为唯一消息发送到该智能体的一个全新对话：\n\n{0}\n\n允许发送本次任务？',
        'The following text will be sent as the only message in a fresh conversation with this agent:\n\n{0}\n\nSend this task?',
        [preview]
      ),
    buttons: [
      nativeDisplayCopy('拒绝', 'Decline'),
      nativeDisplayCopy('允许一次', 'Allow once')
    ],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  return choice.response === 1
}

async function listAllowedAgents(targets: readonly DispatchAgentTarget[]) {
  if (targets.length === 0) return []
  const allowedKeys = new Set(targets.map((t) => `${t.accountId}:${t.agentId}`))
  const accountIds = [...new Set(targets.map((t) => t.accountId))]
  const agents = await listGrokAgentsForAccounts(accountIds)
  return agents.filter((agent) => allowedKeys.has(`${agent.accountId}:${agent.agentId}`))
}

async function startConnectorInternal(
  owner: BrowserWindow | null,
  generation: number,
  options: { envConfig?: DispatchServerEnvConfig; headless?: boolean } = {}
): Promise<DispatchMcpStateView> {
  const isCurrent = (): boolean => generation === stopGeneration
  const isHeadless = options.headless === true
  const cfg = config()
  // Apply env overrides strictly for headless autostart; manual UI starts always use explicit desktop defaults.
  const envCfg = isHeadless ? (options.envConfig ?? readDispatchServerEnvConfig()) : undefined
  const host = envCfg?.host ?? LOOPBACK_HOST
  const port = envCfg?.port ?? 0
  const useTunnel = envCfg ? envCfg.tunnel : tunnelEnabled
  const effectiveIdleTimeoutMs = envCfg
    ? (envCfg.persistent ? 0 : (envCfg.idleTimeoutMs ?? idleTimeoutMs))
    : idleTimeoutMs
  const persistent = Boolean(envCfg?.persistent || effectiveIdleTimeoutMs <= 0)

  const failStart = (error: string): DispatchMcpStateView => {
    lastRuntimeError = error
    return stateView({ error })
  }

  if (cfg.allowedTargets.length === 0) {
    return failStart(
      nativeDisplayCopy(
        '请先在下方勾选至少一个允许委派的 Grok Bot 智能体。',
        'Select at least one Grok Bot agent below before enabling the connector.'
      )
    )
  }
  if (active) {
    touchConnector()
    const hasEnvToken = Boolean(active.envTokenHash)
    if (!hasEnvToken) ensureSessionToken()
    return stateView({ includeToken: !hasEnvToken })
  }

  if (useTunnel && !isHeadless) {
    if (!owner) {
      return failStart(nativeDisplayCopy('已取消开启跨平台调度连接器。', 'Connector setup was canceled.'))
    }
    const approved = await confirmPublicTunnel(owner, cfg.allowedTargets.length)
    if (!isCurrent()) return stateView()
    if (!approved) {
      return failStart(nativeDisplayCopy('已取消开启跨平台调度连接器。', 'Connector setup was canceled.'))
    }
  }

  // Commit the env token onto `active` only after the listener (and optional tunnel) start cleanly.
  const candidateEnvTokenHash = isHeadless ? envCfg?.tokenSha256 : undefined
  if (isHeadless) {
    if (!candidateEnvTokenHash && !cfg.tokenSha256) {
      return failStart(
        'Set BOTARK_DISPATCH_TOKEN_SHA256 (or configure a token in Settings) before enabling headless autostart.'
      )
    }
  } else {
    ensureSessionToken()
  }

  let connector: ActiveConnector | undefined
  let server: RunningDispatchServer
  try {
    server = await startDispatchMcpServer({
      getTokenHash: () =>
        (connector && active === connector ? connector.envTokenHash : candidateEnvTokenHash) ?? config().tokenSha256,
      getAllowlist: () => config().allowedTargets,
      listAgents: listAllowedAgents,
      runTask: runDelegatedGrokTask,
      shouldConfirmTask: () => config().confirmEachTask,
      confirmTask: confirmTaskDispatch,
      host,
      port,
      onActivity: touchConnector
    })
  } catch (error) {
    return failStart(error instanceof Error ? error.message : String(error))
  }

  let tunnel: ChildProcessByStdio<null, Readable, Readable> | null = null
  let mcpUrl = server.mcpUrl
  if (useTunnel) {
    try {
      const handle = await startCloudflaredQuickTunnel(server.localUrl)
      tunnel = handle.proc
      mcpUrl = `${handle.publicUrl}/mcp`
    } catch (error) {
      await server.close()
      return failStart(error instanceof Error ? error.message : String(error))
    }
  }
  if (!isCurrent()) {
    try {
      tunnel?.kill()
    } catch {
      /* ignore */
    }
    await server.close()
    return stateView()
  }

  lastRuntimeError = undefined
  connector = {
    server,
    tunnel,
    mcpUrl,
    persistent,
    idleTimeoutMs: effectiveIdleTimeoutMs,
    ...(persistent ? {} : { expiresAt: Date.now() + effectiveIdleTimeoutMs }),
    idleTimer: null,
    ...(candidateEnvTokenHash ? { envTokenHash: candidateEnvTokenHash } : {})
  }
  active = connector
  tunnel?.once('exit', () => {
    if (active === connector) void stopDispatchConnector()
  })
  touchConnector()
  return stateView({ includeToken: !connector.envTokenHash })
}

/**
 * Start the dispatch MCP server automatically in Linux server / headless deployments
 * when `BOTARK_DISPATCH_AUTOSTART=1` is set. Defaults to loopback-only with no tunnel.
 */
export async function maybeStartDispatchConnectorFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<DispatchMcpStateView | null> {
  const envCfg = readDispatchServerEnvConfig(env)
  for (const warning of envCfg.warnings) {
    console.warn(`[dispatch] ${warning}`)
  }
  if (!envCfg.autostart) return null
  if (pendingStart && pendingStart.generation === stopGeneration) return pendingStart.promise

  const generation = stopGeneration
  const run = startConnectorInternal(currentOwner?.() ?? null, generation, { envConfig: envCfg, headless: true })
    .then((view) => {
      if (view.runtime.running && active) {
        console.info(
          `[dispatch] listening on ${active.mcpUrl} (health: ${active.server.healthUrl}, persistent=${active.persistent})`
        )
      } else if (view.runtime.error) {
        lastRuntimeError = view.runtime.error
        console.warn(`[dispatch] autostart skipped: ${view.runtime.error}`)
      }
      return view
    })
    .catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error)
      lastRuntimeError = msg
      console.error(`[dispatch] autostart failed: ${msg}`)
      return stateView({ error: msg })
    })
    .finally(() => {
      if (pendingStart?.promise === run) pendingStart = undefined
    })
  pendingStart = { generation, promise: run }
  return run
}

export async function stopDispatchConnector(opts: { awaitPending?: boolean } = {}): Promise<void> {
  stopGeneration += 1
  lastRuntimeError = undefined
  const inflightStart = pendingStart?.promise
  const connector = active
  active = undefined
  if (connector) {
    if (connector.idleTimer) clearTimeout(connector.idleTimer)
    try {
      connector.tunnel?.kill()
    } catch {
      /* ignore */
    }
    await connector.server.close()
  }
  if (opts.awaitPending && inflightStart) {
    await inflightStart.catch(() => undefined)
  }
}

export function registerDispatchMcpIpc(owner: () => BrowserWindow | null): void {
  currentOwner = owner
  if (registered) return
  registered = true

  ipcMain.handle(DISPATCH_MCP_CHANNEL, async (event, request: DispatchMcpRequest): Promise<DispatchMcpStateView> => {
    const win = owner()
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Desktop window required')
    }
    switch (request.op) {
      case 'getState':
        return stateView()
      case 'listAgents': {
        const agents = await listGrokAgentsForAccounts()
        return { ...stateView(), agents }
      }
      case 'setAllowlist': {
        const targets = sanitizeDispatchTargets(request.targets)
        persist({ ...config(), allowedTargets: targets })
        return stateView()
      }
      case 'setConfirmEachTask': {
        persist({ ...config(), confirmEachTask: Boolean(request.enabled) })
        return stateView()
      }
      case 'revealToken': {
        if (active?.envTokenHash) return stateView({ includeToken: false })
        const cfg = config()
        const matches = sessionToken && cfg.tokenSha256 && hashDispatchToken(sessionToken) === cfg.tokenSha256
        return stateView({ includeToken: Boolean(matches) })
      }
      case 'rotateToken': {
        // Explicit UI token rotation supersedes a running headless connector's env token in place.
        if (active) active.envTokenHash = undefined
        const token = generateDispatchToken()
        persist({ ...config(), tokenSha256: hashDispatchToken(token), tokenCreatedAtMs: Date.now() })
        sessionToken = token
        return stateView({ includeToken: true })
      }
      case 'start': {
        if (pendingStart && pendingStart.generation === stopGeneration) return pendingStart.promise
        const generation = stopGeneration
        const run = startConnectorInternal(win, generation).finally(() => {
          if (pendingStart?.promise === run) pendingStart = undefined
        })
        pendingStart = { generation, promise: run }
        return run
      }
      case 'stop': {
        await stopDispatchConnector()
        return stateView()
      }
      default:
        throw new Error('Unknown dispatch connector operation')
    }
  })
}

/** Test hooks */
export function setDispatchTunnelEnabled(enabled: boolean): void {
  tunnelEnabled = enabled
}

export function setDispatchIdleTimeoutMs(ms: number): void {
  idleTimeoutMs = ms
}

export function resetDispatchMcpForTests(): void {
  stopGeneration += 1
  pendingStart = undefined
  cachedConfig = undefined
  sessionToken = undefined
  lastRuntimeError = undefined
}
