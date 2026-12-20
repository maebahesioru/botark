import type {
  MobileSyncedMessage,
  MobileSyncedRoom,
  MobileSyncedRoomMember,
  MobileSyncedRoomMessage,
  MobileSyncedRoomTask,
  MobileSyncedRoomTaskCounts,
  MobileWorkspaceSnapshot
} from '@shared/mobileSync'

const SNAPSHOT_KEYS_BASE = [
  'version',
  'updatedAtMs',
  'hostName',
  'selectedBotId',
  'groups',
  'bots',
  'accounts',
  'messages',
  'approvals'
] as const
const SNAPSHOT_KEYS_ROOMS = [...SNAPSHOT_KEYS_BASE, 'rooms'] as const
const SNAPSHOT_KEYS_DECISIONS = [...SNAPSHOT_KEYS_BASE, 'decisions'] as const
const SNAPSHOT_KEYS_ROOMS_DECISIONS = [...SNAPSHOT_KEYS_BASE, 'rooms', 'decisions'] as const

const CANONICAL_ROOM_KEYS = [
  'id',
  'title',
  'pinned',
  'mode',
  'coordinatorId',
  'goal',
  'isFinal',
  'running',
  'speaker',
  'turn',
  'turnLimit',
  'error',
  'taskCounts',
  'members',
  'tasks',
  'messages',
  'liveReply',
  'updatedAtMs'
] as const
const OPTIONAL_ROOM_KEYS = new Set<string>(['pinned', 'coordinatorId', 'speaker', 'turn', 'error', 'liveReply'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function matchesKeys(keys: string[], expected: readonly string[]): boolean {
  if (keys.length !== expected.length) return false
  for (let i = 0; i < expected.length; i++) {
    if (keys[i] !== expected[i]) return false
  }
  return true
}

function hasCanonicalRoomKeys(keys: string[]): boolean {
  let cursor = 0
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    while (cursor < CANONICAL_ROOM_KEYS.length && CANONICAL_ROOM_KEYS[cursor] !== key) {
      if (!OPTIONAL_ROOM_KEYS.has(CANONICAL_ROOM_KEYS[cursor]!)) return false
      cursor++
    }
    if (cursor >= CANONICAL_ROOM_KEYS.length) return false
    cursor++
  }
  while (cursor < CANONICAL_ROOM_KEYS.length) {
    if (!OPTIONAL_ROOM_KEYS.has(CANONICAL_ROOM_KEYS[cursor]!)) return false
    cursor++
  }
  return true
}

function canFastPathRoom(room: MobileSyncedRoom): boolean {
  if (
    !isPlainRecord(room) ||
    typeof room.id !== 'string' ||
    typeof room.title !== 'string' ||
    typeof room.mode !== 'string' ||
    typeof room.goal !== 'string' ||
    typeof room.isFinal !== 'boolean' ||
    typeof room.running !== 'boolean' ||
    typeof room.turnLimit !== 'number' ||
    !Number.isFinite(room.turnLimit) ||
    !isPlainRecord(room.taskCounts) ||
    !Array.isArray(room.members) ||
    !Array.isArray(room.tasks) ||
    !Array.isArray(room.messages) ||
    typeof room.updatedAtMs !== 'number' ||
    !Number.isFinite(room.updatedAtMs)
  ) {
    return false
  }
  return hasCanonicalRoomKeys(Object.keys(room))
}

/**
 * Serializes `{ type: 'snapshot', snapshot }` byte-for-byte identically to
 * `JSON.stringify`, reusing cached JSON fragments for structurally shared
 * sections (per-bot message tails and per-room objects/sub-sections) across broadcasts.
 */
export class MobileSnapshotJsonEncoder {
  private hostNameRef: string | undefined
  private hostNameJson = '""'
  private selectedBotIdRef: string | null | undefined
  private selectedBotIdJson = 'null'
  private groupsRef: unknown
  private groupsJson = '[]'
  private botsRef: unknown
  private botsJson = '[]'
  private accountsRef: unknown
  private accountsJson = '{}'
  private messagesRef: unknown
  private messagesJson = '{}'
  private approvalsRef: unknown
  private approvalsJson = '{}'
  private roomsRef: unknown
  private roomsJson = '[]'
  private decisionsRef: unknown
  private decisionsJson = '[]'
  private readonly messageListJson = new WeakMap<MobileSyncedMessage[], string>()
  private readonly roomJson = new WeakMap<MobileSyncedRoom, string>()
  private readonly roomTaskCountsJson = new WeakMap<MobileSyncedRoomTaskCounts, string>()
  private readonly roomMembersJson = new WeakMap<MobileSyncedRoomMember[], string>()
  private readonly roomTasksJson = new WeakMap<MobileSyncedRoomTask[], string>()
  private readonly roomMessagesJson = new WeakMap<MobileSyncedRoomMessage[], string>()
  private readonly roomLiveReplyJson = new WeakMap<MobileSyncedRoomMessage, string>()

  private canFastPath(snapshot: MobileWorkspaceSnapshot): boolean {
    if (
      snapshot.version !== 1 ||
      typeof snapshot.updatedAtMs !== 'number' ||
      !Number.isFinite(snapshot.updatedAtMs) ||
      typeof snapshot.hostName !== 'string' ||
      (snapshot.selectedBotId !== null && typeof snapshot.selectedBotId !== 'string') ||
      !Array.isArray(snapshot.groups) ||
      !Array.isArray(snapshot.bots) ||
      !isPlainRecord(snapshot.accounts) ||
      !isPlainRecord(snapshot.messages) ||
      !isPlainRecord(snapshot.approvals) ||
      (snapshot.rooms !== undefined && !Array.isArray(snapshot.rooms)) ||
      (snapshot.decisions !== undefined && !Array.isArray(snapshot.decisions))
    ) {
      return false
    }
    const hasRooms = snapshot.rooms !== undefined
    const hasDecisions = snapshot.decisions !== undefined
    const expectedKeys = hasRooms
      ? hasDecisions ? SNAPSHOT_KEYS_ROOMS_DECISIONS : SNAPSHOT_KEYS_ROOMS
      : hasDecisions ? SNAPSHOT_KEYS_DECISIONS : SNAPSHOT_KEYS_BASE
    if (!matchesKeys(Object.keys(snapshot), expectedKeys)) return false
    for (const list of Object.values(snapshot.messages)) {
      if (!Array.isArray(list)) return false
    }
    return true
  }

  private encodeWeak<T extends object>(cache: WeakMap<T, string>, value: T): string {
    let encoded = cache.get(value)
    if (encoded === undefined) {
      encoded = JSON.stringify(value)
      cache.set(value, encoded)
    }
    return encoded
  }

  private encodeRoom(room: MobileSyncedRoom): string {
    if (!isPlainRecord(room)) return JSON.stringify(room) ?? 'null'
    const cached = this.roomJson.get(room)
    if (cached !== undefined) return cached
    if (!canFastPathRoom(room)) {
      const fallback = JSON.stringify(room)
      this.roomJson.set(room, fallback)
      return fallback
    }
    const json =
      `{"id":${JSON.stringify(room.id)},"title":${JSON.stringify(room.title)},` +
      (room.pinned !== undefined ? `"pinned":${JSON.stringify(room.pinned)},` : '') +
      `"mode":${JSON.stringify(room.mode)},` +
      (room.coordinatorId !== undefined ? `"coordinatorId":${JSON.stringify(room.coordinatorId)},` : '') +
      `"goal":${JSON.stringify(room.goal)},"isFinal":${room.isFinal},"running":${room.running},` +
      (room.speaker !== undefined ? `"speaker":${JSON.stringify(room.speaker)},` : '') +
      (room.turn !== undefined ? `"turn":${JSON.stringify(room.turn)},` : '') +
      `"turnLimit":${room.turnLimit},` +
      (room.error !== undefined ? `"error":${JSON.stringify(room.error)},` : '') +
      `"taskCounts":${this.encodeWeak(this.roomTaskCountsJson, room.taskCounts)},` +
      `"members":${this.encodeWeak(this.roomMembersJson, room.members)},` +
      `"tasks":${this.encodeWeak(this.roomTasksJson, room.tasks)},` +
      `"messages":${this.encodeWeak(this.roomMessagesJson, room.messages)}` +
      (room.liveReply !== undefined
        ? `,"liveReply":${isPlainRecord(room.liveReply) ? this.encodeWeak(this.roomLiveReplyJson, room.liveReply) : JSON.stringify(room.liveReply)}`
        : '') +
      `,"updatedAtMs":${room.updatedAtMs}}`
    this.roomJson.set(room, json)
    return json
  }

  encodeSnapshotEvent(
    snapshot: MobileWorkspaceSnapshot,
    snapshotRevision?: number,
    capabilities?: readonly string[]
  ): string {
    const capabilitySuffix =
      capabilities && capabilities.length > 0 ? `,"capabilities":${JSON.stringify(capabilities)}` : ''
    if (!this.canFastPath(snapshot)) {
      return JSON.stringify({
        type: 'snapshot',
        snapshot,
        ...(snapshotRevision !== undefined ? { snapshotRevision } : {}),
        ...(capabilities && capabilities.length > 0 ? { capabilities } : {})
      })
    }

    if (this.hostNameRef !== snapshot.hostName) {
      this.hostNameRef = snapshot.hostName
      this.hostNameJson = JSON.stringify(snapshot.hostName)
    }
    if (this.selectedBotIdRef !== snapshot.selectedBotId) {
      this.selectedBotIdRef = snapshot.selectedBotId
      this.selectedBotIdJson = JSON.stringify(snapshot.selectedBotId)
    }
    if (this.groupsRef !== snapshot.groups) {
      this.groupsRef = snapshot.groups
      this.groupsJson = JSON.stringify(snapshot.groups)
    }
    if (this.botsRef !== snapshot.bots) {
      this.botsRef = snapshot.bots
      this.botsJson = JSON.stringify(snapshot.bots)
    }
    if (this.accountsRef !== snapshot.accounts) {
      this.accountsRef = snapshot.accounts
      this.accountsJson = JSON.stringify(snapshot.accounts)
    }
    if (this.messagesRef !== snapshot.messages) {
      const messageParts: string[] = []
      for (const [botId, list] of Object.entries(snapshot.messages)) {
        messageParts.push(`${JSON.stringify(botId)}:${this.encodeWeak(this.messageListJson, list)}`)
      }
      this.messagesRef = snapshot.messages
      this.messagesJson = `{${messageParts.join(',')}}`
    }
    if (this.approvalsRef !== snapshot.approvals) {
      this.approvalsRef = snapshot.approvals
      this.approvalsJson = JSON.stringify(snapshot.approvals)
    }

    let roomsPart = ''
    if (snapshot.rooms !== undefined) {
      if (this.roomsRef !== snapshot.rooms) {
        const roomParts: string[] = []
        for (const room of snapshot.rooms) {
          roomParts.push(this.encodeRoom(room))
        }
        this.roomsRef = snapshot.rooms
        this.roomsJson = `[${roomParts.join(',')}]`
      }
      roomsPart = `,"rooms":${this.roomsJson}`
    }

    let decisionsPart = ''
    if (snapshot.decisions !== undefined) {
      if (this.decisionsRef !== snapshot.decisions) {
        this.decisionsRef = snapshot.decisions
        this.decisionsJson = JSON.stringify(snapshot.decisions)
      }
      decisionsPart = `,"decisions":${this.decisionsJson}`
    }

    const revisionPart = snapshotRevision !== undefined ? `,"snapshotRevision":${snapshotRevision}` : ''
    return (
      `{"type":"snapshot","snapshot":{"version":1,"updatedAtMs":${snapshot.updatedAtMs},` +
      `"hostName":${this.hostNameJson},"selectedBotId":${this.selectedBotIdJson},` +
      `"groups":${this.groupsJson},"bots":${this.botsJson},"accounts":${this.accountsJson},` +
      `"messages":${this.messagesJson},"approvals":${this.approvalsJson}${roomsPart}${decisionsPart}}${revisionPart}${capabilitySuffix}}`
    )
  }
}
