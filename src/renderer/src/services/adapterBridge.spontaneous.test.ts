import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import type { PlatformAdapter, PlatformId } from '@adapters/types'
import { CueAdapter } from '@adapters/cue/CueAdapter'
import { DotAdapter } from '@adapters/dot/DotAdapter'
import { DsBotAdapter } from '@adapters/dsbot/DsBotAdapter'
import { MuseAdapter } from '@adapters/meta-muse/adapter'
import type { Bot, BotAccount } from '@/types'
import type { CollabRoom, RoomMember } from '@/rooms/model'
import { flushRoomPersistence, stopRoom, useRooms } from '@/rooms/roomStore'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { historyRefreshCoordinator } from '@/store/historyRefresh'
import { startAdapterBridge } from './adapterBridge'

function makeBot(platformId: PlatformId, id: string, sessionId: string, patch: Partial<Bot> = {}): Bot {
  const activeAccountId = `acc_${id}`
  return {
    id,
    name: `Bot ${id}`,
    emoji: '',
    description: '',
    platformId,
    groupId: 'g-work',
    accountIds: [activeAccountId],
    activeAccountId,
    activeSessionId: sessionId,
    ...(platformId === 'cue' || platformId === 'ds-bot' ? { selectedAgentId: `agent_${id}` } : {}),
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0,
    ...patch
  }
}

function makeAccount(bot: Bot): BotAccount {
  return {
    id: bot.activeAccountId,
    platformId: bot.platformId,
    displayName: bot.name,
    handle: '',
    status: 'online'
  }
}

function makeRoom(id: string, bots: Bot[]): CollabRoom {
  const members: RoomMember[] = bots.map((bot) => ({
    botId: bot.id,
    accountId: bot.activeAccountId,
    platform: bot.platformId,
    name: bot.name,
    agentId: bot.selectedAgentId,
    sessionId: bot.activeSessionId,
    cursor: 0
  }))
  return { id, title: `Room ${id}`, brief: '', members, mode: 'manual', limit: 8, messages: [], createdAt: 1 }
}

describe('adapterBridge spontaneous room forwarding', () => {
  let stop: (() => void) | undefined
  let emitMuse: (event: Record<string, unknown>) => void
  let emitCue: (event: Record<string, unknown>) => void
  let emitDsBot: (event: Record<string, unknown>) => void
  let emitDot: (event: Record<string, unknown>) => void
  let dotRpc: ReturnType<typeof vi.fn>
  let cueBot: Bot
  let museBot: Bot
  let dotBot: Bot
  let dsBot: Bot

  beforeEach(() => {
    historyRefreshCoordinator.clear()
    type Cb = (event: never) => void
    const channel = () => {
      const listeners = new Set<(event: Record<string, unknown>) => void>()
      return {
        onEvent: (cb: Cb) => {
          listeners.add(cb as (event: Record<string, unknown>) => void)
          return () => { listeners.delete(cb as (event: Record<string, unknown>) => void) }
        },
        emit: (event: Record<string, unknown>) => { for (const cb of listeners) cb(event) }
      }
    }
    const museChannel = channel()
    const cueChannel = channel()
    const dsChannel = channel()
    const dotChannel = channel()
    dotRpc = vi.fn()
    vi.stubGlobal('window', {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      electron: {
        muse: {
          onEvent: museChannel.onEvent,
          ensure: vi.fn().mockResolvedValue({ accountId: 'acc_bot-muse', signedIn: true, ready: true, pendingApprovals: 0 }),
          rpc: vi.fn().mockResolvedValue({})
        },
        cue: {
          onEvent: cueChannel.onEvent,
          rpc: vi.fn().mockResolvedValue({ ok: true, data: {} })
        },
        dsBot: {
          onEvent: dsChannel.onEvent,
          rpc: vi.fn().mockResolvedValue({ ok: true, data: {} })
        },
        dot: {
          onEvent: dotChannel.onEvent,
          rpc: dotRpc
        }
      }
    })
    emitMuse = museChannel.emit
    emitCue = cueChannel.emit
    emitDsBot = dsChannel.emit
    emitDot = dotChannel.emit

    const adapters = [new MuseAdapter(), new CueAdapter(), new DsBotAdapter(), new DotAdapter()] as PlatformAdapter[]
    vi.spyOn(adapterRegistry, 'list').mockReturnValue(adapters)
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id: PlatformId) => adapters.find((a) => a.id === id))

    cueBot = makeBot('cue', 'bot-cue', 'sess-cue')
    museBot = makeBot('meta-muse', 'bot-muse', 'sess-muse', { name: 'Meta Muse' })
    dotBot = makeBot('dot', 'bot-dot', 'sess-dot')
    dsBot = makeBot('ds-bot', 'bot-ds', 'sess-ds')
    const bots = [cueBot, museBot, dotBot, dsBot]
    useBotStore.setState({
      bots,
      accounts: Object.fromEntries(bots.map((b) => [b.activeAccountId, makeAccount(b)])),
      messages: {},
      typing: {},
      activity: {},
      selectedBotId: null,
      settingsOpen: false,
      canvasOpen: false,
      webSessionOpen: false
    })
    useRooms.setState({
      rooms: [makeRoom('room-a', [cueBot, museBot, dotBot]), makeRoom('room-b', [cueBot])],
      speakers: {},
      errors: {},
      liveReplies: {},
      turnProgress: {}
    })
    stop = startAdapterBridge()
  })

  afterEach(() => {
    stop?.()
    stop = undefined
    for (const room of useRooms.getState().rooms) stopRoom(room.id)
    flushRoomPersistence()
    flushWorkspacePersistence()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const roomPosts = (roomId: string) => useRooms.getState().rooms.find((r) => r.id === roomId)?.messages ?? []

  it('dedupes re-emitted spontaneous message IDs per room while keeping distinct IDs with identical text', () => {
    emitCue({
      type: 'stream', accountId: cueBot.activeAccountId, sessionId: 'sess-cue', agentId: 'agent_bot-cue',
      messageId: 'cue_push_1', text: 'Morning report', done: true
    })
    emitCue({
      type: 'stream', accountId: cueBot.activeAccountId, sessionId: 'sess-cue', agentId: 'agent_bot-cue',
      messageId: 'cue_push_1', text: 'Morning report (final)', done: true
    })
    expect(roomPosts('room-a').map((m) => m.text)).toEqual(['Morning report'])
    expect(roomPosts('room-b').map((m) => m.text)).toEqual(['Morning report'])
    expect(roomPosts('room-a')[0]).toMatchObject({ authorBotId: cueBot.id })

    emitCue({
      type: 'stream', accountId: cueBot.activeAccountId, sessionId: 'sess-cue', agentId: 'agent_bot-cue',
      messageId: 'cue_push_2', text: 'Morning report', done: true
    })
    expect(roomPosts('room-a').map((m) => m.text)).toEqual(['Morning report', 'Morning report'])
    expect(roomPosts('room-b').map((m) => m.text)).toEqual(['Morning report', 'Morning report'])
    expect(useBotStore.getState().messages[cueBot.id]?.map((m) => m.text)).toEqual(['Morning report (final)', 'Morning report'])
  })

  it('does not forward native-web-UI Muse replies into rooms', () => {
    emitMuse({
      type: 'stream', accountId: museBot.activeAccountId, conversationId: museBot.id, sessionId: 'sess-muse',
      messageId: 'muse_native_web_1', text: 'Private web UI answer', done: true
    })
    expect(useBotStore.getState().messages[museBot.id]?.map((m) => m.text)).toEqual(['Private web UI answer'])
    expect(roomPosts('room-a')).toEqual([])
  })

  it('does not forward multi-bubble 1-on-1 Dot replies into rooms', async () => {
    dotRpc.mockImplementation(async (req: { op: string; accountId?: string; turnId?: string }) => {
      if (req.op !== 'sendMessage') return { ok: true, data: null }
      emitDot({ type: 'sent', accountId: req.accountId, turnId: req.turnId })
      return {
        ok: true,
        data: {
          roomId: 'sess-dot',
          replies: [
            { id: 'b1', text: 'First private bubble' },
            { id: 'b2', text: 'Second private bubble' }
          ]
        }
      }
    })
    await useBotStore.getState().sendMessage(dotBot.id, 'Private question')
    expect(useBotStore.getState().messages[dotBot.id]?.filter((m) => m.role === 'bot').map((m) => m.text)).toEqual([
      'First private bubble', 'Second private bubble'
    ])
    expect(roomPosts('room-a')).toEqual([])
  })

  it('does not forward late replies to a recent 1-on-1 turn even after an intervening delta row', () => {
    const now = Date.now()
    useBotStore.setState((s) => ({
      messages: {
        ...s.messages,
        [cueBot.id]: [
          {
            id: 'u1', botId: cueBot.id, accountId: cueBot.activeAccountId, role: 'user',
            text: 'Secret 1:1 prompt', createdAt: now - 5_000, delivery: 'no-reply'
          },
          {
            id: 'delta1', botId: cueBot.id, accountId: cueBot.activeAccountId, role: 'bot',
            text: 'Partial private chunk', createdAt: now - 4_000
          }
        ]
      }
    }))
    emitCue({
      type: 'stream', accountId: cueBot.activeAccountId, sessionId: 'sess-cue', agentId: 'agent_bot-cue',
      messageId: 'late_1', text: 'Late private answer', done: true
    })
    expect(useBotStore.getState().messages[cueBot.id]?.at(-1)?.text).toBe('Late private answer')
    expect(roomPosts('room-a')).toEqual([])
    expect(roomPosts('room-b')).toEqual([])
  })

  it('forwards DS Bot background-feed pushes without requestId and dedupes by message ID', () => {
    const roomWithDs: CollabRoom = makeRoom('room-ds', [dsBot])
    useRooms.setState((s) => ({ rooms: [...s.rooms, roomWithDs] }))
    const push = {
      type: 'stream', accountId: dsBot.activeAccountId, agentId: 'agent_bot-ds',
      messageId: 'ds_push_1', text: 'Background task finished', done: true
    }
    emitDsBot(push)
    emitDsBot(push)
    expect(roomPosts('room-ds').map((m) => m.text)).toEqual(['Background task finished'])
  })

  it('ignores room-turn replies and raw [TOOL] posts', () => {
    emitCue({
      type: 'stream', accountId: cueBot.activeAccountId, conversationId: 'room-turn-room-a-1', sessionId: 'sess-cue',
      messageId: 'room_reply_1', text: 'Room turn reply', done: true
    })
    emitDsBot({
      type: 'stream', accountId: dsBot.activeAccountId, conversationId: dsBot.id,
      messageId: 'tool_1', text: '[TOOL] {"name":"read","args":{"path":"."}}', done: true
    })
    expect(roomPosts('room-a')).toEqual([])
    expect(roomPosts('room-b')).toEqual([])
  })

  it('auto-renames default Muse bot names without locking them', () => {
    emitMuse({
      type: 'identity', accountId: museBot.activeAccountId,
      identity: { displayName: 'Alice', avatarDataUrl: null }
    })
    const renamed = useBotStore.getState().bots.find((b) => b.id === museBot.id)
    expect(renamed?.name).toBe('Muse · Alice')
    expect(renamed?.nameLocked).toBe(false)
  })
})
