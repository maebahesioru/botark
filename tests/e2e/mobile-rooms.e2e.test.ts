import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { adapterRegistry } from '@adapters/registry'
import type { AdapterListener, OutgoingMessage, PlatformAdapter } from '@adapters/types'
import {
  applyMobileSnapshotPatch,
  parsePairingUri,
  type MobileRelayCommand,
  type MobileRoomCreateCommand,
  type MobileRoomCreateResult,
  type MobileRoomSendCommand,
  type MobileSendCommand,
  type MobileWorkspaceSnapshot,
  type MobileWorkspaceSnapshotPatch,
  type MobileWorkspaceSnapshotUpdate
} from '@shared/mobileSync'
import { MobileSyncServer } from '@main/mobileSync/mobileSyncServer'
import { addRoom, roomRunFinished, useRooms } from '@/rooms/roomStore'
import { startMobileSyncBridge } from '@/services/mobileSyncBridge'
import { useBotStore } from '@/store/botStore'
import type { Bot } from '@/types'

function createMobileSyncIpcStub(getServer: () => MobileSyncServer) {
  const pushSnapshot = vi.fn((update: MobileWorkspaceSnapshotUpdate) => {
    const { snapshotRequestId, publishSnapshot, syncEpoch, syncRevision, ...workspace } = update
    const sync = {
      epoch: typeof syncEpoch === 'string' ? syncEpoch : undefined,
      revision: typeof syncRevision === 'number' ? syncRevision : undefined
    }
    getServer().updateSnapshot(workspace, snapshotRequestId ? Boolean(publishSnapshot) : true, sync)
  })
  const pushSnapshotPatch = vi.fn((patch: MobileWorkspaceSnapshotPatch) => {
    getServer().applySnapshotPatch(patch)
  })
  return { pushSnapshot, pushSnapshotPatch }
}

function createMockAgent(
  id: PlatformAdapter['id'],
  name: string,
  replyFor: (message: OutgoingMessage) => string,
  latencyMs = 10
): PlatformAdapter & { prompts: string[] } {
  const listeners = new Set<AdapterListener>()
  const prompts: string[] = []
  return {
    id,
    name,
    prompts,
    listAccounts: async () => [],
    connect: async () => 'online',
    disconnect: async () => {},
    getStatus: () => 'online',
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onMessage: (listener) => {
      const wrapped: AdapterListener = (ev) => { if (ev.type === 'message') listener(ev.message) }
      listeners.add(wrapped)
      return () => listeners.delete(wrapped)
    },
    sendMessage: async (message) => {
      prompts.push(message.text)
      message.onAccepted?.()
      const text = replyFor(message)
      const seq = prompts.length
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener({
              type: 'message',
              message: {
                id: `${id}_reply_${seq}`,
                conversationId: message.conversationId,
                accountId: message.accountId,
                text,
                createdAt: Date.now()
              }
            })
          }
          resolve()
        }, latencyMs)
      })
      return { messageId: `${id}_sent_${seq}`, acceptedAt: Date.now(), sessionId: `${id}_session` }
    }
  }
}

function makeBot(id: string, platformId: Bot['platformId'], name: string): Bot {
  return {
    id,
    name,
    emoji: '',
    description: '',
    platformId,
    groupId: 'g1',
    accountIds: [`acc_${id}`],
    activeAccountId: `acc_${id}`,
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
}

describe('Mobile collaboration rooms continuation (Issue #110)', () => {
  let stopBridge: (() => void) | undefined
  let server: MobileSyncServer | undefined

  beforeEach(() => {
    useRooms.setState({ rooms: [], speakers: {}, liveReplies: {}, turnProgress: {}, errors: {} })
    useBotStore.setState({ bots: [], accounts: {}, messages: {}, groups: [{ id: 'g1', name: 'Workspace' }] })
  })

  afterEach(async () => {
    stopBridge?.()
    stopBridge = undefined
    await server?.stop()
    server = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('syncs an existing desktop room to a paired phone, dispatches @mentions, and streams progress back', async () => {
    const grok = createMockAgent('grok', 'Grok', () => '@Dot 审稿 请复核这份发布方案的风险点')
    const dot = createMockAgent('dot', 'Dot', () => '[FINAL]\n已复核：方案整体可行，建议补充回滚步骤。', 850)
    vi.spyOn(adapterRegistry, 'list').mockReturnValue([grok, dot])
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) => (id === 'grok' ? grok : id === 'dot' ? dot : undefined))

    const bots = [makeBot('bot_grok', 'grok', 'Grok 研究'), makeBot('bot_dot', 'dot', 'Dot 审稿')]
    useBotStore.setState({
      bots,
      accounts: {
        acc_bot_grok: { id: 'acc_bot_grok', platformId: 'grok', status: 'online', handle: '@grok', displayName: 'Grok' },
        acc_bot_dot: { id: 'acc_bot_dot', platformId: 'dot', status: 'online', handle: '@dot', displayName: 'Dot' }
      }
    })
    const room = addRoom('发布方案互审', bots.map((b) => b.id), 'manual', 6)

    let stateListener: ((state: import('@shared/mobileSync').MobileSyncStateView) => void) | undefined
    let commandListener: ((cmd: MobileRelayCommand) => void) | undefined
    let sendListener: ((cmd: MobileSendCommand) => import('@shared/mobileSync').MobileSendResult) | undefined
    let roomSendListener: ((cmd: MobileRoomSendCommand) => import('@shared/mobileSync').MobileSendResult) | undefined

    server = new MobileSyncServer({
      defaultPort: 0,
      onCommand: (cmd) => commandListener?.(cmd),
      onSendMessage: async (cmd) => sendListener?.(cmd) ?? { ok: false, status: 503, message: 'no renderer' },
      onSendRoomMessage: async (cmd) => roomSendListener?.(cmd) ?? { ok: false, status: 503, message: 'no renderer' },
      refreshSnapshot: async () => {
        stateListener?.({ ...server!.getState(), snapshotRequestId: 'refresh' })
      },
      onStateChange: (st) => stateListener?.(st)
    })

    const { pushSnapshot, pushSnapshotPatch } = createMobileSyncIpcStub(() => server!)
    vi.stubGlobal('window', {
      electron: {
        mobileSync: {
          getState: async () => server!.getState(),
          pushSnapshot,
          pushSnapshotPatch,
          pushEvent: (ev: import('@shared/mobileSync').MobileBridgeLiveEvent) => server!.broadcastLiveEvent(ev),
          onStateChanged: (cb: typeof stateListener) => { stateListener = cb; return () => { stateListener = undefined } },
          onCommand: (cb: typeof commandListener) => { commandListener = cb; return () => { commandListener = undefined } },
          onSendCommand: (cb: typeof sendListener) => { sendListener = cb; return () => { sendListener = undefined } },
          onSendRoomCommand: (cb: typeof roomSendListener) => { roomSendListener = cb; return () => { roomSendListener = undefined } }
        }
      }
    })

    stopBridge = startMobileSyncBridge()
    const started = await server.start()
    stateListener?.(server.getState())
    const pair = parsePairingUri(started.pairUri!)!
    const base = `http://127.0.0.1:${started.port}`

    const pairRes = await fetch(`${base}/api/mobile/v1/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairToken: pair.token, deviceName: 'Test iPhone', deviceModel: 'iPhone' })
    })
    expect(pairRes.status).toBe(200)
    const paired = (await pairRes.json()) as { deviceToken: string; snapshot: MobileWorkspaceSnapshot }
    expect(paired.snapshot.rooms?.[0]).toMatchObject({
      id: room.id,
      title: '发布方案互审',
      mode: 'manual',
      members: [
        { botId: 'bot_grok', name: 'Grok 研究', platformId: 'grok' },
        { botId: 'bot_dot', name: 'Dot 审稿', platformId: 'dot' }
      ]
    })

    const ws = new WebSocket(`ws://127.0.0.1:${started.port}/api/mobile/v1/ws?token=${encodeURIComponent(paired.deviceToken)}`)
    const snapshots: MobileWorkspaceSnapshot[] = []
    const frameTypes: string[] = []
    const frameRevisions: Array<number | undefined> = []
    let sawRunningTurn = false
    try {
      await new Promise<void>((resolve, reject) => {
        let sentBrief = false
        const watchdog = setTimeout(() => reject(new Error('Timed out waiting for final room snapshot over WebSocket')), 8_000)
        ws.once('error', (e) => { clearTimeout(watchdog); reject(e) })
        ws.on('message', (raw) => {
          const env = JSON.parse(String(raw)) as { type: string; snapshot?: MobileWorkspaceSnapshot; snapshotRevision?: number }
          if (env.type === 'snapshot' || env.type === 'snapshot_patch') {
            frameTypes.push(env.type)
            frameRevisions.push(env.snapshotRevision)
          }
          if (env.type !== 'snapshot' || !env.snapshot) return
          snapshots.push(env.snapshot)
          if (env.snapshot.rooms?.[0]?.running) sawRunningTurn = true
          if (env.snapshot.rooms?.[0]?.isFinal) {
            clearTimeout(watchdog)
            resolve()
            return
          }
          if (!sentBrief) {
            sentBrief = true
            void fetch(`${base}/api/mobile/v1/rooms/${encodeURIComponent(room.id)}/send`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paired.deviceToken}` },
              body: JSON.stringify({ text: '@Grok 研究 请和 @Dot 审稿 一起检查发布方案', clientMessageId: 'ios_room_e2e_1' })
            }).then(async (res) => {
              if (res.status !== 200) reject(new Error(`Room send failed with HTTP ${res.status}`))
            }, reject)
          }
        })
      })
      await roomRunFinished(room.id)

      // The renderer bridge emits incremental patches, while this legacy client
      // (no `snapshot-patch-v1` capability) still receives full unversioned snapshots.
      expect(pushSnapshotPatch).toHaveBeenCalled()
      expect(frameTypes).toEqual(snapshots.map(() => 'snapshot'))
      expect(frameRevisions.every((rev) => rev === undefined)).toBe(true)

      const finalRoom = snapshots.at(-1)?.rooms?.[0]
      expect(sawRunningTurn).toBe(true)
      expect(finalRoom?.isFinal).toBe(true)
      expect(finalRoom?.running).toBe(false)
      expect(finalRoom?.messages.map((m) => [m.author, m.text])).toEqual([
        ['User', '@Grok 研究 请和 @Dot 审稿 一起检查发布方案'],
        ['Grok 研究', '@Dot 审稿 请复核这份发布方案的风险点'],
        ['Dot 审稿', '[FINAL]\n已复核：方案整体可行，建议补充回滚步骤。']
      ])
      expect(finalRoom?.taskCounts.done).toBe(2)
      expect(grok.prompts[0]).toContain('Collaboration room: 发布方案互审')
      expect(dot.prompts[0]).toContain('[Grok 研究] @Dot 审稿 请复核这份发布方案的风险点')

      // Seamless continuation on desktop: the desktop store holds the exact same room and messages.
      const desktopRoom = useRooms.getState().rooms.find((r) => r.id === room.id)
      expect(desktopRoom?.messages).toHaveLength(3)
      expect(desktopRoom?.finalId).toBe(finalRoom?.messages.at(-1)?.id)
    } finally {
      ws.terminate()
    }
  })

  it('creates a room from the phone with an initial goal and streams the full collaboration to [FINAL]', async () => {
    const grok = createMockAgent('grok', 'Grok', () => '@Muse 审阅 请补充边界条件')
    const muse = createMockAgent('meta-muse', 'Muse', () => '[FINAL]\n方案已互审通过。', 850)
    vi.spyOn(adapterRegistry, 'list').mockReturnValue([grok, muse])
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) => (id === 'grok' ? grok : id === 'meta-muse' ? muse : undefined))

    const bots = [makeBot('bot_grok', 'grok', 'Grok 研究'), makeBot('bot_muse', 'meta-muse', 'Muse 审阅')]
    useBotStore.setState({
      bots,
      accounts: {
        acc_bot_grok: { id: 'acc_bot_grok', platformId: 'grok', status: 'online', handle: '@grok', displayName: 'Grok' },
        acc_bot_muse: { id: 'acc_bot_muse', platformId: 'meta-muse', status: 'online', handle: '@muse', displayName: 'Muse' }
      }
    })

    let stateListener: ((state: import('@shared/mobileSync').MobileSyncStateView) => void) | undefined
    let createRoomListener: ((cmd: MobileRoomCreateCommand) => MobileRoomCreateResult) | undefined

    server = new MobileSyncServer({
      defaultPort: 0,
      onCreateRoom: async (cmd) => createRoomListener?.(cmd) ?? { ok: false, status: 503, code: 'unavailable', message: 'no renderer' },
      refreshSnapshot: async () => {
        stateListener?.({ ...server!.getState(), snapshotRequestId: 'refresh' })
      },
      onStateChange: (st) => stateListener?.(st)
    })

    const { pushSnapshot, pushSnapshotPatch } = createMobileSyncIpcStub(() => server!)
    vi.stubGlobal('window', {
      electron: {
        mobileSync: {
          getState: async () => server!.getState(),
          pushSnapshot,
          pushSnapshotPatch,
          pushEvent: (ev: import('@shared/mobileSync').MobileBridgeLiveEvent) => server!.broadcastLiveEvent(ev),
          onStateChanged: (cb: typeof stateListener) => { stateListener = cb; return () => { stateListener = undefined } },
          onCommand: () => () => undefined,
          onSendCommand: () => () => undefined,
          onSendRoomCommand: () => () => undefined,
          onCreateRoomCommand: (cb: typeof createRoomListener) => { createRoomListener = cb; return () => { createRoomListener = undefined } }
        }
      }
    })

    stopBridge = startMobileSyncBridge()
    const started = await server.start()
    stateListener?.(server.getState())
    const pair = parsePairingUri(started.pairUri!)!
    const base = `http://127.0.0.1:${started.port}`

    const pairRes = await fetch(`${base}/api/mobile/v1/pair?caps=orca-platform-v1,room-create-v1,snapshot-patch-v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairToken: pair.token, deviceName: 'Test Android', deviceModel: 'Android' })
    })
    expect(pairRes.status).toBe(200)
    const paired = (await pairRes.json()) as { deviceToken: string; capabilities?: string[] }
    expect(paired.capabilities).toEqual(['room-create-v1'])

    const wsUrl = `ws://127.0.0.1:${started.port}/api/mobile/v1/ws?token=${encodeURIComponent(paired.deviceToken)}`
    const legacyWs = new WebSocket(wsUrl)
    let ws: WebSocket | undefined

    let baseSnapshot: MobileWorkspaceSnapshot | undefined
    let baseRevision: number | undefined
    let syncEpoch: string | undefined
    let sawRunningRoom = false
    let partialRoomDeltas = 0
    const patches: MobileWorkspaceSnapshotPatch[] = []
    const revisionErrors: string[] = []
    const extraFullSnapshots: MobileWorkspaceSnapshot[] = []
    const legacyFrames: Array<{ type: string; snapshot?: MobileWorkspaceSnapshot; snapshotRevision?: number }> = []

    const waitForMessage = (socket: WebSocket, onFrame: (raw: WebSocket.RawData) => boolean) =>
      new Promise<void>((resolve, reject) => {
        const watchdog = setTimeout(() => reject(new Error('Timed out waiting for initial WebSocket snapshot')), 8_000)
        socket.once('error', (e) => { clearTimeout(watchdog); reject(e) })
        socket.on('message', (raw) => {
          if (!onFrame(raw)) return
          clearTimeout(watchdog)
          resolve()
        })
      })

    try {
      // Connect the legacy client first: each new socket triggers a renderer
      // refresh that advances syncRevision, so the patch client must receive
      // the latest base revision before incremental patches begin.
      await waitForMessage(legacyWs, (raw) => {
        const env = JSON.parse(String(raw)) as { type: string; snapshot?: MobileWorkspaceSnapshot; snapshotRevision?: number }
        if (env.type !== 'snapshot' && env.type !== 'snapshot_patch') return false
        legacyFrames.push(env)
        return env.type === 'snapshot' && Boolean(env.snapshot)
      })

      ws = new WebSocket(`${wsUrl}&caps=orca-platform-v1,room-create-v1,snapshot-patch-v1`)
      const patchWs = ws
      await waitForMessage(patchWs, (raw) => {
        const env = JSON.parse(String(raw)) as {
          type: string
          snapshot?: MobileWorkspaceSnapshot
          snapshotRevision?: number
          capabilities?: string[]
          patch?: MobileWorkspaceSnapshotPatch
        }
        if (env.type === 'snapshot' && env.snapshot) {
          if (!baseSnapshot) {
            expect(env.capabilities).toEqual(['room-create-v1'])
            expect(typeof env.snapshotRevision).toBe('number')
            baseSnapshot = env.snapshot
            baseRevision = env.snapshotRevision
            return true
          }
          extraFullSnapshots.push(env.snapshot)
          return false
        }
        if (env.type !== 'snapshot_patch' || !env.patch) return false
        if (baseSnapshot === undefined || baseRevision === undefined) {
          revisionErrors.push('Received snapshot_patch before base snapshot')
          return false
        }
        if (env.patch.baseRevision !== baseRevision) {
          revisionErrors.push(`Expected baseRevision ${baseRevision}, got ${env.patch.baseRevision}`)
        }
        if (syncEpoch === undefined) syncEpoch = env.patch.epoch
        else if (env.patch.epoch !== syncEpoch) revisionErrors.push(`Unexpected epoch ${env.patch.epoch}`)
        baseRevision = env.patch.revision
        patches.push(env.patch)
        if (env.patch.rooms?.upsert.some((room) => !('title' in room))) partialRoomDeltas++
        baseSnapshot = applyMobileSnapshotPatch(baseSnapshot, env.patch)
        if (baseSnapshot.rooms?.some((room) => room.running)) sawRunningRoom = true
        return false
      })

      const fullSnapshotsBeforeCreate = pushSnapshot.mock.calls.length
      const createRes = await fetch(`${base}/api/mobile/v1/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${paired.deviceToken}` },
        body: JSON.stringify({
          title: '手机发起互审',
          goal: '@Grok 研究 请和 @Muse 审阅 一起检查方案',
          memberIds: ['bot_grok', 'bot_muse'],
          mode: 'manual',
          turnLimit: 6,
          clientRequestId: 'and_roomcreate_e2e_1'
        })
      })
      const created = await createRes.json() as { ok: boolean; roomId?: string }
      expect(createRes.status).toBe(201)
      expect(created.roomId).toBeTruthy()
      const roomId = created.roomId!

      await vi.waitFor(async () => {
        const patchedRoom = baseSnapshot?.rooms?.find((r) => r.id === roomId)
        const legacyRoom = legacyFrames.at(-1)?.snapshot?.rooms?.find((r) => r.id === roomId)
        expect(patchedRoom?.isFinal).toBe(true)
        expect(legacyRoom?.isFinal).toBe(true)
        await roomRunFinished(roomId)
      }, { timeout: 8_000 })

      // The bridge sent a single base snapshot per refresh, then only incremental patches.
      expect(revisionErrors).toEqual([])
      expect(extraFullSnapshots).toEqual([])
      expect(pushSnapshot).toHaveBeenCalledTimes(fullSnapshotsBeforeCreate)
      expect(pushSnapshotPatch).toHaveBeenCalledTimes(patches.length)
      expect(patches.length).toBeGreaterThanOrEqual(2)

      // Room creation arrives as a full room upsert in the first patch; live turn
      // progress streams as partial room deltas before the final [FINAL] patch.
      expect(patches[0]).toMatchObject({
        epoch: syncEpoch,
        rooms: {
          upsert: [
            {
              id: roomId,
              title: '手机发起互审',
              running: true,
              isFinal: false,
              messages: [{ author: 'User', text: '@Grok 研究 请和 @Muse 审阅 一起检查方案' }]
            }
          ],
          remove: []
        }
      })
      expect(sawRunningRoom).toBe(true)
      expect(partialRoomDeltas).toBeGreaterThanOrEqual(1)

      // Legacy clients on the same broadcast receive only full, unversioned snapshots.
      expect(legacyFrames.length).toBeGreaterThanOrEqual(3)
      expect(legacyFrames.every((f) => f.type === 'snapshot' && f.snapshotRevision === undefined)).toBe(true)

      const expectedMessages = [
        ['User', '@Grok 研究 请和 @Muse 审阅 一起检查方案'],
        ['Grok 研究', '@Muse 审阅 请补充边界条件'],
        ['Muse 审阅', '[FINAL]\n方案已互审通过。']
      ]
      const patchedFinalRoom = baseSnapshot?.rooms?.find((r) => r.id === roomId)
      const legacyFinalRoom = legacyFrames.at(-1)?.snapshot?.rooms?.find((r) => r.id === roomId)
      for (const synced of [patchedFinalRoom, legacyFinalRoom]) {
        expect(synced?.isFinal).toBe(true)
        expect(synced?.running).toBe(false)
        expect(synced?.taskCounts.done).toBe(2)
        expect(synced?.messages.map((m) => [m.author, m.text])).toEqual(expectedMessages)
      }
      expect(patchedFinalRoom).toEqual(legacyFinalRoom)

      const desktopRoom = useRooms.getState().rooms.find((r) => r.id === roomId)
      expect(desktopRoom?.title).toBe('手机发起互审')
      expect(desktopRoom?.messages.map((m) => [m.author, m.text])).toEqual(expectedMessages)
      expect(patchedFinalRoom?.messages.at(-1)?.id).toBe(desktopRoom?.finalId)
      expect(grok.prompts[0]).toContain('Collaboration room: 手机发起互审')
    } finally {
      ws?.terminate()
      legacyWs.terminate()
    }
  })

  it('creates separate rooms when two paired devices reuse the same clientRequestId', async () => {
    const grok = createMockAgent('grok', 'Grok', () => '[FINAL]\nOK', 10)
    const muse = createMockAgent('meta-muse', 'Muse', () => '[FINAL]\nOK', 10)
    vi.spyOn(adapterRegistry, 'list').mockReturnValue([grok, muse])
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) => (id === 'grok' ? grok : id === 'meta-muse' ? muse : undefined))

    useBotStore.setState({
      bots: [makeBot('bot_grok', 'grok', 'Grok'), makeBot('bot_muse', 'meta-muse', 'Muse')],
      accounts: {
        acc_bot_grok: { id: 'acc_bot_grok', platformId: 'grok', status: 'online', handle: '@grok', displayName: 'Grok' },
        acc_bot_muse: { id: 'acc_bot_muse', platformId: 'meta-muse', status: 'online', handle: '@muse', displayName: 'Muse' }
      }
    })

    let stateListener: ((state: import('@shared/mobileSync').MobileSyncStateView) => void) | undefined
    let createRoomListener: ((cmd: MobileRoomCreateCommand) => MobileRoomCreateResult) | undefined

    server = new MobileSyncServer({
      defaultPort: 0,
      onCreateRoom: async (cmd) => createRoomListener?.(cmd) ?? { ok: false, status: 503, code: 'unavailable', message: 'no renderer' },
      refreshSnapshot: async () => {
        stateListener?.({ ...server!.getState(), snapshotRequestId: 'refresh' })
      },
      onStateChange: (st) => stateListener?.(st)
    })

    const { pushSnapshot, pushSnapshotPatch } = createMobileSyncIpcStub(() => server!)
    vi.stubGlobal('window', {
      electron: {
        mobileSync: {
          getState: async () => server!.getState(),
          pushSnapshot,
          pushSnapshotPatch,
          pushEvent: (ev: import('@shared/mobileSync').MobileBridgeLiveEvent) => server!.broadcastLiveEvent(ev),
          onStateChanged: (cb: typeof stateListener) => { stateListener = cb; return () => { stateListener = undefined } },
          onCommand: () => () => undefined,
          onSendCommand: () => () => undefined,
          onSendRoomCommand: () => () => undefined,
          onCreateRoomCommand: (cb: typeof createRoomListener) => { createRoomListener = cb; return () => { createRoomListener = undefined } }
        }
      }
    })

    stopBridge = startMobileSyncBridge()
    const started = await server.start()
    stateListener?.(server.getState())
    const base = `http://127.0.0.1:${started.port}`

    const pairDevice = async (deviceName: string, deviceModel: string) => {
      const pairUri = server!.getState().pairUri!
      const res = await fetch(`${base}/api/mobile/v1/pair?caps=room-create-v1`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairToken: parsePairingUri(pairUri)?.token, deviceName, deviceModel })
      })
      expect(res.status).toBe(200)
      return await res.json() as { deviceId: string; deviceToken: string }
    }
    const ios = await pairDevice('iPhone', 'iOS')
    const android = await pairDevice('Pixel', 'Android')

    const payload = {
      title: '同 ID 房间',
      memberIds: ['bot_grok', 'bot_muse'],
      mode: 'manual',
      clientRequestId: 'same_request_id'
    }
    const create = (deviceToken: string, body: unknown = payload) =>
      fetch(`${base}/api/mobile/v1/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
        body: JSON.stringify(body)
      })

    const iosRes = await create(ios.deviceToken)
    const androidRes = await create(android.deviceToken)
    expect(iosRes.status).toBe(201)
    expect(androidRes.status).toBe(201)
    const iosRoom = await iosRes.json() as { roomId: string }
    const androidRoom = await androidRes.json() as { roomId: string }
    expect(iosRoom.roomId).not.toBe(androidRoom.roomId)

    const iosRetry = await create(ios.deviceToken)
    const androidConflict = await create(android.deviceToken, { ...payload, title: '改标题' })
    expect(await iosRetry.json()).toEqual({ ok: true, roomId: iosRoom.roomId })
    expect(androidConflict.status).toBe(409)
    expect(useRooms.getState().rooms.map((r) => r.id).sort()).toEqual([iosRoom.roomId, androidRoom.roomId].sort())
  })
})
