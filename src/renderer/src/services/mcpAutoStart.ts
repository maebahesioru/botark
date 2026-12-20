import { MCP_USER_CANCELED_MESSAGE, type WorkspaceView } from '@shared/workspace'

/**
 * Renderer-side launch auto-start for global MCP servers.
 *
 * Only servers with persisted explicit `autoStart` consent are started. Imported
 * configs default to `autoStart: false`, and explicit stop/cancel clears it, so
 * Cmd+R or an app relaunch never respawns a server the user did not opt into.
 *
 * Starts are sequential because parallel starts make uvx-backed stdio servers
 * contend and hang. User-cancelled consent dialogs are never retried; transient
 * failures are retried with backoff (the default schedule is two retries).
 */

export type McpAutoStartRequest = { op: 'status' } | { op: 'start'; server: string }
export type McpAutoStartManage = (scope: string, request: McpAutoStartRequest) => Promise<WorkspaceView>

export const MCP_AUTOSTART_RETRY_DELAYS_MS = [2_000, 8_000] as const

export function isMcpStartCanceled(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes(MCP_USER_CANCELED_MESSAGE) || /user cancel(?:l)?ed/i.test(message)
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let timer: ReturnType<typeof setTimeout>
    const onAbort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export interface McpAutoStartOptions {
  signal?: AbortSignal
  retryDelaysMs?: readonly number[]
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  scope?: string
}

export async function runMcpAutoStart(
  manage: McpAutoStartManage,
  options: McpAutoStartOptions = {}
): Promise<void> {
  const signal = options.signal ?? new AbortController().signal
  const retryDelays = options.retryDelaysMs ?? MCP_AUTOSTART_RETRY_DELAYS_MS
  const wait = options.wait ?? abortableDelay
  const scope = options.scope ?? '__global__'
  const canceled = new Set<string>()

  for (let pass = 0; pass <= retryDelays.length; pass++) {
    if (signal.aborted) return
    let pending: string[] = []
    let statusFailed = false
    try {
      const view = await manage(scope, { op: 'status' })
      if (signal.aborted) return
      pending = (view.servers ?? [])
        .filter(
          (server) =>
            server.autoStart === true &&
            server.enabled !== false &&
            !server.running &&
            !server.needsConfig &&
            !canceled.has(server.name)
        )
        .map((server) => server.name)
    } catch {
      if (signal.aborted) return
      statusFailed = true
    }

    let transientFailures = 0
    if (!statusFailed) {
      if (pending.length === 0) return
      for (const name of pending) {
        if (signal.aborted) return
        try {
          await manage(scope, { op: 'start', server: name })
        } catch (error) {
          if (signal.aborted) return
          if (isMcpStartCanceled(error)) {
            canceled.add(name)
            continue
          }
          transientFailures++
        }
      }
      if (transientFailures === 0) return
    }

    if (pass === retryDelays.length) return
    await wait(retryDelays[pass]!, signal)
    if (signal.aborted) return
  }
}

export function startMcpAutoStart(
  manage: McpAutoStartManage,
  options: Omit<McpAutoStartOptions, 'signal'> = {}
): () => void {
  const controller = new AbortController()
  void runMcpAutoStart(manage, { ...options, signal: controller.signal }).catch(() => undefined)
  return () => controller.abort()
}
