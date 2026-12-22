import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { adapterRegistry } from '@adapters/registry'
import { AdapterError, type ConnectionStatus, type IncomingMessage, type SendReceipt } from '@adapters/types'
import { createId } from '@shared/id'
import { getBridge } from '@/lib/bridge'
import { cancelPlatformTurn, useBotStore } from '@/store/botStore'
import { isSupersededTurnError, SEND_HARD_TIMEOUT_MS, SEND_TIMEOUT_TEXT, SendTimeoutError, withTimeout } from '@/store/delivery'
import type { Bot } from '@/types'
import {
  classifyRoomReply,
  cleanRoomReplyText,
  freshRoomSession,
  isFinal,
  isHumanRoomMessage,
  mentions,
  normalizeMentionName,
  refusesRoomFrame,
  roomBriefKey,
  roomFailureNotice,
  roomNoticeMember,
  roomRecipient,
  stripFinalPrefix,
  supportsCollabRooms,
  turnPrompt,
  type CollabRoom,
  type RoomMember,
  type RoomMessage,
  type RoomReference
} from './model'
import {
  advanceRoomMemory,
  normalizeRoomMemory,
  rebuildRoomMemory,
  setRoomMemoryNotes
} from './roomMemory'
import { createShardedRoomStorage } from './roomStorage'
import { COORDINATOR_ROOM_SUFFIX } from './roomTitle'
import { requestedTool } from './toolRequests'

export interface RoomTurnProgress {
  turn: number
  limit: number
}

interface SlackDestination {
  channel: string
  thread?: string
  bindingGeneration?: number
}

interface RoomState {
  externalAudiences: Record<string, string | undefined>
  slackDestinations: Record<string, SlackDestination | undefined>
  rooms: CollabRoom[]
  speakers: Record<string, string | undefined>
  liveReplies: Record<string, RoomMessage | undefined>
  turnProgress: Record<string, RoomTurnProgress | undefined>
  errors: Record<string, string | undefined>
}

function roomStorageBacking(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

const ROOMS_STORAGE_KEY = 'botark-collaboration-rooms'
let warnedRoomStorage = false
const roomPersistence = createShardedRoomStorage({
  name: ROOMS_STORAGE_KEY,
  backing: roomStorageBacking,
  onError: (error) => {
    if (warnedRoomStorage) return
    warnedRoomStorage = true
    console.warn('[rooms] could not save collaboration rooms:', error instanceof Error ? error.name : 'error')
  },
  debounceMs: 350
})

export const flushRoomPersistence = roomPersistence.flush

export function clearRoomPersistence(): void {
  roomPersistence.storage.removeItem(ROOMS_STORAGE_KEY)
}

if (typeof window !== 'undefined') {
  window.addEventListener?.('pagehide', flushRoomPersistence)
}

export const useRooms = create<RoomState>()(
  persist(
    (): RoomState => ({
      rooms: [],
      speakers: {},
      liveReplies: {},
      turnProgress: {},
      errors: {},
      slackDestinations: {},
      externalAudiences: {}
    }),
    {
      name: ROOMS_STORAGE_KEY,
      storage: roomPersistence.storage,
      partialize: (s) => ({ rooms: s.rooms }),
      onRehydrateStorage: () => (state) => {
        if (state) roomPersistence.rebindRestored(state.rooms)
      },
      merge: (persisted, current) => {
        const raw = persisted && typeof persisted === 'object' ? (persisted as { rooms?: unknown }) : {}
        const safeRooms = Array.isArray(raw.rooms)
          ? raw.rooms
              .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string'))
              .map((r) => ({
                id: String(r.id),
                title: typeof r.title === 'string' && r.title.trim() ? r.title : '协作讨论',
                pinned: typeof r.pinned === 'boolean' ? r.pinned : undefined,
                members: Array.isArray(r.members) ? (r.members as RoomMember[]).map((m) => ({
                  ...m,
                  cursor: typeof m.cursor === 'number' && Number.isFinite(m.cursor) ? Math.max(0, Math.floor(m.cursor)) : 0,
                  ...(typeof m.briefKey === 'string' ? { briefKey: m.briefKey } : {})
                })) : [],
                messages: Array.isArray(r.messages) ? (r.messages as RoomMessage[]).map((m) =>
                  r.finalId && m?.id === r.finalId ? { ...m, final: true } : m
                ) : [],
                mode: r.mode === 'manual' ? ('manual' as const) : ('auto' as const),
                limit: typeof r.limit === 'number' && r.limit > 0 ? r.limit : 6,
                brief: typeof r.brief === 'string' ? r.brief : '',
                coordinatorId: typeof r.coordinatorId === 'string' ? r.coordinatorId : undefined,
                slackParent: typeof r.slackParent === 'string' ? r.slackParent : undefined,
                slackChannel: typeof r.slackChannel === 'string' ? r.slackChannel : undefined,
                slackThread: typeof r.slackThread === 'string' ? r.slackThread : undefined,
                finalId: typeof r.finalId === 'string' ? r.finalId : undefined,
                createdAt: typeof r.createdAt === 'number' ? r.createdAt : undefined,
                ...(r.memory !== undefined && normalizeRoomMemory(r.memory) ? { memory: normalizeRoomMemory(r.memory) } : {})
              }))
          : []
        return { ...current, rooms: safeRooms }
      }
    }
  )
)

const isConnectedStatus = (status?: ConnectionStatus) =>
  status === 'online' || status === 'attention' || status === 'busy'

function turnLockKey(member: Pick<RoomMember, 'accountId' | 'agentId'>): string {
  return member.agentId ? `${member.accountId}::${member.agentId}` : member.accountId
}

function findBotForMember(member: RoomMember, bots: Bot[], occupiedIds: ReadonlySet<string>): Bot | undefined {
  return (
    bots.find((b) => b.id === member.botId) ??
    bots.find(
      (b) =>
        !occupiedIds.has(b.id) &&
        b.platformId === member.platform &&
        (b.activeAccountId === member.accountId || b.accountIds?.includes(member.accountId)) &&
        (!member.agentId || b.selectedAgentId === member.agentId)
    )
  )
}

function reconcileRoomMemberList(
  members: RoomMember[],
  bots: Bot[],
  accounts: Record<string, { handle?: string } | undefined>
): { members: RoomMember[]; changed: boolean } {
  let changed = false
  const usedNames = new Set<string>()
  const eligibleMembers = members.filter((member) => {
    if (supportsCollabRooms(member.platform)) return true
    changed = true
    return false
  })
  const occupiedIds = new Set(eligibleMembers.map((member) => member.botId))
  const next = eligibleMembers.map((member) => {
    const bot = findBotForMember(member, bots, occupiedIds)
    if (!bot) {
      usedNames.add(normalizeMentionName(member.name))
      return member
    }
    const nextBotId = bot.id || member.botId
    occupiedIds.add(nextBotId)
    const nextAccountId =
      bot.activeAccountId ||
      (bot.accountIds?.includes(member.accountId) ? member.accountId : bot.accountIds?.[0]) ||
      member.accountId
    const nextAgentId = bot.selectedAgentId
    const rawName = bot.name?.trim()
    let nextName = member.name
    if (rawName) {
      const handle = accounts[nextAccountId]?.handle?.trim()
      const escapedRaw = rawName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const matchesWithHandle =
        Boolean(handle) && member.name.toLowerCase() === `${rawName} · ${handle}`.toLowerCase()
      const matchesWithNum = new RegExp(`^${escapedRaw} \\(\\d+\\)$`, 'i').test(member.name)
      if (
        member.name.toLowerCase() === rawName.toLowerCase() ||
        matchesWithHandle ||
        matchesWithNum
      ) {
        nextName = member.name
      } else {
        nextName = rawName
      }
      if (usedNames.has(normalizeMentionName(nextName))) {
        if (handle && !usedNames.has(normalizeMentionName(`${rawName} · ${handle}`))) {
          nextName = `${rawName} · ${handle}`
        } else {
          let n = 2
          while (usedNames.has(normalizeMentionName(`${rawName} (${n})`))) n++
          nextName = `${rawName} (${n})`
        }
      }
    }
    usedNames.add(normalizeMentionName(nextName))
    const resetSession = nextAccountId !== member.accountId || nextAgentId !== member.agentId
    if (
      nextBotId !== member.botId ||
      nextAccountId !== member.accountId ||
      nextAgentId !== member.agentId ||
      nextName !== member.name
    ) {
      changed = true
      return {
        ...member,
        botId: nextBotId,
        accountId: nextAccountId,
        agentId: nextAgentId,
        name: nextName,
        ...(resetSession ? freshRoomSession(member.platform) : {})
      }
    }
    return member
  })
  return { members: changed ? next : members, changed }
}

function initialMember(bot: Bot): RoomMember {
  return {
    botId: bot.id, platform: bot.platformId, accountId: bot.activeAccountId,
    agentId: bot.selectedAgentId, name: bot.name.trim() || bot.id, ...freshRoomSession(bot.platformId)
  }
}

function revokeCoordination(room: CollabRoom): CollabRoom {
  stopRoom(room.id)
  return {
    ...room, coordinatorId: undefined, mode: 'manual',
    members: room.members.filter((m) => m.botId === room.coordinatorId)
  }
}

export function setRoomAdministrator(botId: string, enabled: boolean) {
  const existing = useRooms.getState().rooms.find((r) => r.coordinatorId === botId)
  if (existing) {
    if (!enabled) update(existing.id, revokeCoordination)
    return existing.id
  }
  const { bots, accounts } = useBotStore.getState()
  const owner = bots.find((b) => b.id === botId)
  if (!enabled || !owner || !supportsCollabRooms(owner.platformId)) return
  const members = [owner, ...bots.filter((b) => b !== owner && supportsCollabRooms(b.platformId))].map(initialMember)
  const room: CollabRoom = {
    id: createId('room'), title: owner.name + COORDINATOR_ROOM_SUFFIX, coordinatorId: owner.id,
    members: reconcileRoomMemberList(members, bots, accounts).members,
    messages: [], brief: '', mode: 'auto', limit: 8, createdAt: Date.now()
  }
  useRooms.setState((s) => ({ rooms: [...s.rooms, room] }))
  return room.id
}

function reconcileRooms(targetRoomId?: string) {
  const { bots, accounts } = useBotStore.getState()
  const { rooms } = useRooms.getState()
  let anyChanged = false
  const nextRooms = rooms.map((room) => {
    if (targetRoomId && room.id !== targetRoomId) return room
    let members = room.members
    if (room.coordinatorId) {
      const owner = bots.find((b) => b.id === room.coordinatorId)
      const original = members.find((m) => m.botId === room.coordinatorId)
      if (!owner || !supportsCollabRooms(owner.platformId) || owner.activeAccountId !== original?.accountId || owner.selectedAgentId !== original?.agentId) {
        anyChanged = true
        return revokeCoordination(room)
      }
      const roster = [owner, ...bots.filter((b) => b !== owner && supportsCollabRooms(b.platformId))].map((b) =>
        members.find((m) => m.botId === b.id) ?? initialMember(b)
      )
      if (roster.length !== members.length || roster.some((m, i) => m !== members[i])) {
        stopRoom(room.id)
        members = roster
      }
    }
    const res = reconcileRoomMemberList(members, bots, accounts)
    if (!res.changed && members === room.members) return room
    anyChanged = true
    if (res.members.some((m, i) => m.accountId !== members[i]!.accountId || m.agentId !== members[i]!.agentId)) {
      stopRoom(room.id)
    }
    return { ...room, members: res.members }
  })
  if (anyChanged) {
    useRooms.setState({ rooms: nextRooms })
  }
}

useBotStore.subscribe((state, prev) => {
  if (state.bots !== prev.bots) {
    reconcileRooms()
  }
})

const pendingTurns = new Map<string, Promise<unknown>>()
const runs = new Map<string, {
  controller: AbortController
  finished: Promise<void>
  finish: () => void
  slackDestination?: SlackDestination
}>()
const activeAccounts = new Set<string>()
const roomById = (id: string) => useRooms.getState().rooms.find((r) => r.id === id)

const forwardedSpontaneousRefs = new Set<string>()

/** Append a bot-initiated message (not a room turn reply) to every room the bot belongs to. */
export function appendSpontaneousBotMessage(botId: string, text: string, refId?: string): void {
  const body = text.trim()
  if (!body) return
  const state = useRooms.getState()
  for (const room of state.rooms) {
    const member = room.members.find((m) => m.botId === botId)
    if (!member) continue
    // Per-room dedupe on the source message id (re-delivered events must not double-post).
    if (refId) {
      const key = `${room.id}|${botId}|${refId}`
      if (forwardedSpontaneousRefs.has(key) ||
        room.messages.some((m) => m.authorBotId === botId && m.sourceMessageId === refId)) continue
      forwardedSpontaneousRefs.add(key)
      if (forwardedSpontaneousRefs.size > 4000) {
        forwardedSpontaneousRefs.delete(forwardedSpontaneousRefs.values().next().value!)
      }
    }
    // Append only — never submitBrief() (which would stop an active run and re-trigger room turns).
    const post: RoomMessage = {
      id: createId('post'), author: member.name, authorBotId: botId, text: body,
      ...(refId ? { sourceMessageId: refId } : {}), createdAt: Date.now()
    }
    update(room.id, (r) => advanceRoomMemory({ ...r, messages: [...r.messages, post] }))
  }
}

export const roomRunFinished = (id: string) => runs.get(id)?.finished

export function roomSlackDestination(room: CollabRoom): SlackDestination | undefined {
  if (room.coordinatorId) return
  const binding = useRooms.getState().slackDestinations[room.slackParent ?? room.id]
  const active = runs.get(room.id)
  if (active) return active.slackDestination
  if (binding && room.slackChannel) return { ...binding, channel: room.slackChannel, thread: room.slackThread }
  return binding
}

function update(id: string, fn: (room: CollabRoom) => CollabRoom) {
  useRooms.setState((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? fn(r) : r)) }))
}

function recordHandoff(roomId: string, post: RoomMessage, botId: string) {
  update(roomId, (room) => {
    const target = room.messages.find((message) => message.id === post.id)
    if (!target || target.handoffBotIds?.includes(botId)) return room
    const handoffBotIds = [...(target.handoffBotIds ?? []), botId]
    const messages = room.messages.map((message) =>
      message.id === post.id ? { ...message, handoffBotIds } : message
    )
    let memory = room.memory
    const digestIndex = memory?.digest.findIndex((item) => item.messageId === post.id) ?? -1
    if (memory && digestIndex >= 0 && !/→ \d+ handoff/.test(memory.digest[digestIndex]!.text)) {
      const item = memory.digest[digestIndex]!
      const suffix = ` → ${handoffBotIds.length} handoff${handoffBotIds.length > 1 ? 's' : ''}`
      const digest = [...memory.digest]
      digest[digestIndex] = { ...item, text: `${item.text.slice(0, Math.max(0, 150 - suffix.length))}${suffix}` }
      memory = { ...memory, digest }
    }
    return { ...room, messages, ...(memory !== room.memory ? { memory } : {}) }
  })
}

export function stopRoom(id: string) {
  const run = runs.get(id)
  runs.delete(id)
  run?.controller.abort()
  run?.finish()
  useRooms.setState((s) => ({
    speakers: { ...s.speakers, [id]: undefined },
    liveReplies: { ...s.liveReplies, [id]: undefined },
    turnProgress: { ...s.turnProgress, [id]: undefined }
  }))
}

function setError(id: string, error?: string) {
  useRooms.setState((s) => ({ errors: { ...s.errors, [id]: error } }))
}

function clearRoomSpeaker(state: RoomState, id: string, memberName: string) {
  return state.speakers[id] === memberName ? { ...state.speakers, [id]: undefined } : state.speakers
}

export function renameRoom(id: string, title: string) {
  const trimmed = title.trim()
  if (!trimmed) return
  update(id, (r) => ({ ...r, title: trimmed }))
}

export function togglePinRoom(id: string) {
  update(id, (room) => ({ ...room, pinned: !room.pinned }))
}

export function updateRoomConfig(
  id: string,
  patch: Partial<Pick<CollabRoom, 'mode' | 'limit'>>
) {
  update(id, (r) => ({
    ...r,
    ...(patch.mode && !r.coordinatorId ? { mode: patch.mode } : {}),
    ...(patch.limit !== undefined
      ? { limit: Math.max(1, Math.min(24, Math.round(patch.limit))) }
      : {})
  }))
}

export function clearRoomTranscript(id: string) {
  stopRoom(id)
  setError(id, undefined)
  update(id, (r) => ({
    ...r,
    messages: [],
    finalId: undefined,
    brief: '',
    memory: undefined,
    members: r.members.map((m) => ({ ...m, ...freshRoomSession(m.platform) }))
  }))
}

export function updateRoomMemoryNotes(id: string, notes: string) {
  update(id, (r) => {
    const base = r.memory ?? advanceRoomMemory(r).memory
    const memory = setRoomMemoryNotes(base, notes)
    return { ...r, memory }
  })
}

export function resetRoomMemory(id: string) {
  update(id, (r) => rebuildRoomMemory(r))
}

export function deleteRoom(id: string) {
  stopRoom(id)
  const toRemove = new Set(
    useRooms
      .getState()
      .rooms.filter((r) => r.id === id || r.slackParent === id)
      .map((r) => r.id)
  )
  for (const rid of toRemove) stopRoom(rid)
  useRooms.setState((s) => ({
    rooms: s.rooms.filter((r) => !toRemove.has(r.id))
  }))
  const workspace = getBridge()?.workspace
  if (workspace) {
    // The IPC handler disposes the workspace scope alongside the deleted room.
    const dispose = { op: 'dispose' } as { op: 'dispose' } & Parameters<typeof workspace.manage>[1]
    for (const rid of toRemove) {
      void workspace.manage(rid, dispose).catch((error) => console.error('[room] workspace cleanup failed', error))
    }
  }
  const botState = useBotStore.getState()
  if (botState.selectedBotId && toRemove.has(botState.selectedBotId)) {
    const remainingRoom = useRooms.getState().rooms[0]?.id
    const firstBot = botState.bots[0]?.id ?? null
    botState.selectBot(remainingRoom ?? firstBot)
  }
}

export function addRoom(title: string, ids: string[], mode: CollabRoom['mode'], limit: number) {
  const { bots, accounts } = useBotStore.getState()
  const usedNames = new Set<string>()
  const members: RoomMember[] = [...new Set(ids)].map((id) => {
    const bot = bots.find((b) => b.id === id)
    const storeStatus = bot ? accounts[bot.activeAccountId]?.status : undefined
    const adapterStatus = bot
      ? adapterRegistry.get(bot.platformId)?.getStatus(bot.activeAccountId)
      : undefined
    if (!bot || (!isConnectedStatus(storeStatus) && !isConnectedStatus(adapterStatus))) {
      throw new Error('请选择已连接的 Bot')
    }
    if (!supportsCollabRooms(bot.platformId)) {
      throw new Error('Orca Bot 暂不支持加入协作群聊（避免向其 Home 会话注入群聊指令）')
    }
    const rawBase = bot.name?.trim() || accounts[bot.activeAccountId]?.displayName?.trim() || id
    let candidate = rawBase
    if (usedNames.has(normalizeMentionName(candidate))) {
      const handle = accounts[bot.activeAccountId]?.handle?.trim()
      if (handle && !usedNames.has(normalizeMentionName(`${rawBase} · ${handle}`))) {
        candidate = `${rawBase} · ${handle}`
      } else {
        let n = 2
        while (usedNames.has(normalizeMentionName(`${rawBase} (${n})`))) n++
        candidate = `${rawBase} (${n})`
      }
    }
    usedNames.add(normalizeMentionName(candidate))
    return {
      botId: id,
      platform: bot.platformId,
      accountId: bot.activeAccountId,
      name: candidate,
      agentId: bot.selectedAgentId,
      ...freshRoomSession(bot.platformId)
    }
  })
  if (members.length < 2 || members.length > 6) throw new Error('请选择 2–6 位成员')
  if (!Number.isInteger(limit) || limit < 1 || limit > 24) throw new Error('轮数应为 1–24')
  const room: CollabRoom = {
    id: createId('room'),
    title: title.trim() || members.map((m) => m.name).join(' · '),
    members,
    messages: [],
    mode,
    limit,
    brief: '',
    createdAt: Date.now()
  }
  useRooms.setState((s) => ({ rooms: [...s.rooms, room] }))
  return room
}

export function removeMember(roomId: string, botId: string): { ok: boolean; error?: string } {
  const room = roomById(roomId)
  if (!room) return { ok: false, error: '未找到该群聊' }
  if (room.coordinatorId) return { ok: false, error: '管理员调度自动同步 Bot 列表' }
  if (!room.members.some((m) => m.botId === botId)) {
    return { ok: false, error: '该成员不在当前群聊中' }
  }
  if (room.members.length <= 1) {
    return { ok: false, error: '群聊至少需要保留一位成员' }
  }
  if (runs.has(roomId) || useRooms.getState().speakers[roomId]) {
    stopRoom(roomId)
  }
  useRooms.setState((s) => ({
    rooms: s.rooms.map((r) =>
      r.id === roomId ? { ...r, members: r.members.filter((m) => m.botId !== botId) } : r
    ),
    errors: { ...s.errors, [roomId]: undefined }
  }))
  return { ok: true }
}

/** Add a sidebar bot to an existing group chat (used by drag-and-drop). */
export function addMemberToRoom(roomId: string, botId: string): { ok: boolean; error?: string } {
  const room = roomById(roomId)
  if (!room) return { ok: false, error: '未找到该群聊' }
  if (room.coordinatorId) return { ok: false, error: '管理员调度自动同步 Bot 列表' }
  if (room.members.some((m) => m.botId === botId)) {
    return { ok: false, error: '该 Bot 已在群聊中' }
  }
  if (room.members.length >= 6) {
    return { ok: false, error: '群聊成员已达上限（6 位）' }
  }
  const { bots, accounts } = useBotStore.getState()
  const bot = bots.find((b) => b.id === botId)
  if (!bot) return { ok: false, error: '未找到该 Bot' }
  if (!supportsCollabRooms(bot.platformId)) {
    return { ok: false, error: 'Orca Bot 暂不支持加入协作群聊（避免向其 Home 会话注入群聊指令）' }
  }
  const storeStatus = accounts[bot.activeAccountId]?.status
  const adapterStatus = adapterRegistry.get(bot.platformId)?.getStatus(bot.activeAccountId)
  if (!isConnectedStatus(storeStatus) && !isConnectedStatus(adapterStatus)) {
    return { ok: false, error: '请先连接该 Bot 再加入群聊' }
  }

  const usedNames = new Set(room.members.map((m) => normalizeMentionName(m.name)))
  const rawBase = bot.name?.trim() || accounts[bot.activeAccountId]?.displayName?.trim() || botId
  let name = rawBase
  if (usedNames.has(normalizeMentionName(name))) {
    const handle = accounts[bot.activeAccountId]?.handle?.trim()
    if (handle && !usedNames.has(normalizeMentionName(`${rawBase} · ${handle}`))) {
      name = `${rawBase} · ${handle}`
    } else {
      let n = 2
      while (usedNames.has(normalizeMentionName(`${rawBase} (${n})`))) n++
      name = `${rawBase} (${n})`
    }
  }

  if (runs.has(roomId) || useRooms.getState().speakers[roomId]) {
    stopRoom(roomId)
  }
  const member: RoomMember = {
    botId,
    platform: bot.platformId,
    accountId: bot.activeAccountId,
    name,
    agentId: bot.selectedAgentId,
    ...freshRoomSession(bot.platformId)
  }
  useRooms.setState((s) => ({
    rooms: s.rooms.map((r) => (r.id === roomId ? { ...r, members: [...r.members, member] } : r)),
    errors: { ...s.errors, [roomId]: undefined }
  }))
  return { ok: true }
}

export function moveMemberToRoom(
  sourceRoomId: string,
  botId: string,
  targetRoomId: string
): { ok: boolean; error?: string } {
  if (sourceRoomId === targetRoomId) {
    return { ok: false, error: '目标群聊不能与当前群聊相同' }
  }
  const source = roomById(sourceRoomId)
  if (!source) return { ok: false, error: '未找到源群聊' }
  const target = roomById(targetRoomId)
  if (!target) return { ok: false, error: '未找到目标群聊' }
  if (source.coordinatorId || target.coordinatorId) return { ok: false, error: '管理员调度自动同步 Bot 列表' }
  const member = source.members.find((m) => m.botId === botId)
  if (!member) return { ok: false, error: '该成员不在当前群聊中' }
  if (!supportsCollabRooms(member.platform)) {
    return { ok: false, error: 'Orca Bot 暂不支持加入协作群聊（避免向其 Home 会话注入群聊指令）' }
  }
  if (source.members.length <= 1) {
    return { ok: false, error: '当前群聊至少需要保留一位成员' }
  }
  if (target.members.length >= 6) {
    return { ok: false, error: '目标群聊成员已达上限（6 位）' }
  }
  if (target.members.some((m) => m.botId === botId)) {
    return { ok: false, error: '目标群聊中已包含该 Bot' }
  }
  if (target.members.some((m) => normalizeMentionName(m.name) === normalizeMentionName(member.name))) {
    return { ok: false, error: `目标群聊中已存在同名成员「${member.name}」` }
  }

  if (runs.has(sourceRoomId) || useRooms.getState().speakers[sourceRoomId]) {
    stopRoom(sourceRoomId)
  }
  if (runs.has(targetRoomId) || useRooms.getState().speakers[targetRoomId]) {
    stopRoom(targetRoomId)
  }

  const movedMember: RoomMember = {
    ...member,
    ...freshRoomSession(member.platform)
  }

  useRooms.setState((s) => ({
    rooms: s.rooms.map((r) => {
      if (r.id === sourceRoomId) {
        return { ...r, members: r.members.filter((m) => m.botId !== botId) }
      }
      if (r.id === targetRoomId) {
        return { ...r, members: [...r.members, movedMember] }
      }
      return r
    }),
    errors: {
      ...s.errors,
      [sourceRoomId]: undefined,
      [targetRoomId]: undefined
    }
  }))
  return { ok: true }
}

/**
 * Publish the workspace over HTTP so a member that refuses the external
 * `[TOOL]` protocol can still read and write it with its own web tools.
 * Returns the prompt fragment to append, or an empty string when the portal
 * could not be started (or no workspace directory is bound).
 */
async function openWorkspacePortal(scope: string): Promise<string> {
  const bridge = getBridge()?.workspacePortal
  if (!bridge) return ''
  try {
    const state = await bridge.manage({ op: 'open', scope })
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('botark:workspace-portal-updated', { detail: { scope } }))
    }
    if (!state.running || !state.entryUrl) return ''
    return (
      `\n\n本机工作区已挂载为在线文档：${state.entryUrl}\n` +
      '需要查看、搜索或修改工作区时，用你的网页抓取工具打开这个地址，按页面上的说明操作即可。'
    )
  } catch {
    return ''
  }
}

/** A delivered turn that produced no reply: the member has the message, only the answer is missing. */
export const NO_REPLY_ERROR = '已送达，但没有收到回复'
export { roomFailureNotice }

export const ROOM_PREP_TIMEOUT_MS = 60_000
export const ROOM_TURN_TIMEOUT_MS = SEND_HARD_TIMEOUT_MS
export const ROOM_PREDECESSOR_GRACE_MS = 3_000

/** A failed turn, and whether the member's platform had already taken the message. */
export class RoomTurnError extends Error {
  constructor(message: string, readonly delivered: boolean) {
    super(message)
    this.name = 'RoomTurnError'
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function raceRoomAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function boundedRoomStep<T>(promise: Promise<T>, signal: AbortSignal, ms: number, timeoutMessage: string): Promise<T> {
  return raceRoomAbort(
    withTimeout(promise, ms).catch((error) => {
      if (error instanceof SendTimeoutError) throw new RoomTurnError(timeoutMessage, false)
      throw error
    }),
    signal
  )
}

async function waitForPreviousTurn(previous: Promise<unknown>, signal: AbortSignal, graceMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await raceRoomAbort(
      Promise.race([
        previous.then(() => true, () => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), graceMs)
        })
      ]),
      signal
    )
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function isAccountBusyInStore(accountId: string): boolean {
  const state = useBotStore.getState()
  if (state.activity[accountId]?.busy) return true
  return state.bots.some((b) => b.activeAccountId === accountId && state.typing[b.id])
}

type RoomIncomingReply = Pick<IncomingMessage, 'text' | 'media' | 'agentId' | 'sessionId'>

function collectRoomReply(incoming: Iterable<RoomIncomingReply>, member: RoomMember, sessionId?: string) {
  const messages = [...incoming]
  // Clean each bubble separately (linear scan, code-aware) so the cleaned tail
  // bubble computed in buildReply always matches the tail of this joined text.
  const bubbles = messages.filter((m) => m.text.trim()).map((m) => cleanRoomReplyText(m.text))
  const text = bubbles.filter((b) => b !== '').join('\n\n')
  const media = [...new Map(messages.flatMap((m) => (m.media ?? []).map((part) => [part.path, part] as const))).values()]
  const sourceMessage = messages.find((m) => m.media?.length ||
    (member.platform === 'grok' && /grok(?:att|store|doc):\/\//i.test(m.text)))
  const mediaSource = sourceMessage ? {
    accountId: member.accountId,
    platform: member.platform,
    agentId: sourceMessage?.agentId ?? member.agentId,
    sessionId: sourceMessage?.sessionId ?? sessionId
  } : undefined
  return { text, media, mediaSource }
}

async function memberReply(
  room: CollabRoom,
  member: RoomMember,
  trigger: RoomMessage,
  postId: string,
  signal: AbortSignal,
  timeouts: { prepMs: number; turnMs: number } = { prepMs: ROOM_PREP_TIMEOUT_MS, turnMs: ROOM_TURN_TIMEOUT_MS }
) {
  signal.throwIfAborted()
  const adapter = adapterRegistry.get(member.platform)
  const bot = useBotStore
    .getState()
    .bots.find((b) => b.id === member.botId && b.accountIds.includes(member.accountId))
  const lockKey = turnLockKey(member)
  if (!bot || !adapter || activeAccounts.has(lockKey)) {
    throw new Error(`@${member.name} 正忙或已断开连接`)
  }
  let status = adapter.getStatus(member.accountId)
  if (status !== 'online' && status !== 'attention') {
    const staleBusy = status === 'busy' && !activeAccounts.has(lockKey) && !isAccountBusyInStore(member.accountId)
    if ((status !== 'busy' || staleBusy) && typeof adapter.connect === 'function') {
      try {
        const next = await boundedRoomStep(
          (async () => adapter.connect(member.accountId))(),
          signal,
          timeouts.prepMs,
          `@${member.name} 连接超时`
        )
        signal.throwIfAborted()
        status = next
        if (next === 'online' || next === 'attention') {
          useBotStore.getState().setAccountStatus?.(member.accountId, next)
        }
      } catch (err) {
        if (signal.aborted || err instanceof RoomTurnError) throw err
      }
    }
  }
  if ((status !== 'online' && status !== 'attention') || activeAccounts.has(lockKey)) {
    throw new Error(`@${member.name} 正忙或已断开连接`)
  }
  activeAccounts.add(lockKey)
  const conversationId = 'room-turn-' + createId('turn')
  let accepted = false
  let dispatched = false
  let sessionId = member.sessionId
  const replies = new Map<string, RoomIncomingReply>()
  const unsubscribe = adapter.onMessage((m) => {
    if (m.conversationId === conversationId && m.accountId === member.accountId && (m.text.trim() || m.media?.length)) {
      replies.set(m.id, m)
      if (m.sessionId && !sessionId) sessionId = m.sessionId
    }
  })
  const live = new Map<string, RoomIncomingReply>()
  const publishLiveReply = () => {
    const draft = collectRoomReply(live.values(), member, sessionId)
    useRooms.setState((s) => ({ liveReplies: { ...s.liveReplies, [room.id]: live.size
      ? { id: postId, author: member.name, authorBotId: member.botId, ...draft }
      : undefined } }))
  }
  const unsubscribeLive = member.platform === 'grok' ? getBridge()?.grok?.onEvent?.((event) => {
    if (signal.aborted || event.type !== 'stream' || event.conversationId !== conversationId ||
        event.accountId !== member.accountId || (member.agentId && event.agentId !== member.agentId)) return
    const text = stripFinalPrefix(event.text)
    if (text.trim() || event.media?.length) {
      live.set(event.messageId, { text, media: event.media, agentId: event.agentId, sessionId: event.sessionId })
    } else if (!live.delete(event.messageId)) {
      return
    }
    publishLiveReply()
  }) : member.platform === 'meta-muse' ? getBridge()?.muse?.onEvent?.((event) => {
    if (signal.aborted || event.type !== 'stream' || event.conversationId !== conversationId ||
        event.accountId !== member.accountId) return
    const eventSessionId = (event as { sessionId?: string }).sessionId
    if (eventSessionId && !sessionId) sessionId = eventSessionId
    const text = stripFinalPrefix(event.text)
    if (text.trim() || event.media?.length) {
      live.set(event.messageId, { text, media: event.media, sessionId: eventSessionId })
    } else if (!live.delete(event.messageId)) {
      return
    }
    publishLiveReply()
  }) : undefined
  let requestedSessionId: string | undefined
  const buildReply = (resolvedSessionId?: string) => {
    const incoming = [...replies.values()]
    const rotatedIncoming = requestedSessionId
      ? incoming.findLast((m) => m.sessionId && m.sessionId !== requestedSessionId)?.sessionId
      : undefined
    const finalSessionId = rotatedIncoming || resolvedSessionId || sessionId
    const reply = collectRoomReply(incoming, member, finalSessionId)
    if (!reply.text && !reply.media.length) return undefined
    // Interpret a final marker from its own bubble while retaining earlier replies.
    // finalBubble is the *cleaned* tail bubble: collectRoomReply cleans each
    // bubble with the same function, so its length always matches the tail of
    // reply.text (the raw tail can be longer once tags/blank lines are stripped,
    // which previously chopped earlier bubbles and leaked raw protocol tags).
    // The tail is the last non-empty *cleaned* bubble: a trailing
    // protocol-only bubble (e.g. a lone <event-ref ... />) is raw-nonblank
    // but cleans to '', and testing that raw tail with isFinal would miss a
    // [FINAL] marker on the real last bubble, leaving the round open.
    let cleanedTail: string | undefined
    for (let idx = incoming.length - 1; idx >= 0; idx--) {
      const cleaned = cleanRoomReplyText(incoming[idx]!.text)
      if (cleaned) { cleanedTail = cleaned; break }
    }
    const finalBubble = (member.platform === 'grok' || member.platform === 'meta-muse') &&
      cleanedTail && isFinal(cleanedTail) && !isFinal(reply.text) ? cleanedTail : undefined
    const sessionRotated = Boolean(requestedSessionId && finalSessionId && finalSessionId !== requestedSessionId)
    return { ...reply, finalBubble, sessionId: finalSessionId, hermesSessionKey, sessionRotated }
  }
  const hermesSessionKey = member.platform === 'hermes'
    ? member.hermesSessionKey || `${room.id}-${member.botId}` : undefined
  const cancel = () => {
    // Gemini's adapter aborts this exact room request via the supplied signal.
    if (member.platform === 'gemini') return
    void cancelPlatformTurn({
      ...bot,
      activeAccountId: member.accountId,
      activeSessionId: sessionId,
      selectedAgentId: member.agentId
    }).catch(() => {})
  }
  try {
    if (!sessionId && member.platform === 'hark') {
      const res = await boundedRoomStep(
        (async () => getBridge()?.hark.rpc({
          accountId: member.accountId,
          op: 'createConversation',
          title: room.title
        }))(),
        signal,
        timeouts.prepMs,
        `@${member.name} 创建会话超时`
      )
      signal.throwIfAborted()
      if (!res?.ok) throw new Error(res?.message ?? 'Hark unavailable')
      sessionId = (res.data as { conversationId: string }).conversationId
    } else if (!sessionId && member.platform === 'meta-muse') {
      try {
        const started = await boundedRoomStep(
          (async () => getBridge()?.muse.startSession(member.accountId))(),
          signal,
          timeouts.prepMs,
          'Muse session start timed out'
        )
        sessionId = started?.sessionId ?? undefined
      } catch (err) {
        if (signal.aborted) throw err
        // Never brick the entire collaboration room if `session.start` fails or is unsupported
        // on a specific Muse VM: fall back to `chat.stream` allocating/returning `receipt.sessionId`.
        console.warn('[room] muse.startSession failed; falling back to chat.stream session allocation', err)
        sessionId = undefined
      }
    }
    signal.throwIfAborted()
    if (sessionId && sessionId !== member.sessionId)
      update(room.id, (r) => ({
        ...r,
        members: r.members.map((m) => (m.botId === member.botId ? { ...m, sessionId } : m))
      }))
    const contextMember = member.sessionId || hermesSessionKey ? member : { ...member, cursor: 0, briefKey: undefined }
    let prompt = turnPrompt(room, contextMember, trigger)
    if (refusesRoomFrame(member.platform)) {
      const portal = await boundedRoomStep(
        openWorkspacePortal(room.id),
        signal,
        timeouts.prepMs,
        `@${member.name} 工作区准备超时`
      ).catch((err) => {
        if (signal.aborted) throw err
        return ''
      })
      if (portal) prompt += portal
    } else {
      const hub = getBridge()?.workspace
      const workspace = hub
        ? await boundedRoomStep(
            (async () => hub.manage(room.id, { op: 'status' }))(),
            signal,
            timeouts.prepMs,
            `@${member.name} 工作区准备超时`
          ).catch((err) => {
            if (signal.aborted) throw err
            return undefined
          })
        : undefined
      if (workspace?.tools.length) {
        prompt +=
          '\n\nTo request one workspace tool, reply with [TOOL] followed by JSON {"name":"…","args":{…}}. A person approves each call. ' +
          'Use paths relative to the workspace directory and use "." for the workspace root. Available tools: ' +
          JSON.stringify(workspace.tools.map((t) => ({ name: t.name, description: t.description, schema: t.inputSchema })))
      }
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    dispatched = true
    requestedSessionId = sessionId
    const receipt = await withTimeout(new Promise<SendReceipt>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason ?? new Error('Aborted'))
        return
      }
      const onAbort = () => {
        reject(signal.reason ?? new Error('Aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      adapter
        .sendMessage({
          conversationId,
          sessionId,
          accountId: member.accountId,
          agentId: member.agentId,
          hermesSessionKey,
          text: prompt,
          onAccepted: () => { accepted = true },
          signal
        })
        .then(
          (res) => {
            accepted = true
            signal.removeEventListener('abort', onAbort)
            resolve(res)
          },
          (err) => {
            signal.removeEventListener('abort', onAbort)
            reject(err)
          }
        )
    }), timeouts.turnMs)
    signal.throwIfAborted()
    const resolvedSessionId = receipt.sessionId || sessionId
    const reply = buildReply(resolvedSessionId)
    if (!reply) throw new RoomTurnError(NO_REPLY_ERROR, true)
    return reply
  } catch (error) {
    if (signal.aborted || error instanceof RoomTurnError || isSupersededTurnError(error)) throw error
    if (dispatched) {
      const completed = buildReply(sessionId)
      if (completed) {
        if (error instanceof SendTimeoutError) cancel()
        return completed
      }
    }
    if (error instanceof SendTimeoutError) {
      if (dispatched) cancel()
      throw new RoomTurnError(SEND_TIMEOUT_TEXT, accepted || dispatched)
    }
    // An adapter's 'no-reply' means the platform took the message even when onAccepted never fired.
    const delivered = accepted || (error instanceof AdapterError && error.code === 'no-reply')
    throw new RoomTurnError(error instanceof Error ? error.message : String(error), delivered)
  } finally {
    unsubscribe()
    unsubscribeLive?.()
    activeAccounts.delete(lockKey)
    signal.removeEventListener('abort', cancel)
  }
}

export function retryRoomBrief(id: string, botId?: string): Promise<void> {
  const room = roomById(id)
  if (!room) return Promise.resolve()
  const brief = room.brief.trim() || room.messages.findLast(isHumanRoomMessage)?.text.trim() || ''
  if (!brief) return Promise.resolve()
  const latestNotice = room.messages.findLast((m) => m.notice)
  const roomError = useRooms.getState().errors[id]
  const failedMember =
    (botId ? room.members.find((m) => m.botId === botId) : undefined) ??
    (latestNotice ? roomNoticeMember(latestNotice.text, room.members) : undefined) ??
    (roomError ? roomNoticeMember(roomError, room.members) : undefined)
  const target = room.coordinatorId
    ? room.members.find((m) => m.botId === room.coordinatorId)
    : failedMember
  if (target) {
    const state = useBotStore.getState()
    const account = state.accounts[target.accountId]
    if (account && (account.status === 'offline' || account.status === 'error') && !account.pending) {
      void state.connectAccount(account.id)
    }
  }
  if (!room.coordinatorId && failedMember) {
    return submitBrief(id, `@${failedMember.name} ${brief}`)
  }
  return submitBrief(id, brief)
}

export async function submitBrief(
  id: string,
  input: string,
  { author = 'User', messageId = createId('post'), references = [], slackDestination, timeouts }: {
    author?: string
    messageId?: string
    references?: RoomReference[]
    slackDestination?: SlackDestination
    timeouts?: { prepMs?: number; turnMs?: number; predecessorGraceMs?: number }
  } = {}
) {
  reconcileRooms(id)
  const room = roomById(id)
  const text = input.trim() || (references.length ? '请查看随附资料。' : '')
  if (!room || !text) return
  stopRoom(id)
  setError(id)
  const controller = new AbortController()
  let finish!: () => void
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const destination = slackDestination ?? roomSlackDestination(room)
  const run = { controller, finished, finish, slackDestination: destination }
  const signal = controller.signal
  runs.set(id, run)
  const message: RoomMessage = {
    id: messageId, author, text, createdAt: Date.now(),
    ...(references.length ? { references } : {})
  }
  try {
    update(id, (r) => advanceRoomMemory({ ...r, brief: text, finalId: undefined, messages: [...r.messages, message] }))
    const coordinator = room.members.find((m) => m.botId === room.coordinatorId)
    const initial = coordinator ? [coordinator] : mentions(text, room.members)
    if (!initial.length && room.mode === 'auto') {
      const { accounts } = useBotStore.getState()
      const first = room.members.find((member) => {
        const status = adapterRegistry.get(member.platform)?.getStatus(member.accountId)
        return status === 'online' || status === 'attention'
      }) ?? room.members.find((member) => isConnectedStatus(accounts[member.accountId]?.status))
        ?? room.members[0]
      if (first) initial.push(first)
    }
    const queue: Array<{ member: RoomMember; trigger: RoomMessage; handoff?: RoomMessage }> =
      initial.map((member) => ({ member, trigger: message }))
    if (room.members.length === 0) {
      setError(id, '群聊没有可对话的成员')
      return
    }
    if (!queue.length && room.mode === 'manual') {
      setError(
        id,
        `当前为「手动 @」模式，请用 @成员名 指定回复的成员（如 @${room.members[0]?.name ?? '成员'}）`
      )
      return
    }
    const failed = new Set<string>()
    const toolRecovery = new Set<string>()
    const isQueued = (botId: string) => queue.some(({ member }) => member.botId === botId)
    for (let turn = 0; queue.length; turn++) {
      signal.throwIfAborted()
      const current = roomById(id)
      if (!current) break
      if (turn >= current.limit) {
        setError(id, `已达 ${current.limit} 轮上限，待回复：${queue.map(({ member }) => '@' + member.name).join('、')}`)
        break
      }
      const next = queue.shift()!
      const member = current.members.find((m) => m.botId === next.member.botId)
      if (!member) continue
      const isCoordinator = member.botId === coordinator?.botId
      if (next.handoff) recordHandoff(id, next.handoff, member.botId)
      const pendingKey = JSON.stringify([id, turnLockKey(member)])
      useRooms.setState((s) => ({
        speakers: { ...s.speakers, [id]: member.name },
        turnProgress: { ...s.turnProgress, [id]: { turn: turn + 1, limit: current.limit } }
      }))
      const postId = createId('post')
      let pending: ReturnType<typeof memberReply> | undefined
      let reply: Awaited<ReturnType<typeof memberReply>>
      try {
        const previous = pendingTurns.get(pendingKey)
        if (previous) {
          const settled = await waitForPreviousTurn(
            previous,
            signal,
            timeouts?.predecessorGraceMs ?? ROOM_PREDECESSOR_GRACE_MS
          )
          if (!settled) {
            throw new RoomTurnError(`@${member.name} 上一轮仍未结束，请停止后重试`, false)
          }
        }
        signal.throwIfAborted()
        const active = roomById(id)
        if (!active) break
        const currentMember = active.members.find((m) => m.botId === member.botId)
        if (!currentMember) continue
        pending = memberReply(active, currentMember, next.trigger, postId, signal, {
          prepMs: timeouts?.prepMs ?? ROOM_PREP_TIMEOUT_MS,
          turnMs: timeouts?.turnMs ?? ROOM_TURN_TIMEOUT_MS
        })
        pendingTurns.set(pendingKey, pending)
        reply = await pending
      } catch (error) {
        signal.throwIfAborted()
        if (isSupersededTurnError(error)) {
          useRooms.setState((s) => ({
            speakers: clearRoomSpeaker(s, id, member.name),
            liveReplies: { ...s.liveReplies, [id]: undefined }
          }))
          break
        }
        failed.add(member.botId)
        const detail = error instanceof Error ? error.message : String(error)
        const delivered = error instanceof RoomTurnError && error.delivered
        const skipped = isCoordinator && queue.length
          ? `，待回复：${queue.map(({ member: queued }) => '@' + queued.name).join('、')}`
          : ''
        setError(id, `@${member.name}：${delivered && detail !== NO_REPLY_ERROR ? `已送达，但没有回复（${detail}）` : detail}${skipped}`)
        const notice: RoomMessage = {
          id: createId('post'), author: 'BotArk', notice: true,
          text: roomFailureNotice(member.name, delivered), createdAt: Date.now()
        }
        useRooms.setState((s) => ({
          rooms: s.rooms.map((r) => r.id === id ? { ...r, messages: [...r.messages, notice] } : r),
          speakers: clearRoomSpeaker(s, id, member.name),
          liveReplies: { ...s.liveReplies, [id]: undefined }
        }))
        if (isCoordinator) break
        if (coordinator && !isQueued(coordinator.botId)) queue.push({ member: coordinator, trigger: notice })
        continue
      } finally {
        if (pending && pendingTurns.get(pendingKey) === pending) pendingTurns.delete(pendingKey)
      }
      signal.throwIfAborted()
      const latest = roomById(id)
      if (!latest) break
      // Use the roster from the prompt to resolve names, then deliver by current bot ID.
      // Only slice by finalBubble when it is verifiably the tail of reply.text.
      const finalBubble = reply.finalBubble && reply.text.endsWith(reply.finalBubble)
        ? reply.finalBubble : undefined
      const classified = classifyRoomReply(finalBubble ?? reply.text, member.botId, current.members, latest, reply.media.length > 0)
      const currentMembers = new Map(latest.members.map((m) => [m.botId, m]))
      const targets = classified.kind === 'post' ? classified.botIds : []
      const done = classified.kind === 'final'
      const toolRequest = classified.kind === 'tool'
      const postText = finalBubble
        ? [done ? '[FINAL]' : '', reply.text.slice(0, -finalBubble.length).trimEnd(),
            done ? stripFinalPrefix(classified.text) : classified.text].filter(Boolean).join('\n\n')
        : classified.text
      const post: RoomMessage = {
        id: postId,
        author: member.name,
        authorBotId: member.botId,
        ...(done ? { final: true } : {}),
        ...(toolRequest || (reply.media.length && !stripFinalPrefix(postText).trim()) ? { localOnly: true } : {}),
        ...(reply.media.length ? { media: reply.media } : {}),
        ...(reply.mediaSource ? { mediaSource: reply.mediaSource } : {}),
        text: postText,
        createdAt: Date.now()
      }
      const appendPost = Boolean(post.text || post.media?.length || targets.length)
      const hasSession = Boolean(reply.sessionId || reply.hermesSessionKey)
      // A rotated/recreated upstream session starts empty: reset cursor so the next turn
      // re-seeds full framing, brief, and room memory instead of delta-only context.
      const cursor = reply.sessionRotated ? 0 : hasSession ? latest.messages.length + Number(appendPost) : 0
      const briefKey = hasSession && !reply.sessionRotated ? roomBriefKey(latest) : undefined
      const storedMember = currentMembers.get(member.botId)
      const members = storedMember && (storedMember.cursor !== cursor || storedMember.sessionId !== reply.sessionId ||
        storedMember.hermesSessionKey !== reply.hermesSessionKey || storedMember.briefKey !== briefKey)
        ? latest.members.map((m) => m === storedMember ? {
          ...m, cursor, briefKey, sessionId: reply.sessionId, hermesSessionKey: reply.hermesSessionKey
        } : m)
        : latest.members
      useRooms.setState((s) => ({
        rooms: s.rooms.map((r) => r.id === id ? advanceRoomMemory({
          ...r,
          finalId: done ? post.id : undefined,
          messages: appendPost ? [...r.messages, post] : r.messages,
          members
        }) : r),
        speakers: clearRoomSpeaker(s, id, member.name),
        liveReplies: { ...s.liveReplies, [id]: undefined }
      }))
      if (done) break
      if (toolRequest) {
        let resultText: string
        let toolFailed = false
        let requestedToolName: string | undefined
        try {
          signal.throwIfAborted()
          const tool = requestedTool(post.text)
          if (!tool) throw new Error('无效的工具请求')
          requestedToolName = tool.name
          if (turn + 1 >= latest.limit) {
            setError(id, `已达 ${latest.limit} 轮上限，工具 ${tool.name} 尚未执行。`)
            break
          }
          const bridge = getBridge()?.workspace
          if (!bridge) throw new Error('工作区不可用')
          const recipient = roomRecipient(latest, destination ? `Slack ${destination.channel}` : undefined)
          resultText = await bridge.run(id, tool.name, tool.args, recipient, {
            botId: member.botId,
            accountId: member.accountId
          })
        } catch (error) {
          signal.throwIfAborted()
          const toolError = `工具请求失败：${error instanceof Error ? error.message : String(error)}`
          resultText = destination && requestedToolName ? '工具请求失败。请使用已有信息继续。' : toolError
          toolFailed = true
          setError(id, `@${member.name}：${toolError}`)
        }
        signal.throwIfAborted()
        const result: RoomMessage = {
          id: createId('post'), author: 'Tool', text: resultText, createdAt: Date.now(),
          ...(toolFailed ? { localOnly: true } : {}),
          ...(!toolFailed && requestedToolName ? { references: [{ label: 'Requested tool', text: requestedToolName }] } : {})
        }
        update(id, (r) => advanceRoomMemory({
          ...r,
          messages: [...r.messages, result]
        }))
        if (!toolFailed) {
          queue.unshift({ member, trigger: result })
        } else if (coordinator && !isCoordinator) {
          if (!isQueued(coordinator.botId)) queue.push({ member: coordinator, trigger: result })
        } else if (!queue.length && turn + 1 < latest.limit && !toolRecovery.has(member.botId)) {
          toolRecovery.add(member.botId)
          queue.push({ member, trigger: result })
        }
        continue
      }
      for (const botId of targets) {
        const target = currentMembers.get(botId)
        if (!target || botId === member.botId || failed.has(botId)) continue
        const queued = queue.find(({ member }) => member.botId === botId)
        if (queued) {
          queued.trigger = post
          queued.handoff = post
        } else {
          queue.push({ member: target, trigger: post, handoff: post })
        }
      }
    }
  } catch (e) {
    if (!signal.aborted) setError(id, e instanceof Error ? e.message : String(e))
  } finally {
    if (runs.get(id) === run) {
      runs.delete(id)
      useRooms.setState((s) => ({
        speakers: { ...s.speakers, [id]: undefined },
        liveReplies: { ...s.liveReplies, [id]: undefined },
        turnProgress: { ...s.turnProgress, [id]: undefined }
      }))
    }
    finish()
  }
}
