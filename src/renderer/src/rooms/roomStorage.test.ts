import { describe, expect, it, vi } from 'vitest'
import type { CollabRoom, RoomMessage } from './model'
import { createShardedRoomStorage, roomShardKey, type RoomPersistedState } from './roomStorage'

const KEY = 'botark-collaboration-rooms'

function makeStorage(maxTotalChars = Infinity, maxKeyChars = Infinity) {
  const map = new Map<string, string>()
  const ops: Array<{ op: 'set' | 'remove'; key: string }> = []
  let usedChars = 0
  return {
    map,
    ops,
    get length() { return map.size },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem(k: string, v: string) {
      const nextUsed = usedChars - (map.get(k)?.length ?? 0) + v.length
      if (v.length > maxKeyChars || nextUsed > maxTotalChars) {
        throw new DOMException('Storage is full', 'QuotaExceededError')
      }
      usedChars = nextUsed
      ops.push({ op: 'set', key: k })
      map.set(k, v)
    },
    removeItem(k: string) {
      usedChars -= map.get(k)?.length ?? 0
      ops.push({ op: 'remove', key: k })
      map.delete(k)
    }
  }
}

const post = (id: string, text = `body ${id}`, patch: Partial<RoomMessage> = {}): RoomMessage => ({
  id,
  author: 'Agent',
  authorBotId: 'bot-1',
  text,
  createdAt: 1_760_000_000_000,
  ...patch
})

const room = (id: string, messages: RoomMessage[], patch: Partial<CollabRoom> = {}): CollabRoom => ({
  id,
  title: `Title ${id}`,
  members: [{ botId: 'bot-1', accountId: 'acc-1', platform: 'hermes', name: 'Agent', cursor: messages.length }],
  messages,
  mode: 'auto',
  limit: 8,
  brief: `Brief ${id}`,
  ...patch
})

function makeState(): RoomPersistedState {
  return {
    rooms: [
      room('room-a', [post('a1'), post('a2', 'reply', { final: true })], { finalId: 'a2', pinned: true }),
      room('room/"b"', [post('b1')], { slackChannel: 'C1', slackThread: '123.45', slackParent: 'room-a' }),
      room('room-empty', [])
    ]
  }
}

function readState(persistence: ReturnType<typeof createShardedRoomStorage>) {
  return persistence.storage.getItem(KEY) as { state: RoomPersistedState; version?: number } | null
}

describe('createShardedRoomStorage', () => {
  it('round-trips room metadata, order, and per-room message shards with semantic parity', () => {
    const store = makeStorage()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    persistence.storage.setItem(KEY, { state, version: 0 })

    expect(store.map.has(roomShardKey(KEY, 'room-a'))).toBe(true)
    expect(store.map.has(roomShardKey(KEY, 'room/"b"'))).toBe(true)
    expect(store.map.has(roomShardKey(KEY, 'room-empty'))).toBe(false)

    const envelope = JSON.parse(store.getItem(KEY)!) as {
      state: { rooms: CollabRoom[] }
      roomShards: Record<string, number>
      version: number
    }
    expect(envelope.state.rooms.map((r) => r.id)).toEqual(['room-a', 'room/"b"', 'room-empty'])
    expect(envelope.state.rooms.every((r) => r.messages.length === 0)).toBe(true)
    expect(envelope.roomShards).toEqual({ 'room-a': 2, 'room/"b"': 1 })

    const restored = readState(persistence)!
    expect(restored.version).toBe(0)
    expect(restored.state).toEqual(state)
  })

  it('writes dirty shards before the manifest and skips clean shards on metadata-only edits', () => {
    const store = makeStorage()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    persistence.storage.setItem(KEY, { state, version: 0 })
    expect(store.ops.at(-1)).toEqual({ op: 'set', key: KEY })
    store.ops.length = 0

    // Metadata-only edit on room-a: no shard write, only the manifest envelope.
    const renamed: RoomPersistedState = {
      rooms: state.rooms.map((r) => (r.id === 'room-a' ? { ...r, title: 'Renamed' } : r))
    }
    persistence.storage.setItem(KEY, { state: renamed, version: 0 })
    expect(store.ops).toEqual([{ op: 'set', key: KEY }])

    // Appending a turn to room-b writes only room-b's shard, then the envelope.
    store.ops.length = 0
    const withTurn: RoomPersistedState = {
      rooms: renamed.rooms.map((r) => (r.id === 'room/"b"'
        ? { ...r, messages: [...r.messages, post('b2')], finalId: 'b2' }
        : r))
    }
    persistence.storage.setItem(KEY, { state: withTurn, version: 0 })
    expect(store.ops).toEqual([
      { op: 'set', key: roomShardKey(KEY, 'room/"b"') },
      { op: 'set', key: KEY }
    ])
    expect(readState(persistence)!.state).toEqual(withTurn)
  })

  it('caches serialized messages across appends to the same room', () => {
    const store = makeStorage()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const toJSON = vi.fn(function (this: RoomMessage) { return { ...this } })
    const first = { ...post('m1'), toJSON }
    const second = { ...post('m2'), toJSON }
    const r = room('room-cache', [first])
    persistence.storage.setItem(KEY, { state: { rooms: [r] }, version: 0 })
    expect(toJSON).toHaveBeenCalledTimes(1)

    persistence.storage.setItem(KEY, { state: { rooms: [{ ...r, messages: [first, second] }] }, version: 0 })
    expect(toJSON).toHaveBeenCalledTimes(2)
  })

  it('does not publish a new manifest when a shard write fails', () => {
    const store = makeStorage()
    const onError = vi.fn()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0, onError })
    const state = makeState()
    persistence.storage.setItem(KEY, { state, version: 0 })
    const savedEnvelope = store.getItem(KEY)

    const fail = vi.spyOn(store, 'setItem').mockImplementation((k) => {
      if (k === roomShardKey(KEY, 'room-a')) throw new Error('disk full')
      throw new DOMException('Storage is full', 'QuotaExceededError')
    })
    persistence.storage.setItem(KEY, {
      state: { rooms: state.rooms.map((r) => (r.id === 'room-a' ? { ...r, title: 'Uncommitted', messages: [...r.messages, post('a3')] } : r)) },
      version: 0
    })
    expect(onError).toHaveBeenCalledOnce()
    expect(store.getItem(KEY)).toBe(savedEnvelope)
    fail.mockRestore()
  })

  it('reads legacy single-key snapshots and migrates them to shards on the next write', () => {
    const store = makeStorage()
    const state = makeState()
    store.setItem(KEY, JSON.stringify({ state, version: 0 }))

    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    expect(readState(persistence)!.state).toEqual(state)

    persistence.storage.setItem(KEY, { state, version: 0 })
    const envelope = JSON.parse(store.getItem(KEY)!) as { roomShards?: Record<string, number> }
    expect(Object.keys(envelope.roomShards ?? {}).sort()).toEqual(['room-a', 'room/"b"'])
    expect(readState(persistence)!.state).toEqual(state)
  })

  it('falls back to inline messages or an empty list when a shard is missing or corrupt', () => {
    const store = makeStorage()
    store.setItem(KEY, JSON.stringify({
      state: { rooms: [room('corrupt', []), room('missing', []), room('inline', [post('keep')])] },
      roomShards: { corrupt: 2, missing: 1, inline: 1 },
      version: 0
    }))
    store.setItem(roomShardKey(KEY, 'corrupt'), '{not-json')

    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const restored = readState(persistence)!.state.rooms
    expect(restored.map((r) => [r.id, r.messages])).toEqual([
      ['corrupt', []],
      ['missing', []],
      ['inline', [post('keep')]]
    ])
  })

  it('does not rewrite unchanged shards after cold rehydrate and merge rebinding', () => {
    const store = makeStorage()
    const writer = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    writer.storage.setItem(KEY, { state, version: 0 })

    const reader = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const restored = readState(reader)!
    // Simulate roomStore's merge cloning normalized room objects before onRehydrateStorage.
    const merged = restored.state.rooms.map((r) => ({
      ...r,
      messages: r.messages.map((m) => (r.finalId === m.id ? { ...m, final: true } : m))
    }))
    reader.rebindRestored(merged, restored.version)
    store.ops.length = 0

    // Transient update with the same rooms reference writes nothing.
    reader.storage.setItem(KEY, { state: { rooms: merged }, version: restored.version })
    expect(store.ops).toEqual([])

    // Editing only room-b leaves room-a's shard untouched.
    const next = merged.map((r) => (r.id === 'room/"b"' ? { ...r, messages: [...r.messages, post('b2')] } : r))
    reader.storage.setItem(KEY, { state: { rooms: next }, version: restored.version })
    expect(store.ops).toEqual([
      { op: 'set', key: roomShardKey(KEY, 'room/"b"') },
      { op: 'set', key: KEY }
    ])
  })

  it('prunes deleted and emptied room shards, cleans orphans, and clears everything on removeItem', () => {
    const store = makeStorage()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    persistence.storage.setItem(KEY, { state, version: 0 })
    expect(store.map.size).toBe(3)

    const next: RoomPersistedState = {
      rooms: state.rooms
        .filter((r) => r.id !== 'room/"b"')
        .map((r) => (r.id === 'room-a' ? { ...r, messages: [] } : r))
    }
    persistence.storage.setItem(KEY, { state: next, version: 0 })
    expect(store.map.has(roomShardKey(KEY, 'room/"b"'))).toBe(false)
    expect(store.map.has(roomShardKey(KEY, 'room-a'))).toBe(false)

    store.setItem(`${KEY}:room:orphan`, '[]')
    persistence.storage.removeItem(KEY)
    expect(store.map.size).toBe(0)
  })

  it('sweeps pre-existing crash-orphaned room shards once after rehydrate without touching manifest-referenced shards', () => {
    const store = makeStorage()
    const writer = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    writer.storage.setItem(KEY, { state: makeState(), version: 0 })

    // Simulate a crash between Phase 1 (dirty shard write) and manifest commit / Phase 2 pruning.
    store.setItem(roomShardKey(KEY, 'crash-new-room'), JSON.stringify([post('orphan-1')]))
    store.setItem(`${KEY}:room:%E0%A4%A`, JSON.stringify([post('malformed-key')]))
    store.setItem('unrelated:key', 'keep')
    const envelope = JSON.parse(store.getItem(KEY)!) as { roomShards: Record<string, number> }
    // A manifest-referenced shard whose payload is temporarily unreadable must survive the sweep.
    envelope.roomShards['corrupt-live'] = 2
    store.setItem(KEY, JSON.stringify(envelope))
    store.setItem(roomShardKey(KEY, 'corrupt-live'), '{not-json')
    store.ops.length = 0

    const reader = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const restored = readState(reader)!
    expect(restored.state.rooms.find((r) => r.id === 'room-a')?.messages).toHaveLength(2)
    expect(store.map.has(roomShardKey(KEY, 'crash-new-room'))).toBe(false)
    expect(store.map.has(`${KEY}:room:%E0%A4%A`)).toBe(false)
    expect(store.map.has(roomShardKey(KEY, 'room-a'))).toBe(true)
    expect(store.map.has(roomShardKey(KEY, 'room/"b"'))).toBe(true)
    expect(store.map.has(roomShardKey(KEY, 'corrupt-live'))).toBe(true)
    expect(store.getItem('unrelated:key')).toBe('keep')
    expect(store.ops).toEqual([
      { op: 'remove', key: roomShardKey(KEY, 'crash-new-room') },
      { op: 'remove', key: `${KEY}:room:%E0%A4%A` }
    ])

    // A metadata-only flush after rehydrate does not repeat the global orphan sweep.
    store.ops.length = 0
    const renamed = restored.state.rooms.map((r) => (r.id === 'room-a' ? { ...r, title: 'Renamed' } : r))
    reader.rebindRestored(restored.state.rooms, restored.version)
    reader.storage.setItem(KEY, { state: { rooms: renamed }, version: 0 })
    expect(store.ops).toEqual([{ op: 'set', key: KEY }])
  })

  it('compacts an oversized room shard while keeping other rooms intact', () => {
    const store = makeStorage(Infinity, 30_000)
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    state.rooms[0] = room('room-a', [
      ...Array.from({ length: 240 }, (_, i) => post(`a${i}`, 'x'.repeat(200))),
      post('giant', '海\n'.repeat(25_000))
    ])
    persistence.storage.setItem(KEY, { state, version: 0 })

    const restored = readState(persistence)!.state.rooms
    expect(restored.find((r) => r.id === 'room/"b"')?.messages).toHaveLength(1)
    const compacted = restored.find((r) => r.id === 'room-a')!.messages
    expect(compacted.length).toBeLessThanOrEqual(200)
    expect(compacted.at(-1)?.text).toMatch(/^\[Message body omitted/)
  })

  it('compacts message references so large attachments cannot wipe the whole transcript', () => {
    const store = makeStorage(Infinity, 30_000)
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const state = makeState()
    const bigRef = { label: 'big.txt', text: 'r'.repeat(100_000) }
    state.rooms[0] = room('room-a', [
      post('b1', 'brief one', { references: Array.from({ length: 12 }, () => ({ ...bigRef })) }),
      post('b2', 'brief two', { references: Array.from({ length: 12 }, () => ({ ...bigRef })) })
    ])
    persistence.storage.setItem(KEY, { state, version: 0 })

    const restored = readState(persistence)!.state.rooms
    const compacted = restored.find((r) => r.id === 'room-a')!.messages
    // Before references were compacted, 2 x 12 x 100K refs exceeded every
    // tier's byte budget and the shard fell through to the count: 0 tier.
    expect(compacted).toHaveLength(2)
    for (const message of compacted) {
      for (const ref of message.references ?? []) {
        expect(ref.text).toMatch(/^\[Message body omitted/)
        expect(ref.text.length).toBeLessThan(100_000)
      }
    }
  })

  it('rebases member.cursor and memory.coveredCount when shard compaction front-trims messages', () => {
    const store = makeStorage(Infinity, 90_000)
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const messages = Array.from({ length: 260 }, (_, i) => post(`m_${i}`, `Turn ${i} ${'x'.repeat(300)}`))
    const target = room('room-trim', messages, {
      members: [
        { botId: 'bot-behind', accountId: 'a1', platform: 'hermes', name: 'Behind', sessionId: 's1', cursor: 250 },
        { botId: 'bot-unseen', accountId: 'a2', platform: 'hermes', name: 'Unseen', sessionId: 's2', cursor: 230 },
        { botId: 'bot-new', accountId: 'a3', platform: 'hermes', name: 'New', cursor: 0 }
      ],
      memory: { version: 1, coveredCount: 260, foldedCount: 260, digest: [], decisions: [], artifacts: [], updatedAt: 1 }
    })
    persistence.storage.setItem(KEY, { state: { rooms: [target] }, version: 0 })

    const restored = readState(persistence)!.state.rooms[0]!
    expect(restored.messages.length).toBe(200)
    expect(restored.messages[0]?.id).toBe('m_60')
    const [behind, unseen, fresh] = restored.members
    expect(behind?.cursor).toBe(190)
    expect(unseen?.cursor).toBe(170)
    expect(fresh?.cursor).toBe(0)
    expect(restored.memory?.coveredCount).toBe(200)
  })

  it('repairs un-rebased cursors and coveredCount when hydrating legacy already-trimmed shards', () => {
    const store = makeStorage()
    const shard = Array.from({ length: 20 }, (_, i) => post(`tail_${i}`, `Retained ${i}`))
    store.setItem(roomShardKey(KEY, 'legacy-trimmed'), JSON.stringify(shard))
    store.setItem(KEY, JSON.stringify({
      state: {
        rooms: [{
          ...room('legacy-trimmed', []),
          members: [
            { botId: 'b-over', accountId: 'a1', platform: 'hermes', name: 'Over', sessionId: 's1', cursor: 45 },
            { botId: 'b-mid', accountId: 'a2', platform: 'hermes', name: 'Mid', sessionId: 's2', cursor: 32 }
          ],
          memory: { version: 1, coveredCount: 45, foldedCount: 45, digest: [], decisions: [], artifacts: [], updatedAt: 1 }
        }]
      },
      roomShards: { 'legacy-trimmed': 20 },
      version: 0
    }))
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0 })
    const restored = readState(persistence)!.state.rooms[0]!
    expect(restored.members[0]?.cursor).toBe(20)
    expect(restored.members[1]?.cursor).toBe(7)
    expect(restored.memory?.coveredCount).toBe(20)
  })

  it('compacts across all room shards under origin-wide quota pressure and reports errors only if nothing fits', () => {
    const rooms = Array.from({ length: 8 }, (_, r) =>
      room(`room-${r}`, Array.from({ length: 40 }, (_, m) => post(`m${r}_${m}`, 'y'.repeat(3_000))))
    )
    const store = makeStorage(60_000)
    const onError = vi.fn()
    const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 0, onError })
    persistence.storage.setItem(KEY, { state: { rooms }, version: 0 })
    expect(onError).not.toHaveBeenCalled()
    const restored = readState(persistence)!.state.rooms
    expect(restored.map((r) => r.id)).toEqual(rooms.map((r) => r.id))
    const total = restored.reduce((n, r) => n + r.messages.length, 0)
    expect(total).toBeGreaterThan(0)
    expect(total).toBeLessThan(320)

    const tiny = makeStorage(10)
    const onTinyError = vi.fn()
    const tinyPersistence = createShardedRoomStorage({ name: KEY, backing: () => tiny, debounceMs: 0, onError: onTinyError })
    expect(() => tinyPersistence.storage.setItem(KEY, { state: { rooms }, version: 0 })).not.toThrow()
    expect(onTinyError).toHaveBeenCalledOnce()
  })

  it('debounces writes until flush, retries after errors, and honors custom room toJSON inline', () => {
    vi.useFakeTimers()
    try {
      const store = makeStorage()
      const onError = vi.fn()
      const persistence = createShardedRoomStorage({ name: KEY, backing: () => store, debounceMs: 350, onError })
      const state = makeState()
      persistence.storage.setItem(KEY, { state, version: 0 })
      expect(store.map.size).toBe(0)

      const fail = vi.spyOn(store, 'setItem').mockImplementationOnce(() => { throw new Error('disk error') })
      persistence.flush()
      expect(onError).toHaveBeenCalledOnce()
      fail.mockRestore()

      persistence.storage.setItem(KEY, { state, version: 0 })
      vi.advanceTimersByTime(350)
      expect(store.map.size).toBe(3)
      expect(readState(persistence)!.state).toEqual(state)

      const toJSON = vi.fn(function (this: { id: string; brief?: string }) { return { id: this.id, brief: this.brief } })
      const custom = { id: 'custom', title: 'Custom', brief: 'Custom brief', toJSON } as unknown as CollabRoom
      persistence.storage.setItem(KEY, { state: { rooms: [custom] }, version: 0 })
      persistence.flush()
      expect(toJSON).toHaveBeenCalledTimes(1)
      expect(store.map.has(roomShardKey(KEY, 'custom'))).toBe(false)
      expect(JSON.parse(store.getItem(KEY)!).state.rooms).toEqual([{ id: 'custom', brief: 'Custom brief' }])
    } finally {
      vi.useRealTimers()
    }
  })
})
