import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import type { ConnectionStatus, IncomingMessage, OutgoingMessage, PlatformAdapter, SendReceipt } from '@adapters/types'
import { useBotStore } from '@/store/botStore'
import { deriveRoomTasks, SUPERSEDED_TASK_DETAIL } from '@/workspace/roomTasks'
import type { Bot, BotAccount } from '@/types'
import { roomFailureNotice, roomNoticeMember, type CollabRoom, type RoomMember } from './model'
import { flushRoomPersistence, retryRoomBrief, stopRoom, submitBrief, useRooms } from './roomStore'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function harkMember(botId: string, name: string, accountId = `acc_${botId}`): RoomMember {
  return { botId, name, accountId, platform: 'hark', cursor: 0 }
}

function setupRoom(opts: {
  roster: RoomMember[]
  mode?: CollabRoom['mode']
  coordinatorId?: string
  statuses?: Record<string, ConnectionStatus>
  sendMessage: (message: OutgoingMessage, emit: (msg: IncomingMessage) => void) => Promise<SendReceipt | void>
  connect?: (accountId: string) => Promise<ConnectionStatus>
  getStatus?: (accountId: string) => ConnectionStatus
  harkRpc?: (req: unknown) => Promise<unknown>
}) {
  vi.stubGlobal('window', {
    electron: {
      hark: { rpc: opts.harkRpc ?? vi.fn().mockResolvedValue({ ok: true, data: { conversationId: 'conv-1' } }) }
    }
  })
  const room: CollabRoom = {
    id: 'room-stall',
    title: '协作讨论',
    brief: '',
    members: opts.roster,
    mode: opts.mode ?? 'auto',
    limit: 8,
    messages: [],
    ...(opts.coordinatorId ? { coordinatorId: opts.coordinatorId } : {})
  }
  useRooms.setState({ rooms: [room], speakers: {}, liveReplies: {}, turnProgress: {}, errors: {}, slackDestinations: {} })
  const accounts: Record<string, BotAccount> = {}
  const bots: Bot[] = opts.roster.map((member) => {
    accounts[member.accountId] = {
      id: member.accountId,
      platformId: member.platform,
      displayName: member.name,
      handle: member.name,
      status: opts.statuses?.[member.accountId] ?? 'online'
    }
    return {
      id: member.botId,
      name: member.name,
      emoji: '',
      description: '',
      platformId: member.platform,
      groupId: 'g1',
      accountIds: [member.accountId],
      activeAccountId: member.accountId,
      memory: [],
      notes: '',
      createdAt: 1,
      unread: 0
    }
  })
  useBotStore.setState({ bots, accounts, typing: {}, activity: {} })

  const listeners = new Set<(msg: IncomingMessage) => void>()
  const adapter = {
    id: 'hark',
    name: 'Hark',
    getStatus: (accountId: string) => opts.getStatus?.(accountId) ?? accounts[accountId]?.status ?? 'online',
    connect: opts.connect ?? (async () => 'online' as const),
    subscribe: (cb: (event: { type: string; message?: IncomingMessage }) => void) => {
      const listener = (msg: IncomingMessage) => cb({ type: 'message', message: msg })
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    onMessage: (cb: (msg: IncomingMessage) => void) => {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    sendMessage: async (message: OutgoingMessage): Promise<SendReceipt> => {
      const emit = (msg: IncomingMessage) => {
        for (const listener of [...listeners]) listener(msg)
      }
      const receipt = await opts.sendMessage(message, emit)
      return receipt ?? { messageId: 'receipt', acceptedAt: Date.now(), sessionId: message.sessionId ?? 'conv-1' }
    }
  } as unknown as PlatformAdapter
  vi.spyOn(adapterRegistry, 'get').mockReturnValue(adapter)
  return { room, adapter }
}

describe('collaboration room failure and stall recovery (#128)', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electron: {} })
  })

  afterEach(() => {
    for (const room of useRooms.getState().rooms) stopRoom(room.id)
    flushRoomPersistence()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not wedge a follow-up brief behind a stuck predecessor turn on the same account', async () => {
    const zombie = deferred<SendReceipt>()
    const roster = [
      harkMember('hark-a', 'steel.slaloms-5f@icloud.com', 'shared-hark-account'),
      harkMember('hark-b', 'helper@icloud.com', 'shared-hark-account')
    ]
    let attempt = 0
    setupRoom({
      roster,
      sendMessage: async (msg, emit) => {
        attempt++
        if (attempt === 1) return zombie.promise
        msg.onAccepted?.()
        emit({
          id: `reply-${attempt}`,
          conversationId: msg.conversationId,
          accountId: msg.accountId,
          text: '[FINAL]\n我们可以协助调研、总结和编程。',
          createdAt: Date.now()
        })
      }
    })

    const first = submitBrief('room-stall', '你们能做什么')
    await vi.waitFor(() => expect(attempt).toBe(1))
    stopRoom('room-stall')
    await first

    const second = submitBrief('room-stall', '你们能做什么', { timeouts: { predecessorGraceMs: 30, turnMs: 200 } })
    await vi.waitFor(() => expect(attempt).toBe(2))
    await second

    const room = useRooms.getState().rooms[0]!
    expect(room.finalId).toBe(room.messages.at(-1)?.id)
    expect(useRooms.getState().speakers['room-stall']).toBeUndefined()
    const tasks = deriveRoomTasks(room)
    expect(tasks.counts.open).toBe(0)
    expect(tasks.isFinal).toBe(true)
    zombie.reject(new Error('late zombie failure'))
    await zombie.promise.catch(() => undefined)
  })

  it('fails a hung member turn cleanly, advances the queue, and recovers on retry', async () => {
    const roster = [
      harkMember('hark-a', 'steel.slaloms-5f@icloud.com'),
      harkMember('hark-b', 'helper@icloud.com')
    ]
    const hung = deferred<SendReceipt>()
    const calls: string[] = []
    setupRoom({
      roster,
      statuses: { 'acc_hark-a': 'error', 'acc_hark-b': 'online' },
      sendMessage: async (msg, emit) => {
        calls.push(msg.accountId)
        if (msg.accountId === 'acc_hark-b' && calls.filter((id) => id === 'acc_hark-b').length === 1) {
          msg.onAccepted?.()
          return hung.promise
        }
        msg.onAccepted?.()
        emit({
          id: `reply-${calls.length}`,
          conversationId: msg.conversationId,
          accountId: msg.accountId,
          text: '我可以回答这个问题。',
          createdAt: Date.now()
        })
      }
    })

    await submitBrief('room-stall', '你们能做什么', { timeouts: { turnMs: 40 } })
    let room = useRooms.getState().rooms[0]!
    expect(room.messages.at(-1)).toMatchObject({
      notice: true,
      text: 'helper@icloud.com 已收到消息，本轮还没有回复。'
    })
    expect(useRooms.getState().speakers['room-stall']).toBeUndefined()
    expect(useRooms.getState().errors['room-stall']).toContain('helper@icloud.com')
    expect(deriveRoomTasks(room).counts).toMatchObject({ open: 0, failed: 1 })

    await retryRoomBrief('room-stall')
    room = useRooms.getState().rooms[0]!
    expect(room.messages.at(-1)).toMatchObject({ author: 'helper@icloud.com', text: '我可以回答这个问题。' })
    expect(useRooms.getState().errors['room-stall']).toBeUndefined()
    expect(deriveRoomTasks(room).counts.open).toBe(0)
    hung.reject(new Error('late'))
    await hung.promise.catch(() => undefined)
  })

  it('aborts a hung Hark session creation immediately on stop and times out cleanly otherwise', async () => {
    const createPending = deferred<unknown>()
    const createConversation = vi.fn().mockReturnValue(createPending.promise)
    const sent: string[] = []
    const roster = [harkMember('hark-a', 'Alpha'), harkMember('hark-b', 'Beta')]
    setupRoom({
      roster,
      harkRpc: createConversation,
      sendMessage: async (msg, emit) => {
        sent.push(msg.accountId)
        emit({ id: `r-${sent.length}`, conversationId: msg.conversationId, accountId: msg.accountId, text: 'Done', createdAt: 1 })
      }
    })

    const first = submitBrief('room-stall', '@Alpha 你们能做什么')
    expect(createConversation).toHaveBeenCalledTimes(1)
    stopRoom('room-stall')
    await first

    createConversation.mockResolvedValueOnce({ ok: true, data: { conversationId: 'conv-beta' } })
    const second = submitBrief('room-stall', '@Beta 你们能做什么', { timeouts: { prepMs: 30 } })
    await second
    expect(sent).toEqual(['acc_hark-b'])

    createConversation.mockReturnValue(new Promise(() => {}))
    await submitBrief('room-stall', '@Alpha @Beta 你们能做什么', { timeouts: { prepMs: 30 } })
    const room = useRooms.getState().rooms[0]!
    expect(room.messages.some((m) => m.notice && m.text === 'Alpha 本轮未送达。')).toBe(true)
    expect(useRooms.getState().errors['room-stall']).toContain('@Alpha 创建会话超时')
    expect(sent).toEqual(['acc_hark-b', 'acc_hark-b'])
    expect(deriveRoomTasks(room).counts.open).toBe(0)
    createPending.resolve({ ok: true, data: { conversationId: 'late' } })
    await createPending.promise
  })

  it('refreshes a stale busy adapter status when no turn is actually running', async () => {
    let status: ConnectionStatus = 'busy'
    const connect = vi.fn(async () => {
      status = 'online'
      return 'online' as const
    })
    const send = vi.fn(async (msg: OutgoingMessage, emit: (m: IncomingMessage) => void) => {
      emit({ id: 'r1', conversationId: msg.conversationId, accountId: msg.accountId, text: ' recovered ', createdAt: 1 })
    })
    setupRoom({
      roster: [harkMember('hark-a', 'Alpha'), harkMember('hark-b', 'Beta')],
      getStatus: () => status,
      connect,
      sendMessage: async (msg, emit) => { await send(msg, emit) }
    })

    await submitBrief('room-stall', '@Alpha 你们能做什么')
    expect(connect).toHaveBeenCalledExactlyOnceWith('acc_hark-a')
    expect(useRooms.getState().rooms[0]?.messages.at(-1)).toMatchObject({ author: 'Alpha', text: 'recovered' })
  })

  it('strips protocol-only tags from displayed room replies', async () => {
    const send = vi.fn(async (msg: OutgoingMessage, emit: (m: IncomingMessage) => void) => {
      emit({
        id: 'r1', conversationId: msg.conversationId, accountId: msg.accountId,
        text: 'Done.<event-ref task_id="t1" event_id="e1" />\n<ElicitationsGroup message="Choose one"><Elicitation label="Alpha"/><Elicitation label="Beta"/></ElicitationsGroup>',
        createdAt: 1
      })
    })
    setupRoom({
      roster: [harkMember('hark-a', 'Alpha'), harkMember('hark-b', 'Beta')],
      sendMessage: async (msg, emit) => { await send(msg, emit) }
    })

    await submitBrief('room-stall', '@Alpha 你们能做什么')
    expect(useRooms.getState().rooms[0]?.messages.at(-1)).toMatchObject({
      author: 'Alpha',
      text: 'Done.\n\nChoose one\n- Alpha\n- Beta'
    })
  })

  it('posts a visible notice when the coordinator fails and closes stranded worker tasks', async () => {
    const roster = [harkMember('admin', 'Admin'), harkMember('muse', 'Muse'), harkMember('dot', 'Dot')]
    let adminCalls = 0
    setupRoom({
      roster,
      coordinatorId: 'admin',
      sendMessage: async (msg, emit) => {
        if (msg.accountId === 'acc_admin') {
          adminCalls++
          if (adminCalls === 2) throw new Error('Admin session expired')
          emit({ id: 'assign', conversationId: msg.conversationId, accountId: msg.accountId, text: '@Muse @Dot 请回答', createdAt: 1 })
          return
        }
        if (msg.accountId === 'acc_muse') throw new Error('Muse offline')
        emit({ id: 'never', conversationId: msg.conversationId, accountId: msg.accountId, text: 'unused', createdAt: 1 })
      }
    })

    await submitBrief('room-stall', '你们能做什么')
    const room = useRooms.getState().rooms[0]!
    const notices = room.messages.filter((m) => m.notice).map((m) => m.text)
    expect(notices).toEqual(['Muse 本轮未送达。', 'Admin 本轮未送达。'])
    expect(useRooms.getState().errors['room-stall']).toContain('Admin session expired')
    const snapshot = deriveRoomTasks(room, { error: useRooms.getState().errors['room-stall'] })
    expect(snapshot.counts.open).toBe(0)
    expect(snapshot.members.find((m) => m.botId === 'admin')?.state).toBe('failed')
  })

  it('attributes a failure notice to the named member instead of the last queued peer', async () => {
    const roster = [harkMember('muse', 'Muse'), harkMember('dot', 'Dot')]
    setupRoom({
      roster,
      mode: 'manual',
      sendMessage: async (msg, emit) => {
        if (msg.accountId === 'acc_muse') throw new Error('Muse undelivered')
        emit({ id: 'dot-reply', conversationId: msg.conversationId, accountId: msg.accountId, text: 'Dot 已完成', createdAt: 10 })
      }
    })

    await submitBrief('room-stall', '@Muse @Dot 你们能做什么')
    const room = useRooms.getState().rooms[0]!
    const snapshot = deriveRoomTasks(room, { error: useRooms.getState().errors['room-stall'] })
    expect(snapshot.tasks.map((t) => [t.assigneeBotId, t.state])).toEqual([
      ['muse', 'failed'],
      ['dot', 'done']
    ])
    expect(snapshot.counts).toEqual({ open: 0, working: 0, done: 1, failed: 1, total: 2 })
  })

  it('closes superseded queued tasks when a newer brief does not reassign them', () => {
    const room: CollabRoom = {
      id: 'r',
      title: '协作',
      brief: '@Muse follow up',
      mode: 'manual',
      limit: 8,
      members: [harkMember('muse', 'Muse'), harkMember('dot', 'Dot')],
      messages: [
        { id: 'm1', author: 'User', text: '@Muse @Dot 你们能做什么', createdAt: 1 },
        { id: 'm2', author: 'Muse', authorBotId: 'muse', text: '先回答一部分', createdAt: 2 },
        { id: 'm3', author: 'User', text: '@Muse follow up', createdAt: 3 }
      ]
    }
    const snapshot = deriveRoomTasks(room)
    expect(snapshot.tasks.map((t) => [t.assigneeBotId, t.state])).toEqual([
      ['muse', 'done'],
      ['dot', 'failed'],
      ['muse', 'queued']
    ])
    expect(snapshot.members.find((m) => m.botId === 'dot')).toMatchObject({ state: 'failed', detail: SUPERSEDED_TASK_DETAIL })
    expect(snapshot.counts.open).toBe(1)
  })

  it('retries the failed member explicitly and reconnects an offline account', async () => {
    const roster = [harkMember('hark-a', 'steel.slaloms-5f@icloud.com'), harkMember('hark-b', 'helper@icloud.com')]
    const calls: string[] = []
    const connectAccount = vi.fn().mockResolvedValue(undefined)
    useBotStore.setState({ connectAccount })
    setupRoom({
      roster,
      sendMessage: async (msg, emit) => {
        calls.push(msg.accountId)
        if (calls.length === 1) {
          useBotStore.setState((s) => ({
            accounts: { ...s.accounts, 'acc_hark-a': { ...s.accounts['acc_hark-a']!, status: 'error' } }
          }))
          throw new Error('Hark unauthorized')
        }
        emit({ id: 'ok', conversationId: msg.conversationId, accountId: msg.accountId, text: '[FINAL]\n已恢复', createdAt: 5 })
      }
    })

    await submitBrief('room-stall', '你们能做什么')
    expect(calls).toEqual(['acc_hark-a'])
    expect(useRooms.getState().rooms[0]?.messages.at(-1)?.text).toBe('steel.slaloms-5f@icloud.com 本轮未送达。')

    await retryRoomBrief('room-stall')
    expect(connectAccount).toHaveBeenCalledExactlyOnceWith('acc_hark-a')
    expect(calls).toEqual(['acc_hark-a', 'acc_hark-a'])
    expect(useRooms.getState().rooms[0]?.messages.at(-2)?.text).toContain('@steel.slaloms-5f@icloud.com 你们能做什么')
    expect(useRooms.getState().rooms[0]?.messages.at(-1)?.text).toBe('[FINAL]\n已恢复')
    expect(useRooms.getState().rooms[0]?.finalId).toBe(useRooms.getState().rooms[0]?.messages.at(-1)?.id)
  })

  it('matches room failure notices to exact member names, preferring longer names', () => {
    const roster = [harkMember('muse', 'Muse'), harkMember('agent', 'Muse · agent 1'), harkMember('hark', 'a@icloud.com')]
    expect(roomNoticeMember(roomFailureNotice('Muse · agent 1', false), roster)?.botId).toBe('agent')
    expect(roomNoticeMember(roomFailureNotice('a@icloud.com', true), roster)?.botId).toBe('hark')
    expect(roomNoticeMember('The message wasn’t delivered to Muse.', roster)?.botId).toBe('muse')
    expect(roomNoticeMember('@Dot timed out', roster)?.botId).toBeUndefined()
  })
})
