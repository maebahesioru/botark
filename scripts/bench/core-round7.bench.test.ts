import { performance } from 'node:perf_hooks'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { generateDispatchToken, hashDispatchToken, startDispatchMcpServer } from '@main/mcp/dispatchServer'
import { MobileSnapshotJsonEncoder } from '@main/mobileSync/snapshotJson'
import type { MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { orcaHistoryHash } from '@shared/orcaHistory'
import { mergeHydratedMessages, orcaHistory, reconcileOrcaHistory } from '@/store/historyNormalizers'
import type { ChatMessage } from '@/types'

const RESULTS_FILE = process.env.BOTARK_BENCH_RESULTS || resolve('.cache/bench/results.jsonl')

function record(metric: string, valueMs: number, work: number, errors: number, extra?: Record<string, unknown>) {
  mkdirSync(dirname(RESULTS_FILE), { recursive: true })
  appendFileSync(RESULTS_FILE, JSON.stringify({ metric, valueMs, work, errors, ...extra }) + '\n')
}

it('bench: reconciles and merges Orca sliding-window history over 2,000 messages across 100 refreshes', () => {
  const sessionId = 'chat-home'
  const accountId = 'acc_orca'
  const botId = 'bot_orca'
  const body = 'Please review **adapter** tradeoffs with `inlineCode` and summarize next steps. '.repeat(8)
  const allRows = Array.from({ length: 2_100 }, (_, i) => {
    const role = i % 2 === 0 ? ('user' as const) : ('assistant' as const)
    const text = i % 7 === 0 ? 'ok' : `Turn ${i}: ${body}`
    return { role, text }
  })
  const mkWindow = (end: number) => {
    const counts = new Map<string, number>()
    const rows = allRows.slice(end - 100, end).map((r) => {
      const hash = orcaHistoryHash(sessionId, r.role, r.text)
      const n = counts.get(hash) ?? 0
      counts.set(hash, n + 1)
      return { id: `orca_h_${hash}_${n}`, role: r.role, text: r.text }
    })
    return orcaHistory(rows, botId, accountId)!
  }

  const seedCounts = new Map<string, number>()
  const seedRows = allRows.slice(0, 2_000).map((r) => {
    const hash = orcaHistoryHash(sessionId, r.role, r.text)
    const n = seedCounts.get(hash) ?? 0
    seedCounts.set(hash, n + 1)
    return { id: `orca_h_${hash}_${n}`, role: r.role, text: r.text }
  })
  const seedHydrated = orcaHistory(seedRows, botId, accountId)!
  let existing: ChatMessage[] = mergeHydratedMessages([], reconcileOrcaHistory(seedHydrated, [], accountId, sessionId))
  expect(existing.length).toBe(2_000)
  let reconcileMs = 0
  let mergeMs = 0
  let errors = 0
  try {
    for (let r = 0; r < 100; r++) {
      const win = mkWindow(2_000 + (r % 100))
      const rStart = performance.now()
      const reconciled = reconcileOrcaHistory(win, existing, accountId, sessionId)
      reconcileMs += performance.now() - rStart
      const mStart = performance.now()
      existing = mergeHydratedMessages(existing, reconciled)
      mergeMs += performance.now() - mStart
    }
  } catch {
    errors++
  }
  expect(errors).toBe(0)
  expect(existing.length).toBeGreaterThanOrEqual(2_000)
  record('orca_reconcile_2000msg_100refreshes_ms', reconcileMs, 100 * 100, errors, { refreshes: 100, window: 100, messages: existing.length })
  record('history_merge_2000msg_100refreshes_ms', mergeMs, 100 * existing.length, errors, { refreshes: 100, messages: existing.length })
})

it('bench: serves 400 stateless Dispatch MCP JSON-RPC requests (tools/list + list_agents)', async () => {
  const token = generateDispatchToken()
  const server = await startDispatchMcpServer({
    getTokenHash: () => hashDispatchToken(token),
    getAllowlist: () => [{ accountId: 'acc-1', agentId: 'agent-1' }],
    listAgents: async () => [{
      accountId: 'acc-1',
      agentId: 'agent-1',
      id: 'acc-1:agent-1',
      name: 'Agent 1',
      description: 'Research agent',
      accountLabel: 'agent@example.com'
    }],
    runTask: async () => 'done'
  })
  const requests = 400
  let errors = 0
  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    }
    for (let i = 0; i < 20; i++) {
      await fetch(server.mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: i, method: 'tools/list', params: {} })
      }).then((r) => r.text())
    }
    const cpuStart = process.cpuUsage()
    const start = performance.now()
    for (let i = 0; i < requests; i++) {
      const body = i % 2 === 0
        ? { jsonrpc: '2.0', id: i, method: 'tools/list', params: {} }
        : { jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'list_agents', arguments: {} } }
      const res = await fetch(server.mcpUrl, { method: 'POST', headers, body: JSON.stringify(body) })
      const text = await res.text()
      if (res.status !== 200 || !text.includes('"result"')) errors++
    }
    const elapsed = performance.now() - start
    const cpu = process.cpuUsage(cpuStart)
    record('dispatch_mcp_400_requests_ms', elapsed, requests, errors, { requests })
    record('dispatch_mcp_cpu_400_requests_ms', (cpu.user + cpu.system) / 1_000, requests, errors, { requests })
  } finally {
    await server.close()
  }
  expect(errors).toBe(0)
})

it('bench: encodes 100 mobile snapshots (15 bots, 5 rooms) with room liveReply streaming', () => {
  const messages: MobileWorkspaceSnapshot['messages'] = {}
  const accounts: MobileWorkspaceSnapshot['accounts'] = {}
  const bots: MobileWorkspaceSnapshot['bots'] = []
  const paragraph = 'This paragraph reviews **adapter** with `inlineCode` and [docs](https://example.com). '.repeat(4)
  for (let i = 0; i < 15; i++) {
    const id = `bot_${i}`
    accounts[`acc_${i}`] = { id: `acc_${i}`, platformId: 'hermes', displayName: `Agent ${i}`, handle: `a${i}`, status: 'online' }
    bots.push({ id, platformId: 'hermes', name: `Agent ${i}`, groupId: 'g1', activeAccountId: `acc_${i}`, lastActivityAt: 100 })
    messages[id] = Array.from({ length: 60 }, (_, m) => ({
      id: `m_${i}_${m}`,
      botId: id,
      accountId: `acc_${i}`,
      role: m % 2 === 0 ? 'user' : 'bot',
      text: `Turn ${m}: ${paragraph}`,
      createdAt: m
    }))
  }
  const roomMessages = Array.from({ length: 60 }, (_, m) => ({
    id: `rm_${m}`,
    author: 'Agent 0',
    authorBotId: 'bot_0',
    text: `Room turn ${m}: ${paragraph}`,
    createdAt: m
  }))
  const makeRoom = (idx: number): NonNullable<MobileWorkspaceSnapshot['rooms']>[number] => ({
    id: `room_${idx}`,
    title: `Room ${idx}`,
    mode: 'auto',
    goal: 'Coordinate release',
    isFinal: false,
    running: true,
    turnLimit: 8,
    taskCounts: { open: 1, working: 1, done: 0, failed: 0, total: 2 },
    members: [{ botId: 'bot_0', name: 'Agent 0', platformId: 'hermes', role: 'coordinator', state: 'working' }],
    tasks: [{ id: 't1', assigneeBotId: 'bot_0', assigneeName: 'Agent 0', prompt: paragraph, assignedBy: 'User', state: 'working' }],
    messages: roomMessages,
    updatedAtMs: 60
  })
  const baseRooms = Array.from({ length: 5 }, (_, i) => makeRoom(i))
  const encoder = new MobileSnapshotJsonEncoder()
  const fullReply = Array.from({ length: 12 }, (_, i) => `Section ${i}\n\n${paragraph}`).join('\n\n')
  const steps = 100
  let bytes = 0
  let errors = 0
  let snapshot: MobileWorkspaceSnapshot = {
    version: 1,
    updatedAtMs: 0,
    hostName: 'Bench-Mac',
    selectedBotId: 'bot_0',
    groups: [{ id: 'g1', name: 'Agents', collapsed: false }],
    bots,
    accounts,
    messages,
    approvals: {},
    rooms: baseRooms
  }
  const start = performance.now()
  for (let step = 1; step <= steps; step++) {
    snapshot = {
      ...snapshot,
      updatedAtMs: step,
      rooms: [
        { ...baseRooms[0]!, liveReply: { id: 'live', author: 'Agent 0', text: fullReply.slice(0, Math.ceil((fullReply.length * step) / steps)) } },
        ...baseRooms.slice(1)
      ]
    }
    try {
      bytes += encoder.encodeSnapshotEvent(snapshot, step).length
    } catch {
      errors++
    }
  }
  const elapsed = performance.now() - start
  expect(errors).toBe(0)
  expect(bytes).toBeGreaterThan(0)
  record('mobile_snapshot_encode_room_stream_100_ms', elapsed, bytes, errors, { steps, bytes })
})
