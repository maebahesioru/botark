import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server as HttpServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult, type Tool } from '@modelcontextprotocol/sdk/types.js'
import type { DispatchAgentTarget, DispatchGrokAgentOption } from '@shared/dispatchMcp'
import { DispatchTaskRegistry } from './dispatchRegistry'
import { sharedMcpJsonSchemaValidator } from './mcpValidator'

const LOOPBACK_HOST = '127.0.0.1'
const MAX_REQUEST_BODY_BYTES = 256 * 1024
export const DISPATCH_MAX_TASK_CHARS = 32_000
export const DISPATCH_DEFAULT_WAIT_MS = 90_000
export const DISPATCH_MAX_WAIT_MS = 120_000
export const DISPATCH_CONFIRM_TIMEOUT_MS = 60_000

const DISPATCH_SERVER_INFO = { name: 'botark-dispatch', version: '1.0.0' } as const
const DISPATCH_TOOLS: Tool[] = [
  {
    name: 'list_agents',
    description:
      'List the BotArk / Grok Bot agents this connector is allowed to delegate tasks to. Returns { agents: [{ id, name, description }] }.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'delegate_task',
    description:
      'Delegate one self-contained task to an allowlisted BotArk / Grok Bot agent in a fresh, isolated conversation. ' +
      'Pass only the current task text in `task` (never forward chat history or private transcripts). ' +
      'Returns { task_id, status, result } when finished, or { task_id, status: "running" } if still working—poll get_task_result with that task_id.',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'The `id` of an agent returned by list_agents.' },
        task: { type: 'string', description: 'The self-contained task instruction to send to the agent.' }
      },
      required: ['agent_id', 'task'],
      additionalProperties: false
    }
  },
  {
    name: 'get_task_result',
    description:
      'Check the status and result of a task previously started with delegate_task. Returns { task_id, status, result? }.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: 'The task_id returned by delegate_task.' }
      },
      required: ['task_id'],
      additionalProperties: false
    }
  }
]

export interface DispatchServerDeps {
  getTokenHash: () => string | undefined
  getAllowlist: () => DispatchAgentTarget[]
  listAgents: (targets: DispatchAgentTarget[]) => Promise<DispatchGrokAgentOption[]>
  runTask: (target: DispatchAgentTarget, task: string, signal: AbortSignal) => Promise<string>
  shouldConfirmTask?: () => boolean
  confirmTask?: (info: { agentName: string; task: string }) => Promise<boolean>
  confirmTimeoutMs?: number
  registry?: DispatchTaskRegistry
  defaultWaitMs?: number
  maxWaitMs?: number
  /** Listener host (defaults to loopback `127.0.0.1`). */
  host?: string
  /** Listener port (`0` picks an ephemeral free port). */
  port?: number
  onActivity?: () => void
}

export interface RunningDispatchServer {
  readonly localUrl: string
  readonly mcpUrl: string
  readonly healthUrl: string
  readonly port: number
  close(): Promise<void>
}

/** Cryptographically random 256-bit Bearer token (base64url, 43 chars). */
export function generateDispatchToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashDispatchToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function verifyDispatchBearer(header: string | string[] | undefined, expectedHashHex: string | undefined): boolean {
  if (!expectedHashHex || typeof header !== 'string') return false
  const match = /^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(header.trim())
  if (!match) return false
  const suppliedHash = Buffer.from(hashDispatchToken(match[1]!), 'hex')
  const expectedHash = Buffer.from(expectedHashHex, 'hex')
  if (suppliedHash.length !== expectedHash.length) return false
  return timingSafeEqual(suppliedHash, expectedHash)
}

export function canonicalDispatchAgentId(accountId: string, agentId: string): string {
  return `${accountId.trim()}:${agentId.trim()}`
}

/**
 * Resolve a caller-supplied `agent_id` strictly against the allowlist.
 * Canonical `${accountId}:${agentId}` ids always match; a bare `agentId` is
 * accepted only when it uniquely identifies a single allowlisted target.
 */
export function resolveAllowedTarget(
  rawAgentId: unknown,
  allowlist: readonly DispatchAgentTarget[]
): DispatchAgentTarget | undefined {
  if (typeof rawAgentId !== 'string') return undefined
  const input = rawAgentId.trim()
  if (!input || input.length > 512) return undefined
  for (const target of allowlist) {
    if (canonicalDispatchAgentId(target.accountId, target.agentId) === input) {
      return { accountId: target.accountId, agentId: target.agentId }
    }
  }
  const matches = allowlist.filter((target) => target.agentId === input)
  if (matches.length === 1) {
    return { accountId: matches[0]!.accountId, agentId: matches[0]!.agentId }
  }
  return undefined
}

function jsonResult(payload: unknown, isError = false): CallToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: 'text', text: JSON.stringify(payload) }]
  }
}

function writeJson(res: import('node:http').ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.byteLength),
    'Cache-Control': 'no-store',
    ...headers
  })
  res.end(payload)
}

export async function startDispatchMcpServer(deps: DispatchServerDeps): Promise<RunningDispatchServer> {
  const registry = deps.registry ?? new DispatchTaskRegistry()
  const maxWaitMs = deps.maxWaitMs ?? DISPATCH_MAX_WAIT_MS
  const defaultWaitMs = Math.min(maxWaitMs, deps.defaultWaitMs ?? DISPATCH_DEFAULT_WAIT_MS)
  const confirmTimeoutMs = deps.confirmTimeoutMs ?? DISPATCH_CONFIRM_TIMEOUT_MS
  const host = deps.host?.trim() || LOOPBACK_HOST
  const port = deps.port ?? 0
  const startedAtMs = Date.now()
  const inFlight = new Map<string, AbortController>()
  let closed = false

  const handleToolCall = async (name: string, args: Record<string, unknown>): Promise<CallToolResult> => {
    if (name === 'list_agents') {
      const allowlist = deps.getAllowlist()
      if (allowlist.length === 0) return jsonResult({ agents: [] })
      const agents = await deps.listAgents(allowlist)
      return jsonResult({
        agents: agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          description: agent.description
        }))
      })
    }

    if (name === 'delegate_task') {
      if (closed) {
        return jsonResult(
          { error: 'server_closed', message: 'The BotArk connector is stopped.' },
          true
        )
      }
      const target = resolveAllowedTarget(args['agent_id'], deps.getAllowlist())
      if (!target) {
        return jsonResult(
          {
            error: 'agent_not_allowed',
            message: 'This agent_id is not in the BotArk connector allowlist. Call list_agents to see allowed agents.'
          },
          true
        )
      }
      const rawTask = args['task']
      const task = typeof rawTask === 'string' ? rawTask.trim() : ''
      if (!task || task.length > DISPATCH_MAX_TASK_CHARS) {
        return jsonResult(
          {
            error: 'invalid_task',
            message: `task must be a non-empty string up to ${DISPATCH_MAX_TASK_CHARS} characters.`
          },
          true
        )
      }

      if (deps.shouldConfirmTask?.() && deps.confirmTask) {
        let agentName = target.agentId
        try {
          const [matched] = await deps.listAgents([target])
          if (matched?.name) agentName = matched.name
        } catch {
          /* fall back to the id for the approval prompt */
        }
        if (closed) {
          return jsonResult(
            { error: 'server_closed', message: 'The BotArk connector was stopped before this task was confirmed.' },
            true
          )
        }
        let confirmTimer: ReturnType<typeof setTimeout> | undefined
        const approved = await Promise.race([
          deps.confirmTask({ agentName, task }).catch(() => false),
          new Promise<false>((resolve) => {
            confirmTimer = setTimeout(() => resolve(false), confirmTimeoutMs)
            confirmTimer.unref?.()
          })
        ]).finally(() => clearTimeout(confirmTimer))
        if (closed) {
          return jsonResult(
            { error: 'server_closed', message: 'The BotArk connector was stopped before this task was confirmed.' },
            true
          )
        }
        if (!approved) {
          return jsonResult(
            { error: 'declined', message: 'The user declined this task on the BotArk desktop.' },
            true
          )
        }
        if (!resolveAllowedTarget(canonicalDispatchAgentId(target.accountId, target.agentId), deps.getAllowlist())) {
          return jsonResult(
            {
              error: 'agent_not_allowed',
              message: 'This agent_id is not in the BotArk connector allowlist. Call list_agents to see allowed agents.'
            },
            true
          )
        }
      }

      const record = registry.create(target)
      const taskId = record.taskId
      const controller = new AbortController()
      inFlight.set(taskId, controller)
      const timeout = setTimeout(() => controller.abort(), maxWaitMs)
      timeout.unref?.()

      const execution = deps
        .runTask(target, task, controller.signal)
        .then((result) => {
          registry.complete(taskId, result)
        })
        .catch((error: unknown) => {
          const message = controller.signal.aborted
            ? 'Timed out waiting for the Grok agent reply.'
            : error instanceof Error
              ? error.message
              : String(error)
          registry.fail(taskId, message)
        })
        .finally(() => {
          clearTimeout(timeout)
          inFlight.delete(taskId)
        })

      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        execution,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, defaultWaitMs)
          timer.unref?.()
        })
      ])
      clearTimeout(timer)
      deps.onActivity?.()
      return jsonResult(registry.view(taskId) ?? { task_id: taskId, status: 'running' })
    }

    if (name === 'get_task_result') {
      const rawId = args['task_id']
      if (typeof rawId !== 'string' || !rawId.trim() || rawId.length > 128) {
        return jsonResult({ error: 'invalid_task_id', message: 'task_id must be a non-empty string.' }, true)
      }
      const view = registry.view(rawId.trim())
      if (!view) {
        return jsonResult({ task_id: rawId.trim(), status: 'not_found', error: 'Task not found or expired.' })
      }
      return jsonResult(view)
    }

    return jsonResult({ error: 'unknown_tool', message: `Unknown tool: ${name}` }, true)
  }

  const http: HttpServer = createServer((req, res) => {
    void (async () => {
      const pathname = (req.url ?? '/').split('?')[0]?.replace(/\/+$/, '') || '/'
      // Unauthenticated liveness probe for Docker/systemd/reverse proxies.
      // Intentionally omits tokens, accounts, and allowlist details, and does not reset idle timers.
      if (pathname === '/healthz') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          writeJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET, HEAD' })
          return
        }
        const body = {
          ok: true,
          service: 'botark-dispatch',
          uptime_ms: Math.max(0, Date.now() - startedAtMs),
          in_flight: inFlight.size
        }
        if (req.method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          res.end()
          return
        }
        writeJson(res, 200, body)
        return
      }

      if (req.headers.origin) {
        writeJson(res, 403, { error: 'forbidden' })
        return
      }
      if (!verifyDispatchBearer(req.headers.authorization, deps.getTokenHash())) {
        writeJson(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Bearer' })
        return
      }
      deps.onActivity?.()

      if (pathname !== '/mcp') {
        writeJson(res, 404, { error: 'not_found' })
        return
      }
      const contentLength = Number(req.headers['content-length'] ?? 0)
      if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
        writeJson(res, 413, { error: 'payload_too_large' })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'POST' })
        return
      }

      const server = new Server(
        DISPATCH_SERVER_INFO,
        { capabilities: { tools: {} }, jsonSchemaValidator: sharedMcpJsonSchemaValidator() }
      )
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: DISPATCH_TOOLS }))
      server.setRequestHandler(CallToolRequestSchema, async (call) => {
        try {
          return await handleToolCall(call.params.name, call.params.arguments ?? {})
        } catch (error) {
          return jsonResult(
            { error: 'dispatch_failed', message: error instanceof Error ? error.message : String(error) },
            true
          )
        }
      })

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      })
      res.on('close', () => {
        void server.close()
      })
      try {
        await server.connect(transport)
        await transport.handleRequest(req, res)
      } catch {
        if (!res.headersSent) writeJson(res, 500, { error: 'internal_error' })
        else res.end()
      }
    })()
  })

  try {
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      http.listen(port, host, resolve)
    })
  } catch (error) {
    http.close()
    throw error
  }
  const address = http.address()
  if (!address || typeof address === 'string') {
    http.close()
    throw new Error('Dispatch MCP listener unavailable')
  }
  const urlHost = host === '0.0.0.0'
    ? '127.0.0.1'
    : host === '::' || host === '::0' || host === '[::]'
      ? '[::1]'
      : host.includes(':') && !host.startsWith('[')
        ? `[${host}]`
        : host
  const localUrl = `http://${urlHost}:${address.port}`
  return {
    localUrl,
    mcpUrl: `${localUrl}/mcp`,
    healthUrl: `${localUrl}/healthz`,
    port: address.port,
    async close(): Promise<void> {
      closed = true
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
      await new Promise<void>((resolve) => {
        http.closeAllConnections?.()
        http.close(() => resolve())
      })
    }
  }
}
