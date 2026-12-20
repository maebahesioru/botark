import { describe, expect, it } from 'vitest'
import type { MobileSyncedRoom, MobileWorkspaceSnapshot } from '@shared/mobileSync'
import { MobileSnapshotJsonEncoder } from './snapshotJson'

function makeSnapshot(overrides: Partial<MobileWorkspaceSnapshot> = {}): MobileWorkspaceSnapshot {
  return {
    version: 1,
    updatedAtMs: 1_760_000_000_000,
    hostName: 'Timo’s "Mac" \\ \n',
    selectedBotId: 'bot_"1"',
    groups: [{ id: 'g1', name: '个人智能体 🤖', collapsed: false }],
    bots: [
      {
        id: 'bot_"1"',
        platformId: 'meta-muse',
        name: 'Muse\nBot',
        groupId: 'g1',
        activeAccountId: 'acc_1',
        lastActivityAt: 123
      }
    ],
    accounts: {
      acc_1: { id: 'acc_1', platformId: 'meta-muse', displayName: 'Muse', handle: '@muse', status: 'busy' }
    },
    messages: {
      '10': [{ id: 'int_key', botId: '10', accountId: 'acc_1', role: 'bot', text: 'numeric key', createdAt: 1 }],
      '2': [{ id: 'int_key_2', botId: '2', accountId: 'acc_1', role: 'bot', text: 'second numeric key', createdAt: 2 }],
      'bot_"1"': [
        {
          id: 'm1',
          botId: 'bot_"1"',
          accountId: 'acc_1',
          role: 'bot',
          text: 'Quote " slash \\ tab \t unicode 中文 🚀',
          createdAt: 3,
          media: [{ kind: 'image', path: 'data:image/png;base64,iVBORw0KGgo=', name: 'dot.png', mimeType: 'image/png' }]
        }
      ]
    },
    approvals: {},
    rooms: [
      {
        id: 'room_1',
        title: '协作 "发布"',
        mode: 'auto',
        goal: '@Muse 审阅',
        isFinal: false,
        running: true,
        speaker: 'Muse',
        turnLimit: 8,
        taskCounts: { open: 1, working: 1, done: 0, failed: 0, total: 1 },
        members: [],
        tasks: [],
        messages: [],
        liveReply: { id: 'live', author: 'Muse', text: 'line1\nline2' },
        updatedAtMs: 10
      }
    ],
    ...overrides
  }
}

describe('MobileSnapshotJsonEncoder', () => {
  it('matches JSON.stringify byte-for-byte across canonical, legacy, and revisioned envelopes', () => {
    const encoder = new MobileSnapshotJsonEncoder()
    const withRooms = makeSnapshot()
    expect(encoder.encodeSnapshotEvent(withRooms)).toBe(JSON.stringify({ type: 'snapshot', snapshot: withRooms }))
    expect(encoder.encodeSnapshotEvent(withRooms, 42)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: withRooms, snapshotRevision: 42 })
    )

    const legacy = makeSnapshot({ rooms: undefined, selectedBotId: null, messages: {}, approvals: { acc_1: [] } })
    expect(encoder.encodeSnapshotEvent(legacy)).toBe(JSON.stringify({ type: 'snapshot', snapshot: legacy }))

    const emptyRooms = makeSnapshot({ rooms: [] })
    expect(encoder.encodeSnapshotEvent(emptyRooms)).toBe(JSON.stringify({ type: 'snapshot', snapshot: emptyRooms }))

    const capabilities = ['room-create-v1']
    expect(encoder.encodeSnapshotEvent(withRooms, 42, capabilities)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: withRooms, snapshotRevision: 42, capabilities })
    )
    expect(encoder.encodeSnapshotEvent(legacy, undefined, capabilities)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: legacy, capabilities })
    )
    expect(encoder.encodeSnapshotEvent(withRooms, undefined, [])).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: withRooms })
    )
  })

  it('reuses cached fragments for structurally shared sections without serving stale data on replacement', () => {
    const encoder = new MobileSnapshotJsonEncoder()
    const first = makeSnapshot()
    expect(encoder.encodeSnapshotEvent(first)).toBe(JSON.stringify({ type: 'snapshot', snapshot: first }))

    const sharedTail = first.messages['bot_"1"']!
    const second: MobileWorkspaceSnapshot = {
      ...first,
      updatedAtMs: first.updatedAtMs + 1000,
      messages: {
        ...first.messages,
        '2': [{ id: 'replaced', botId: '2', accountId: 'acc_1', role: 'bot', text: 'updated', createdAt: 99 }]
      }
    }
    expect(second.messages['bot_"1"']).toBe(sharedTail)
    expect(encoder.encodeSnapshotEvent(second)).toBe(JSON.stringify({ type: 'snapshot', snapshot: second }))

    const third: MobileWorkspaceSnapshot = {
      ...second,
      updatedAtMs: second.updatedAtMs + 1000,
      messages: {
        ...second.messages,
        'bot_"1"': [{ id: 'm2', botId: 'bot_"1"', accountId: 'acc_1', role: 'bot', text: 'new tail', createdAt: 100 }]
      },
      rooms: [{ ...first.rooms![0]!, title: 'Renamed room' }]
    }
    expect(encoder.encodeSnapshotEvent(third)).toBe(JSON.stringify({ type: 'snapshot', snapshot: third }))
  })

  it('encodes decisions-v1 snapshots byte-identically and caches decisions fragments across updates', () => {
    const encoder = new MobileSnapshotJsonEncoder()
    const decisions = [
      {
        id: 'hermes:acc_1:req_1',
        source: 'hermes' as const,
        accountId: 'acc_1',
        platformId: 'hermes' as const,
        approvalId: 'req_1',
        title: 'Allow "npm test"?',
        createdAt: 10,
        status: 'pending' as const,
        options: [{ id: 'allow_once', label: 'Allow once', style: 'primary' as const }]
      }
    ]
    const withDecisions = makeSnapshot({ decisions })
    expect(encoder.encodeSnapshotEvent(withDecisions, 3, ['room-create-v1', 'decisions-v1'])).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: withDecisions, snapshotRevision: 3, capabilities: ['room-create-v1', 'decisions-v1'] })
    )

    const noRooms = makeSnapshot({ rooms: undefined, decisions })
    expect(encoder.encodeSnapshotEvent(noRooms)).toBe(JSON.stringify({ type: 'snapshot', snapshot: noRooms }))

    const next = { ...withDecisions, updatedAtMs: withDecisions.updatedAtMs + 500 }
    expect(next.decisions).toBe(decisions)
    expect(encoder.encodeSnapshotEvent(next)).toBe(JSON.stringify({ type: 'snapshot', snapshot: next }))
  })

  it('falls back to JSON.stringify when property order or shape is non-canonical', () => {
    const encoder = new MobileSnapshotJsonEncoder()
    const canonical = makeSnapshot()
    const shuffled = {
      hostName: canonical.hostName,
      version: canonical.version,
      messages: canonical.messages,
      updatedAtMs: canonical.updatedAtMs,
      selectedBotId: canonical.selectedBotId,
      groups: canonical.groups,
      bots: canonical.bots,
      accounts: canonical.accounts,
      approvals: canonical.approvals
    } as MobileWorkspaceSnapshot
    expect(encoder.encodeSnapshotEvent(shuffled)).toBe(JSON.stringify({ type: 'snapshot', snapshot: shuffled }))
    expect(encoder.encodeSnapshotEvent(shuffled, 7, ['room-create-v1'])).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: shuffled, snapshotRevision: 7, capabilities: ['room-create-v1'] })
    )
  })

  it('reuses room sub-fragments and whole sections byte-identically across streaming room and bot updates', () => {
    const encoder = new MobileSnapshotJsonEncoder()
    const base = makeSnapshot({
      rooms: [
        {
          id: 'room_full',
          title: 'Room "Full"',
          pinned: true,
          mode: 'auto',
          coordinatorId: 'bot_"1"',
          goal: 'Ship release',
          isFinal: false,
          running: true,
          speaker: 'Muse',
          turn: 2,
          turnLimit: 8,
          error: 'transient',
          taskCounts: { open: 1, working: 1, done: 0, failed: 0, total: 2 },
          members: [{ botId: 'bot_"1"', name: 'Muse', platformId: 'meta-muse', role: 'coordinator', state: 'working' }],
          tasks: [{ id: 't1', assigneeBotId: 'bot_"1"', assigneeName: 'Muse', prompt: 'Review', assignedBy: 'User', state: 'working' }],
          messages: [{ id: 'rm1', author: 'Muse', text: 'Checking "quotes" & 中文', createdAt: 5 }],
          liveReply: { id: 'live_1', author: 'Muse', text: 'Draft 1' },
          updatedAtMs: 10
        },
        {
          id: 'room_optional_undefined',
          title: 'Minimal',
          pinned: undefined,
          mode: 'manual',
          goal: 'Goal',
          isFinal: true,
          running: false,
          turnLimit: 4,
          taskCounts: { open: 0, working: 0, done: 0, failed: 0, total: 0 },
          members: [],
          tasks: [],
          messages: [],
          liveReply: undefined,
          updatedAtMs: 20
        }
      ]
    })
    expect(encoder.encodeSnapshotEvent(base, 1)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: base, snapshotRevision: 1 })
    )

    // Room-only streaming update: fresh room object sharing messages/members/tasks/taskCounts, same messages map ref.
    const roomStream: MobileWorkspaceSnapshot = {
      ...base,
      updatedAtMs: base.updatedAtMs + 1,
      rooms: [
        { ...base.rooms![0]!, turn: 3, liveReply: { id: 'live_1', author: 'Muse', text: 'Draft 2\nline two' } },
        base.rooms![1]!
      ]
    }
    expect(encoder.encodeSnapshotEvent(roomStream, 2)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: roomStream, snapshotRevision: 2 })
    )

    // Bot-only update: same rooms array ref, new message tail.
    const botStream: MobileWorkspaceSnapshot = {
      ...roomStream,
      updatedAtMs: roomStream.updatedAtMs + 1,
      messages: {
        ...roomStream.messages,
        'bot_"1"': [{ id: 'm2', botId: 'bot_"1"', accountId: 'acc_1', role: 'bot', text: 'New reply', createdAt: 6 }]
      }
    }
    expect(encoder.encodeSnapshotEvent(botStream, 3)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: botStream, snapshotRevision: 3 })
    )

    // Non-canonical room variants (pinned: false, shuffled keys, non-finite numbers, null entries).
    const shuffledRoom = {
      updatedAtMs: 30,
      messages: [],
      tasks: [],
      members: [],
      taskCounts: { open: 0, working: 0, done: 0, failed: 0, total: 0 },
      turnLimit: Number.NaN,
      running: false,
      isFinal: false,
      goal: 'Shuffled',
      mode: 'auto',
      pinned: false,
      title: 'Odd',
      id: 'room_odd'
    } as unknown as MobileSyncedRoom
    const odd = makeSnapshot({ rooms: [shuffledRoom, null as unknown as MobileSyncedRoom] })
    expect(encoder.encodeSnapshotEvent(odd, 4)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: odd, snapshotRevision: 4 })
    )

    const valid = base.rooms![0]!
    const undef = undefined as unknown as MobileSyncedRoom
    const withUndefined = makeSnapshot({ rooms: [undef] })
    expect(encoder.encodeSnapshotEvent(withUndefined, 5)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: withUndefined, snapshotRevision: 5 })
    )
    const interleaved = makeSnapshot({ rooms: [valid, undef, valid] })
    expect(encoder.encodeSnapshotEvent(interleaved, 6)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: interleaved, snapshotRevision: 6 })
    )
    const sparseRooms = new Array<MobileSyncedRoom>(3)
    sparseRooms[0] = valid
    sparseRooms[2] = valid
    const sparse = makeSnapshot({ rooms: sparseRooms })
    expect(encoder.encodeSnapshotEvent(sparse, 7)).toBe(
      JSON.stringify({ type: 'snapshot', snapshot: sparse, snapshotRevision: 7 })
    )
  })
})
