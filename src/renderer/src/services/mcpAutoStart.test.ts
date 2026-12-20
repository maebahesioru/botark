import { describe, expect, it, vi } from 'vitest'
import { MCP_USER_CANCELED_MESSAGE, type WorkspaceServerView, type WorkspaceView } from '@shared/workspace'
import {
  MCP_AUTOSTART_RETRY_DELAYS_MS,
  runMcpAutoStart,
  startMcpAutoStart,
  type McpAutoStartRequest
} from './mcpAutoStart'

function server(overrides: Partial<WorkspaceServerView>): WorkspaceServerView {
  return { name: 'srv', running: false, enabled: true, autoStart: false, ...overrides }
}

function view(servers: WorkspaceServerView[]): WorkspaceView {
  return { servers, tools: [] }
}

describe('mcpAutoStart', () => {
  it('starts only explicitly opted-in stopped servers, sequentially', async () => {
    const started: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
      if (request.op === 'status') {
        return view([
          server({ name: 'imported', autoStart: false }),
          server({ name: 'legacy', autoStart: undefined }),
          server({ name: 'disabled', autoStart: true, enabled: false }),
          server({ name: 'needs-config', autoStart: true, needsConfig: true }),
          server({ name: 'already-running', autoStart: true, running: true }),
          server({ name: 'first', autoStart: true }),
          server({ name: 'second', autoStart: true })
        ])
      }
      started.push(request.server)
      if (request.server === 'first') await firstGate
      return view([])
    })

    const run = runMcpAutoStart(manage)
    await vi.waitFor(() => expect(started).toEqual(['first']))
    releaseFirst()
    await run
    expect(started).toEqual(['first', 'second'])
    expect(manage).toHaveBeenCalledWith('__global__', { op: 'start', server: 'first' })
  })

  it('never retries a user-cancelled start', async () => {
    const wait = vi.fn(async () => undefined)
    let starts = 0
    const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
      if (request.op === 'status') return view([server({ name: 'guarded', autoStart: true })])
      starts++
      throw new Error(`Error invoking remote method 'botark:workspace': Error: ${MCP_USER_CANCELED_MESSAGE}`)
    })

    await runMcpAutoStart(manage, { wait })
    expect(starts).toBe(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it('backs off and retries transient failures with a bounded schedule', async () => {
    const delays: number[] = []
    let starts = 0
    const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
      if (request.op === 'status') return view([server({ name: 'flaky', autoStart: true })])
      starts++
      if (starts < 3) throw new Error('spawn ECONNREFUSED')
      return view([server({ name: 'flaky', autoStart: true, running: true })])
    })

    await runMcpAutoStart(manage, {
      wait: async (ms) => {
        delays.push(ms)
      }
    })
    expect(starts).toBe(3)
    expect(delays).toEqual([...MCP_AUTOSTART_RETRY_DELAYS_MS])
  })

  it('stops after the backoff schedule for a persistently failing server', async () => {
    const waits: number[] = []
    let starts = 0
    const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
      if (request.op === 'status') return view([server({ name: 'broken', autoStart: true })])
      starts++
      throw new Error('BOOM')
    })

    await runMcpAutoStart(manage, {
      wait: async (ms) => {
        waits.push(ms)
      }
    })
    expect(starts).toBe(MCP_AUTOSTART_RETRY_DELAYS_MS.length + 1)
    expect(waits).toEqual([...MCP_AUTOSTART_RETRY_DELAYS_MS])
  })

  it('retries a transient status failure without starting anything early', async () => {
    const waits: number[] = []
    let statusCalls = 0
    const started: string[] = []
    const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
      if (request.op === 'status') {
        statusCalls++
        if (statusCalls === 1) throw new Error('bridge not ready')
        return view([server({ name: 'recovered', autoStart: true })])
      }
      started.push(request.server)
      return view([])
    })

    await runMcpAutoStart(manage, {
      wait: async (ms) => {
        waits.push(ms)
      }
    })
    expect(statusCalls).toBe(2)
    expect(started).toEqual(['recovered'])
    expect(waits).toEqual([MCP_AUTOSTART_RETRY_DELAYS_MS[0]])
  })

  it('clears the pending retry timer on unmount', async () => {
    vi.useFakeTimers()
    try {
      const started: string[] = []
      const manage = vi.fn(async (_scope: string, request: McpAutoStartRequest): Promise<WorkspaceView> => {
        if (request.op === 'status') return view([server({ name: 'slow', autoStart: true })])
        started.push(request.server)
        throw new Error('temporary offline')
      })
      const stop = startMcpAutoStart(manage, { retryDelaysMs: [5_000] })
      await vi.advanceTimersByTimeAsync(0)
      expect(started).toEqual(['slow'])
      expect(vi.getTimerCount()).toBe(1)
      stop()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(started).toEqual(['slow'])
    } finally {
      vi.useRealTimers()
    }
  })
})
