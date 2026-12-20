import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '@/types'
import { useBotStore } from '@/store/botStore'
import { visibleRoomMessages, type CollabRoom, type RoomMember, type RoomMessage } from './model'
import { appendSpontaneousBotMessage, flushRoomPersistence, stopRoom, submitBrief, useRooms } from './roomStore'

const muse: RoomMember = { botId: 'bot-muse', accountId: 'acc-muse', platform: 'meta-muse', name: 'Muse', cursor: 0 }
const dot: RoomMember = { botId: 'bot-dot', accountId: 'acc-dot', platform: 'dot', name: 'Dot', cursor: 0 }

function makeRoom(id: string, members: RoomMember[], messages: RoomMessage[] = []): CollabRoom {
  return { id, title: id, brief: 'Keep my brief', members, mode: 'manual', limit: 8, messages, createdAt: 1 }
}

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { map.set(key, String(value)) }),
    removeItem: vi.fn((key: string) => { map.delete(key) }),
    clear: vi.fn(() => map.clear()),
    key: vi.fn((index: number) => [...map.keys()][index] ?? null),
    get length() { return map.size }
  }
}

describe('appendSpontaneousBotMessage and room transcript visibility', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    const bots = [muse, dot].map((m) => ({
      id: m.botId, name: m.name, platformId: m.platform, accountIds: [m.accountId], activeAccountId: m.accountId
    })) as Bot[]
    useBotStore.setState({
      bots,
      accounts: {
        'acc-muse': { id: 'acc-muse', platformId: 'meta-muse', displayName: 'Muse', handle: '', status: 'online' },
        'acc-dot': { id: 'acc-dot', platformId: 'dot', displayName: 'Dot', handle: '', status: 'online' }
      },
      messages: {}
    })
    useRooms.setState({
      rooms: [makeRoom('room-1', [muse, dot]), makeRoom('room-2', [muse]), makeRoom('room-3', [dot])],
      speakers: {},
      errors: {},
      liveReplies: {},
      turnProgress: {}
    })
  })

  afterEach(() => {
    for (const room of useRooms.getState().rooms) stopRoom(room.id)
    flushRoomPersistence()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('appends only to rooms containing the bot without starting a run or overwriting the brief', () => {
    appendSpontaneousBotMessage('bot-muse', 'Proactive update', 'src-1')
    const rooms = useRooms.getState().rooms
    expect(rooms.find((r) => r.id === 'room-1')?.messages).toEqual([
      expect.objectContaining({ author: 'Muse', authorBotId: 'bot-muse', text: 'Proactive update' })
    ])
    expect(rooms.find((r) => r.id === 'room-2')?.messages).toHaveLength(1)
    expect(rooms.find((r) => r.id === 'room-3')?.messages).toHaveLength(0)
    expect(rooms.every((r) => r.brief === 'Keep my brief')).toBe(true)
    expect(useRooms.getState().speakers).toEqual({})
  })

  it('dedupes by message ID per room even when text differs or after rehydration', async () => {
    appendSpontaneousBotMessage('bot-muse', 'Status: running', 'src-dup')
    appendSpontaneousBotMessage('bot-muse', 'Status: done', 'src-dup')
    expect(useRooms.getState().rooms.find((r) => r.id === 'room-1')?.messages.map((m) => m.text)).toEqual(['Status: running'])
    expect(useRooms.getState().rooms.find((r) => r.id === 'room-2')?.messages.map((m) => m.text)).toEqual(['Status: running'])

    flushRoomPersistence()
    await useRooms.persist.rehydrate()
    appendSpontaneousBotMessage('bot-muse', 'Status: done', 'src-dup')
    expect(useRooms.getState().rooms.find((r) => r.id === 'room-1')?.messages).toHaveLength(1)
    expect(useRooms.getState().rooms.find((r) => r.id === 'room-2')?.messages).toHaveLength(1)
  })

  it('keeps legitimate repeated spontaneous texts that have distinct message IDs', () => {
    appendSpontaneousBotMessage('bot-muse', 'Done', 'src-a')
    appendSpontaneousBotMessage('bot-muse', 'Done', 'src-b')
    expect(useRooms.getState().rooms.find((r) => r.id === 'room-1')?.messages.map((m) => m.text)).toEqual(['Done', 'Done'])
  })

  it('keeps media-only localOnly room posts visible while hiding raw [TOOL] request and result rows', () => {
    const messages: RoomMessage[] = [
      { id: 'p1', author: 'Muse', authorBotId: 'bot-muse', text: '[TOOL] {"name":"read","args":{"path":"a"}}', localOnly: true, createdAt: 1 },
      { id: 'p2', author: 'Tool', text: 'secret tool output', createdAt: 2, references: [{ label: 'Requested tool', text: 'read' }] },
      { id: 'p3', author: 'Muse', authorBotId: 'bot-muse', text: '', localOnly: true, createdAt: 3,
        media: [{ kind: 'image', path: 'grokatt://img', name: 'img.png' }],
        mediaSource: { accountId: 'acc-muse', platform: 'meta-muse' } },
      { id: 'p4', author: 'Muse', authorBotId: 'bot-muse', text: '[FINAL]', final: true, localOnly: true, createdAt: 4,
        media: [{ kind: 'file', path: 'grokatt://doc', name: 'report.pdf' }],
        mediaSource: { accountId: 'acc-muse', platform: 'meta-muse' } },
      { id: 'p5', author: 'Tool', text: '工具请求失败：denied', localOnly: true, createdAt: 5 }
    ]
    expect(visibleRoomMessages(messages).map((m) => m.id)).toEqual(['p3', 'p4'])
    expect(visibleRoomMessages(messages.slice(0, 2))).toEqual([])
    expect(submitBrief).toBeTypeOf('function')
  })
})
