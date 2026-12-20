import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { MOBILE_SYNC_CHANNELS, parsePairingUri, type MobileSyncStateView, type MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { decryptAesGcmCombined } from './mobileSyncCrypto'

const fixture = vi.hoisted(() => ({
  directory: '',
  windows: [] as unknown[],
  on: new Map<string, (...args: unknown[]) => unknown>(),
  handle: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.directory, getVersion: () => '1.0.0' },
  BrowserWindow: { fromWebContents: () => undefined, getAllWindows: () => fixture.windows },
  dialog: { showSaveDialog: async () => ({ filePath: join(fixture.directory, 'workspace.botark-sync') }) },
  ipcMain: {
    on: (name: string, handler: (...args: unknown[]) => unknown) => fixture.on.set(name, handler),
    handle: (name: string, handler: (...args: unknown[]) => unknown) => fixture.handle.set(name, handler)
  }
}))
vi.mock('../hermes/hermesStore', () => ({
  listHermesAccountRecords: () => [],
  getHermesAccount: () => undefined
}))

let stopServer: () => Promise<void>

beforeEach(async () => {
  vi.resetModules()
  fixture.on.clear()
  fixture.handle.clear()
  fixture.windows = []
  fixture.directory = mkdtempSync(join(tmpdir(), 'botark-export-test-'))
  const ipc = await import('./mobileSyncIpc')
  stopServer = ipc.stopMobileSyncServer
  ipc.registerMobileSyncIpc()
})

afterEach(async () => {
  await stopServer()
  rmSync(fixture.directory, { recursive: true, force: true })
})

class Renderer extends EventEmitter {
  readonly isDestroyed = () => false

  send(channel: string, ...args: unknown[]) {
    this.emit(channel, ...args)
  }

  pushSnapshot(snapshotRequestId: string, selectedBotId: string) {
    fixture.on.get(MOBILE_SYNC_CHANNELS.pushSnapshot)!({ sender: this }, {
      ...snapshot, selectedBotId, snapshotRequestId, publishSnapshot: false
    })
  }
}

const snapshot: MobileWorkspaceSnapshot = {
  version: 1, updatedAtMs: 1, hostName: 'Fixture', selectedBotId: null,
  groups: [{ id: 'group', name: 'Fixture group', collapsed: true }],
  bots: [], accounts: {}, messages: {}, approvals: {}
}

it('requests an up-to-date export from its renderer while the LAN server is stopped', async () => {
  const sender = new Renderer()
  const refresh = vi.fn((state: MobileSyncStateView) => {
    expect(state.running).toBe(false)
    if (state.snapshotRequestId) sender.pushSnapshot(state.snapshotRequestId, 'exported-bot')
  })
  sender.on(MOBILE_SYNC_CHANNELS.stateChanged, refresh)
  const exported = await fixture.handle.get(MOBILE_SYNC_CHANNELS.exportOfflineBundle)!({ sender }) as {
    filePath: string; transferKey: string
  }
  const envelope = JSON.parse(readFileSync(exported.filePath, 'utf8')) as { payload: string }
  const bundle = JSON.parse(decryptAesGcmCombined(envelope.payload, exported.transferKey))
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(bundle.snapshot).toMatchObject({ groups: snapshot.groups, selectedBotId: 'exported-bot' })
})

it('uses one renderer response for simultaneous socket and HTTP snapshot requests', async () => {
  const renderer = new Renderer()
  fixture.windows = [{ isDestroyed: () => false, webContents: renderer }]
  let refresh!: (id: string) => void
  renderer.on(MOBILE_SYNC_CHANNELS.stateChanged, (state: MobileSyncStateView) => {
    if (state.snapshotRequestId) refresh(state.snapshotRequestId)
  })
  refresh = (id) => renderer.pushSnapshot(id, 'paired-bot')
  const state = await fixture.handle.get(MOBILE_SYNC_CHANNELS.start)!() as MobileSyncStateView
  const base = `http://127.0.0.1:${state.port}/api/mobile/v1`
  const paired = await fetch(`${base}/pair`, {
    method: 'POST', body: JSON.stringify({ pairToken: parsePairingUri(state.pairUri!)?.token })
  }).then((res) => res.json() as Promise<{ snapshot: MobileWorkspaceSnapshot; deviceToken: string }>)
  expect(paired.snapshot.selectedBotId).toBe('paired-bot')

  const allRequests = vi.fn()
  let acknowledgeRequest!: (id: string) => void
  const request = new Promise<string>((resolve) => { acknowledgeRequest = resolve })
  refresh = (id) => { allRequests(id); acknowledgeRequest(id) }
  let snapshotLookupReached = 0
  const getWindows = vi.spyOn((await import('electron')).BrowserWindow, 'getAllWindows').mockImplementation(() => {
    snapshotLookupReached++
    return fixture.windows as ReturnType<typeof import('electron').BrowserWindow.getAllWindows>
  })
  const socket = new WebSocket(`${base.replace('http:', 'ws:')}/ws?token=${paired.deviceToken}`)
  try {
    const firstFrame = once(socket, 'message')
    const id = await request
    const beforeLookup = snapshotLookupReached
    const http = fetch(`${base}/snapshot`, { headers: { Authorization: `Bearer ${paired.deviceToken}` } })
    await vi.waitFor(() => expect(snapshotLookupReached).toBeGreaterThan(beforeLookup))
    new Renderer().pushSnapshot(id, 'wrong-renderer')
    renderer.pushSnapshot(id, 'shared-bot')
    const [wsResponse, httpResponse] = await Promise.all([firstFrame, http])
    expect(JSON.parse(String(wsResponse[0])).snapshot.selectedBotId).toBe('shared-bot')
    const payload = await httpResponse.json() as { snapshot: MobileWorkspaceSnapshot }
    expect(payload.snapshot.selectedBotId).toBe('shared-bot')
    expect(allRequests).toHaveBeenCalledTimes(1)
  } finally {
    getWindows.mockRestore()
    socket.terminate()
  }
})

it('relays mobile room creation to the renderer window and returns structured results', async () => {
  const state = await fixture.handle.get(MOBILE_SYNC_CHANNELS.start)!() as MobileSyncStateView
  const base = `http://127.0.0.1:${state.port}/api/mobile/v1`
  const paired = await fetch(`${base}/pair`, {
    method: 'POST', body: JSON.stringify({ pairToken: parsePairingUri(state.pairUri!)?.token })
  }).then((res) => res.json() as Promise<{ deviceId: string; deviceToken: string }>)
  const create = () => fetch(`${base}/rooms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paired.deviceToken}` },
    body: JSON.stringify({ title: 'From phone', memberIds: ['bot_1', 'bot_2'], clientRequestId: 'req_ipc_1' })
  })

  expect((await create()).status).toBe(503)

  const renderer = new Renderer()
  fixture.windows = [{ isDestroyed: () => false, webContents: renderer }]
  renderer.on(MOBILE_SYNC_CHANNELS.createRoomCommand, (requestId: string, command: unknown) => {
    expect(command).toEqual({
      deviceId: paired.deviceId,
      title: 'From phone',
      memberIds: ['bot_1', 'bot_2'],
      clientRequestId: 'req_ipc_1'
    })
    fixture.on.get(MOBILE_SYNC_CHANNELS.createRoomCommandResult)!({ sender: new Renderer() }, requestId, {
      ok: false, status: 400, code: 'invalid_request', message: 'wrong renderer'
    })
    fixture.on.get(MOBILE_SYNC_CHANNELS.createRoomCommandResult)!({ sender: renderer }, requestId, {
      ok: true, roomId: 'room_ipc_1'
    })
  })
  const created = await create()
  expect(created.status).toBe(201)
  expect(await created.json()).toEqual({ ok: true, roomId: 'room_ipc_1' })
})

it('validates renderer decideDecisionCommandResult shape, codes, and matching IDs before resolving HTTP requests', async () => {
  const state = await fixture.handle.get(MOBILE_SYNC_CHANNELS.start)!() as MobileSyncStateView
  const base = `http://127.0.0.1:${state.port}/api/mobile/v1`
  // Node fetch may hold a stale keep-alive socket to the default port rebound from the prior test.
  const postJson = (url: string, body: unknown, token?: string) => {
    const send = () => fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body)
    })
    return send().catch(() => send())
  }
  const paired = await postJson(`${base}/pair?caps=decisions-v1`, {
    pairToken: parsePairingUri(state.pairUri!)?.token
  }).then((res) => res.json() as Promise<{ deviceId: string; deviceToken: string }>)

  const renderer = new Renderer()
  fixture.windows = [{ isDestroyed: () => false, webContents: renderer }]
  renderer.on(MOBILE_SYNC_CHANNELS.pushSnapshot, (snap: MobileWorkspaceSnapshot) => {
    void snap
  })
  const reply = (mode: 'malformed' | 'mismatched' | 'bad_code' | 'wrong_sender' | 'ok' | 'conflict') => {
    renderer.removeAllListeners(MOBILE_SYNC_CHANNELS.decideDecisionCommand)
    renderer.on(MOBILE_SYNC_CHANNELS.decideDecisionCommand, (requestId: string, cmd: { decisionId: string; optionId: string }) => {
      const send = (sender: Renderer, payload: unknown) =>
        fixture.on.get(MOBILE_SYNC_CHANNELS.decideDecisionCommandResult)!({ sender }, requestId, payload)
      if (mode === 'malformed') send(renderer, { ok: 'yes' })
      else if (mode === 'mismatched') send(renderer, { ok: true, decisionId: 'other', optionId: cmd.optionId, status: 'resolved' })
      else if (mode === 'bad_code') send(renderer, { ok: false, status: 418, code: 'teapot', message: 'nope' })
      else if (mode === 'wrong_sender') {
        send(new Renderer(), { ok: true, decisionId: cmd.decisionId, optionId: cmd.optionId, status: 'resolved' })
        send(renderer, { ok: true, decisionId: cmd.decisionId, optionId: cmd.optionId, status: 'resolved' })
      } else if (mode === 'ok') {
        send(renderer, { ok: true, decisionId: cmd.decisionId, optionId: cmd.optionId, status: 'resolved' })
      } else {
        send(renderer, { ok: false, status: 409, code: 'already_resolved', message: 'Already resolved' })
      }
    })
  }

  let requestSeq = 0
  const postDecision = () => {
    requestSeq += 1
    const approvalId = `req_${requestSeq}`
    // Seed the server snapshot through the renderer IPC push so the decision is pending.
    fixture.on.get(MOBILE_SYNC_CHANNELS.pushSnapshot)!({ sender: renderer }, {
      ...snapshot,
      accounts: { acc_h1: { id: 'acc_h1', platformId: 'hermes', displayName: 'H', handle: 'h', status: 'attention' } },
      approvals: { acc_h1: [{ id: approvalId, status: 'pending', title: 'Run?' }] },
      decisions: [{
        id: `hermes:acc_h1:${approvalId}`, source: 'hermes', accountId: 'acc_h1', platformId: 'hermes',
        approvalId, title: 'Run?', createdAt: 1, status: 'pending',
        options: [{ id: 'allow_once', label: 'Allow once' }]
      }]
    })
    return postJson(
      `${base}/decisions/${encodeURIComponent(`hermes:acc_h1:${approvalId}`)}/decide`,
      { optionId: 'allow_once', clientRequestId: `ipc_decide_${requestSeq}` },
      paired.deviceToken
    )
  }

  for (const mode of ['malformed', 'mismatched', 'bad_code'] as const) {
    reply(mode)
    const res = await postDecision()
    expect(res.status, mode).toBe(503)
    expect(await res.json()).toMatchObject({ ok: false, code: 'unavailable' })
  }

  reply('wrong_sender')
  const okRes = await postDecision()
  expect(okRes.status).toBe(200)
  expect(await okRes.json()).toMatchObject({ ok: true, status: 'resolved' })

  reply('conflict')
  const conflictRes = await postDecision()
  expect(conflictRes.status).toBe(409)
  expect(await conflictRes.json()).toMatchObject({ ok: false, code: 'already_resolved' })
})

it('applies a renderer snapshot that arrives after the refresh timeout instead of dropping it', async () => {
  const sender = new Renderer()
  let onRefresh = (id: string) => sender.pushSnapshot(id, 'initial-bot')
  sender.on(MOBILE_SYNC_CHANNELS.stateChanged, (state: MobileSyncStateView) => {
    if (state.snapshotRequestId) onRefresh(state.snapshotRequestId)
  })
  const exportBundle = fixture.handle.get(MOBILE_SYNC_CHANNELS.exportOfflineBundle)! as (
    event: unknown
  ) => Promise<{ filePath: string; transferKey: string }>
  const readSelectedBot = async (exported: { filePath: string; transferKey: string }) => {
    const envelope = JSON.parse(readFileSync(exported.filePath, 'utf8')) as { payload: string }
    const bundle = JSON.parse(decryptAesGcmCombined(envelope.payload, exported.transferKey)) as {
      snapshot: MobileWorkspaceSnapshot
    }
    return bundle.snapshot.selectedBotId
  }

  expect(await readSelectedBot(await exportBundle({ sender }))).toBe('initial-bot')

  let delayedId = ''
  onRefresh = (id) => { delayedId = id }
  vi.useFakeTimers()
  try {
    const timedOut = exportBundle({ sender })
    expect(delayedId).toBeTruthy()
    await vi.advanceTimersByTimeAsync(3_100)
    expect(await readSelectedBot(await timedOut)).toBe('initial-bot')
  } finally {
    vi.useRealTimers()
  }

  sender.pushSnapshot(delayedId, 'late-fresh-bot')
  onRefresh = () => undefined
  vi.useFakeTimers()
  try {
    const next = exportBundle({ sender })
    await vi.advanceTimersByTimeAsync(3_100)
    expect(await readSelectedBot(await next)).toBe('late-fresh-bot')
  } finally {
    vi.useRealTimers()
  }
})
