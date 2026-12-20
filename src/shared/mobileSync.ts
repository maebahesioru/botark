import type { HermesApprovalView, MuseMediaPartView, MuseToolCallView } from './ipc'

export type MobilePlatformId =
  | 'meta-muse'
  | 'grok'
  | 'hark'
  | 'dot'
  | 'hermes'
  | 'antigravity'
  | 'cue'
  | 'ds-bot'
  | 'orca'
  | 'today'
  | 'gemini'
  | 'gemini-web'
export type MobileConnectionStatus = 'online' | 'busy' | 'attention' | 'offline' | 'error'

export const MOBILE_SYNC_CHANNELS = {
  getState: 'bothub:mobile-sync:get-state',
  start: 'bothub:mobile-sync:start',
  stop: 'bothub:mobile-sync:stop',
  rotatePairing: 'bothub:mobile-sync:rotate-pairing',
  setIncludeDirectCredentials: 'bothub:mobile-sync:set-include-direct-credentials',
  revokeDevice: 'bothub:mobile-sync:revoke-device',
  exportOfflineBundle: 'bothub:mobile-sync:export-offline-bundle',
  pushSnapshot: 'bothub:mobile-sync:push-snapshot',
  pushSnapshotPatch: 'bothub:mobile-sync:push-snapshot-patch',
  pushEvent: 'bothub:mobile-sync:push-event',
  stateChanged: 'bothub:mobile-sync:state-changed',
  command: 'bothub:mobile-sync:command',
  sendCommand: 'bothub:mobile-sync:send-command',
  sendRoomCommand: 'bothub:mobile-sync:send-room-command',
  sendCommandResult: 'bothub:mobile-sync:send-command-result',
  createRoomCommand: 'bothub:mobile-sync:create-room-command',
  createRoomCommandResult: 'bothub:mobile-sync:create-room-command-result',
  decideDecisionCommand: 'bothub:mobile-sync:decide-decision-command',
  decideDecisionCommandResult: 'bothub:mobile-sync:decide-decision-command-result'
} as const

export interface MobileSyncedAccount {
  id: string
  platformId: MobilePlatformId
  displayName: string
  handle: string
  status: MobileConnectionStatus
  statusDetail?: string
}

export interface MobileSyncedGroup {
  id: string
  name: string
  collapsed: boolean
}

export interface MobileSyncedBot {
  id: string
  platformId: MobilePlatformId
  name: string
  avatar?: string
  avatarShape?: string
  avatarColor?: string
  emoji?: string
  groupId: string
  pinned?: boolean
  activeAccountId: string
  activeSessionId?: string
  lastActivityAt: number
}

export interface MobileSyncedMessage {
  id: string
  botId: string
  accountId: string
  role: 'user' | 'bot'
  text: string
  createdAt: number
  delivery?: 'sending' | 'accepted' | 'sent' | 'failed' | 'no-reply' | 'superseded'
  error?: string
  tools?: MuseToolCallView[]
  media?: MuseMediaPartView[]
}

export interface MobileSyncedRoomMember {
  botId: string
  name: string
  /**
   * Omitted for platforms companion clients do not decode: gemini and gemini-web
   * always, and orca for clients that have not advertised `orca-platform-v1`
   * (the server strips it from their snapshots; see `stripOrcaFromMobileSnapshot`).
   */
  platformId?: MobilePlatformId
  role: 'coordinator' | 'member'
  state: 'working' | 'waiting' | 'done' | 'failed' | 'idle'
  detail?: string
}

export interface MobileSyncedRoomMessage {
  id: string
  author: string
  authorBotId?: string
  text: string
  createdAt?: number
  notice?: boolean
  final?: boolean
  handoffBotIds?: string[]
  media?: MuseMediaPartView[]
}

export interface MobileSyncedRoomTask {
  id: string
  assigneeBotId: string
  assigneeName: string
  prompt: string
  assignedBy: string
  state: 'queued' | 'working' | 'done' | 'failed'
  updatedAt?: number
}

export interface MobileSyncedRoomTaskCounts {
  open: number
  working: number
  done: number
  failed: number
  total: number
}

export interface MobileSyncedRoom {
  id: string
  title: string
  pinned?: boolean
  mode: 'manual' | 'auto'
  coordinatorId?: string
  goal: string
  isFinal: boolean
  running: boolean
  speaker?: string
  turn?: number
  turnLimit: number
  error?: string
  taskCounts: MobileSyncedRoomTaskCounts
  members: MobileSyncedRoomMember[]
  tasks: MobileSyncedRoomTask[]
  messages: MobileSyncedRoomMessage[]
  liveReply?: MobileSyncedRoomMessage
  updatedAtMs: number
}

export interface MobileApprovalOptionDetailView {
  kind: string
  label?: string
  labelKind?: string
  scope?: string
  opensUrl?: string
}

/**
 * Wire approval record. Clients without `decisions-v1` receive only the legacy
 * `HermesApprovalView` fields (see `stripDecisionsFromApprovalList`); clients
 * advertising `decisions-v1` also receive per-option metadata and timestamps.
 */
export interface MobileSyncedApproval extends HermesApprovalView {
  hasExplicitTitle?: boolean
  decisionOptionDetails?: MobileApprovalOptionDetailView[]
  createdAt?: number
  expiresAt?: number
}

export type MobileDecisionSource = 'hermes' | 'muse-sentinel' | 'internal'
export type MobileDecisionStatus = 'pending' | 'resolved' | 'expired'
export type MobileDecisionOptionStyle = 'primary' | 'danger' | 'default'

export interface MobileSyncedDecisionOption {
  id: string
  label: string
  style?: MobileDecisionOptionStyle
  /** Adapter decision kind (e.g. `allow_once`, `deny`, or a Sentinel custom kind). */
  decision?: string
  scope?: string
  opensUrl?: string
  labelVariant?: string
  serviceName?: string
}

export interface MobileSyncedDecision {
  id: string
  source: MobileDecisionSource
  botId?: string
  roomId?: string
  accountId: string
  platformId: MobilePlatformId
  approvalId?: string
  title: string
  detail?: string
  createdAt: number
  expiresAt?: number
  status: MobileDecisionStatus
  resolvedOptionId?: string
  options: MobileSyncedDecisionOption[]
}

export interface MobileWorkspaceSnapshot {
  version: 1
  updatedAtMs: number
  hostName: string
  selectedBotId: string | null
  groups: MobileSyncedGroup[]
  bots: MobileSyncedBot[]
  accounts: Record<string, MobileSyncedAccount>
  messages: Record<string, MobileSyncedMessage[]>
  approvals: Record<string, MobileSyncedApproval[]>
  rooms?: MobileSyncedRoom[]
  decisions?: MobileSyncedDecision[]
}

// Optional metadata used only on the existing desktop snapshot IPC channel.
export interface MobileWorkspaceSnapshotUpdate extends MobileWorkspaceSnapshot {
  snapshotRequestId?: string
  publishSnapshot?: boolean
  syncEpoch?: string
  syncRevision?: number
}

export const MOBILE_SYNC_SNAPSHOT_PATCH_CAPABILITY = 'snapshot-patch-v1' as const

/**
 * Companion clients advertise this (WS `caps` query param or `hello`
 * capabilities) once their platform enum decodes `'orca'`. Older builds
 * decode platform IDs as a closed enum without it, so the desktop server
 * must never send them Orca bots/accounts/messages — it serves them a
 * snapshot with Orca stripped (`stripOrcaFromMobileSnapshot`) and withholds
 * snapshot patches, which could reintroduce Orca entries.
 */
export const MOBILE_SYNC_ORCA_PLATFORM_CAPABILITY = 'orca-platform-v1' as const

/**
 * Advertised by companion builds that can create collaboration rooms on the
 * desktop (`POST /api/mobile/v1/rooms`). The desktop echoes its supported
 * server capabilities (`capabilities: ['room-create-v1']`) only to clients
 * that advertise this flag, so legacy clients keep byte-identical payloads and
 * updated phones paired with older desktops never see the flag.
 */
export const MOBILE_SYNC_ROOM_CREATE_CAPABILITY = 'room-create-v1' as const

/**
 * Advertised by companion builds that render the unified Decision Inbox with
 * quick-reply option buttons (`POST /api/mobile/v1/decisions/:id/decide`).
 * Snapshots, patches, and live `approvals` events include `decisions` and
 * enriched per-option approval metadata only for clients that advertise this
 * flag; the desktop echoes `decisions-v1` in `capabilities` only to those
 * clients so legacy phones keep byte-identical payloads.
 */
export const MOBILE_SYNC_DECISIONS_CAPABILITY = 'decisions-v1' as const

export function serverCapabilitiesForMobileClient(capabilities: {
  supportsRoomCreate?: boolean
  supportsDecisions?: boolean
}): string[] | undefined {
  const out: string[] = []
  if (capabilities.supportsRoomCreate) out.push(MOBILE_SYNC_ROOM_CREATE_CAPABILITY)
  if (capabilities.supportsDecisions) out.push(MOBILE_SYNC_DECISIONS_CAPABILITY)
  return out.length > 0 ? out : undefined
}

function hasDecisionApprovalMetadata(approval: MobileSyncedApproval): boolean {
  return (
    approval.hasExplicitTitle !== undefined ||
    approval.decisionOptionDetails !== undefined ||
    approval.createdAt !== undefined ||
    approval.expiresAt !== undefined
  )
}

/**
 * Removes `decisions-v1`-only approval metadata while preserving the exact
 * legacy `HermesApprovalView` key order. Reuses approval objects and account
 * lists by reference when no metadata is present.
 */
export function stripDecisionsFromApprovalList(
  list: readonly MobileSyncedApproval[]
): MobileSyncedApproval[] {
  if (!list.some(hasDecisionApprovalMetadata)) return list as MobileSyncedApproval[]
  return list.map((approval) => {
    if (!hasDecisionApprovalMetadata(approval)) return approval
    return {
      id: approval.id,
      status: approval.status,
      title: approval.title,
      ...(approval.detail !== undefined ? { detail: approval.detail } : {}),
      ...(approval.approvalType !== undefined ? { approvalType: approval.approvalType } : {}),
      ...(approval.host !== undefined ? { host: approval.host } : {}),
      ...(approval.decisionOptions !== undefined ? { decisionOptions: approval.decisionOptions } : {}),
      ...(approval.reason !== undefined ? { reason: approval.reason } : {}),
      ...(approval.raw !== undefined ? { raw: approval.raw } : {})
    }
  })
}

export function stripDecisionsFromApprovalsMap(
  approvals: Record<string, MobileSyncedApproval[]>
): Record<string, MobileSyncedApproval[]> {
  if (!Object.values(approvals).some((list) => list.some(hasDecisionApprovalMetadata))) return approvals
  return Object.fromEntries(
    Object.entries(approvals).map(([accountId, list]) => [accountId, stripDecisionsFromApprovalList(list)])
  )
}

/**
 * Returns a snapshot without `decisions` or `decisions-v1` approval option
 * metadata, for companion clients that have not advertised `decisions-v1`.
 */
export function stripDecisionsFromMobileSnapshot(
  snapshot: MobileWorkspaceSnapshot
): MobileWorkspaceSnapshot {
  const approvals = stripDecisionsFromApprovalsMap(snapshot.approvals)
  if (snapshot.decisions === undefined && approvals === snapshot.approvals) return snapshot
  return {
    version: 1,
    updatedAtMs: snapshot.updatedAtMs,
    hostName: snapshot.hostName,
    selectedBotId: snapshot.selectedBotId,
    groups: snapshot.groups,
    bots: snapshot.bots,
    accounts: snapshot.accounts,
    messages: snapshot.messages,
    approvals,
    ...(snapshot.rooms !== undefined ? { rooms: snapshot.rooms } : {})
  }
}

function isOrcaDecision(
  decision: MobileSyncedDecision,
  orcaBotIds: ReadonlySet<string>,
  orcaAccountIds: ReadonlySet<string>
): boolean {
  if (orcaAccountIds.has(decision.accountId)) return true
  if (decision.botId && orcaBotIds.has(decision.botId)) return true
  return decision.source !== 'internal' && decision.platformId === 'orca'
}

export const MOBILE_ROOM_MIN_MEMBERS = 2
export const MOBILE_ROOM_MAX_MEMBERS = 12
export const MOBILE_ROOM_MIN_TURN_LIMIT = 1
export const MOBILE_ROOM_MAX_TURN_LIMIT = 48
export const MOBILE_ROOM_DEFAULT_TURN_LIMIT = 24
export const MOBILE_ROOM_TITLE_MAX_CHARS = 120
export const MOBILE_ROOM_GOAL_MAX_CHARS = 8_000

/**
 * Returns a snapshot with every Orca entry removed, for companion clients
 * that have not advertised `MOBILE_SYNC_ORCA_PLATFORM_CAPABILITY`: Orca bots
 * and accounts are dropped, messages/approvals belonging to them are dropped,
 * a selected Orca bot becomes `null`, and room members lose their
 * `platformId: 'orca'` (the member itself stays). Pure; returns the input
 * unchanged (same reference) when it contains no Orca entries, and otherwise
 * reuses untouched sections/message tails/rooms by reference.
 */
export function stripOrcaFromMobileSnapshot(
  snapshot: MobileWorkspaceSnapshot
): MobileWorkspaceSnapshot {
  const orcaBotIds = new Set<string>()
  for (const bot of snapshot.bots) {
    if (bot.platformId === 'orca') orcaBotIds.add(bot.id)
  }
  const orcaAccountIds = new Set<string>()
  for (const account of Object.values(snapshot.accounts)) {
    if (account.platformId === 'orca') orcaAccountIds.add(account.id)
  }
  const hasOrcaRoomMember = (snapshot.rooms ?? []).some((room) =>
    room.members.some((member) => member.platformId === 'orca')
  )
  const hasOrcaDecision = (snapshot.decisions ?? []).some((decision) =>
    isOrcaDecision(decision, orcaBotIds, orcaAccountIds)
  )
  if (orcaBotIds.size === 0 && orcaAccountIds.size === 0 && !hasOrcaRoomMember && !hasOrcaDecision) {
    return snapshot
  }

  const accounts: Record<string, MobileSyncedAccount> = {}
  for (const [id, account] of Object.entries(snapshot.accounts)) {
    if (!orcaAccountIds.has(id)) accounts[id] = account
  }

  const messages: Record<string, MobileSyncedMessage[]> = {}
  for (const [botId, list] of Object.entries(snapshot.messages)) {
    if (!orcaBotIds.has(botId)) messages[botId] = list
  }

  let approvals = snapshot.approvals
  if (Object.keys(approvals).some((accountId) => orcaAccountIds.has(accountId))) {
    approvals = Object.fromEntries(
      Object.entries(approvals).filter(([accountId]) => !orcaAccountIds.has(accountId))
    )
  }

  let rooms = snapshot.rooms
  if (rooms && hasOrcaRoomMember) {
    rooms = rooms.map((room) => {
      if (!room.members.some((member) => member.platformId === 'orca')) return room
      return {
        ...room,
        members: room.members.map((member) => {
          if (member.platformId !== 'orca') return member
          const { platformId: _omitted, ...rest } = member
          return rest
        })
      }
    })
  }

  const decisions = snapshot.decisions
    ? snapshot.decisions.filter((decision) => !isOrcaDecision(decision, orcaBotIds, orcaAccountIds))
    : undefined

  return {
    version: 1,
    updatedAtMs: snapshot.updatedAtMs,
    hostName: snapshot.hostName,
    selectedBotId:
      snapshot.selectedBotId && orcaBotIds.has(snapshot.selectedBotId)
        ? null
        : snapshot.selectedBotId,
    groups: snapshot.groups,
    bots: snapshot.bots.filter((bot) => !orcaBotIds.has(bot.id)),
    accounts,
    messages,
    approvals,
    ...(rooms !== undefined ? { rooms } : {}),
    ...(decisions !== undefined ? { decisions } : {})
  }
}

export type MobileSyncedRoomPatch =
  | MobileSyncedRoom
  | (Omit<Partial<MobileSyncedRoom>, 'id'> & { id: string })

export interface MobileWorkspaceSnapshotPatch {
  epoch: string
  baseRevision: number
  revision: number
  updatedAtMs: number
  selectedBotId?: string | null
  groups?: MobileSyncedGroup[]
  bots?: MobileSyncedBot[]
  accounts?: Record<string, MobileSyncedAccount>
  approvals?: Record<string, MobileSyncedApproval[]>
  messages?: {
    upsert: Record<string, MobileSyncedMessage[]>
    remove: string[]
  }
  rooms?: {
    upsert: MobileSyncedRoomPatch[]
    remove: string[]
  }
  decisions?: MobileSyncedDecision[]
}

/** Strips `decisions-v1` fields from a patch while keeping revision continuity for legacy patch clients. */
export function stripDecisionsFromMobileSnapshotPatch(
  patch: MobileWorkspaceSnapshotPatch
): MobileWorkspaceSnapshotPatch {
  const approvals = patch.approvals ? stripDecisionsFromApprovalsMap(patch.approvals) : undefined
  if (patch.decisions === undefined && (!patch.approvals || approvals === patch.approvals)) return patch
  return {
    epoch: patch.epoch,
    baseRevision: patch.baseRevision,
    revision: patch.revision,
    updatedAtMs: patch.updatedAtMs,
    ...(patch.selectedBotId !== undefined ? { selectedBotId: patch.selectedBotId } : {}),
    ...(patch.groups !== undefined ? { groups: patch.groups } : {}),
    ...(patch.bots !== undefined ? { bots: patch.bots } : {}),
    ...(patch.accounts !== undefined ? { accounts: patch.accounts } : {}),
    ...(approvals !== undefined ? { approvals } : {}),
    ...(patch.messages !== undefined ? { messages: patch.messages } : {}),
    ...(patch.rooms !== undefined ? { rooms: patch.rooms } : {})
  }
}

const OPTIONAL_ROOM_KEYS = ['pinned', 'coordinatorId', 'speaker', 'turn', 'error', 'liveReply'] as const
const ROOM_PATCH_KEYS = [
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

function diffRoom(prev: MobileSyncedRoom, next: MobileSyncedRoom): MobileSyncedRoomPatch {
  for (const key of OPTIONAL_ROOM_KEYS) {
    if (prev[key] !== undefined && next[key] === undefined) return next
  }
  const patch: Record<string, unknown> = { id: next.id }
  let changed = false
  for (const key of ROOM_PATCH_KEYS) {
    if (!Object.is(prev[key], next[key])) {
      patch[key] = next[key]
      changed = true
    }
  }
  return changed ? (patch as MobileSyncedRoomPatch) : prev
}

/**
 * Computes a dirty-section delta using structural sharing (`===`) between two
 * snapshots built by the desktop bridge. Returns null when nothing changed.
 */
export function diffMobileSnapshots(
  prev: MobileWorkspaceSnapshot,
  next: MobileWorkspaceSnapshot,
  epoch: string,
  baseRevision: number,
  revision: number
): MobileWorkspaceSnapshotPatch | null {
  const patch: MobileWorkspaceSnapshotPatch = {
    epoch,
    baseRevision,
    revision,
    updatedAtMs: next.updatedAtMs
  }
  let changed = false

  if (prev.selectedBotId !== next.selectedBotId) {
    patch.selectedBotId = next.selectedBotId
    changed = true
  }
  if (prev.groups !== next.groups) {
    patch.groups = next.groups
    changed = true
  }
  if (prev.bots !== next.bots) {
    patch.bots = next.bots
    changed = true
  }
  if (prev.accounts !== next.accounts) {
    patch.accounts = next.accounts
    changed = true
  }
  if (prev.approvals !== next.approvals) {
    patch.approvals = next.approvals
    changed = true
  }
  if (prev.decisions !== next.decisions && next.decisions !== undefined) {
    patch.decisions = next.decisions
    changed = true
  }

  if (prev.messages !== next.messages) {
    const upsert: Record<string, MobileSyncedMessage[]> = {}
    const remove: string[] = []
    let hasUpsert = false
    for (const botId of Object.keys(prev.messages)) {
      if (!Object.hasOwn(next.messages, botId)) remove.push(botId)
    }
    for (const [botId, list] of Object.entries(next.messages)) {
      if (!Object.hasOwn(prev.messages, botId) || prev.messages[botId] !== list) {
        upsert[botId] = list
        hasUpsert = true
      }
    }
    if (hasUpsert || remove.length > 0) {
      patch.messages = { upsert, remove }
      changed = true
    }
  }

  if (prev.rooms !== next.rooms) {
    const prevRooms = prev.rooms ?? []
    const nextRooms = next.rooms ?? []
    const prevById = new Map(prevRooms.map((room) => [room.id, room]))
    const nextIds = new Set(nextRooms.map((room) => room.id))
    const upsert: MobileSyncedRoomPatch[] = []
    const remove: string[] = []
    for (const room of prevRooms) {
      if (!nextIds.has(room.id)) remove.push(room.id)
    }
    for (const room of nextRooms) {
      const before = prevById.get(room.id)
      if (!before) {
        upsert.push(room)
      } else if (before !== room) {
        const delta = diffRoom(before, room)
        if (delta !== before) upsert.push(delta)
      }
    }
    if (upsert.length > 0 || remove.length > 0) {
      patch.rooms = { upsert, remove }
      changed = true
    }
  }

  return changed ? patch : null
}

function isFullSyncedRoom(room: MobileSyncedRoomPatch): room is MobileSyncedRoom {
  return (
    'title' in room && typeof room.title === 'string' &&
    'mode' in room && typeof room.mode === 'string' &&
    'goal' in room && typeof room.goal === 'string' &&
    'isFinal' in room && typeof room.isFinal === 'boolean' &&
    'running' in room && typeof room.running === 'boolean' &&
    'turnLimit' in room && typeof room.turnLimit === 'number' &&
    'taskCounts' in room && Boolean(room.taskCounts) &&
    'members' in room && Array.isArray(room.members) &&
    'tasks' in room && Array.isArray(room.tasks) &&
    'messages' in room && Array.isArray(room.messages) &&
    'updatedAtMs' in room && typeof room.updatedAtMs === 'number'
  )
}

/**
 * Applies a dirty-section delta immutably, retaining references for untouched
 * sections so downstream JSON encoders and UI selectors can skip unchanged data.
 */
export function applyMobileSnapshotPatch(
  base: MobileWorkspaceSnapshot,
  patch: MobileWorkspaceSnapshotPatch
): MobileWorkspaceSnapshot {
  let messages = base.messages
  if (patch.messages) {
    messages = { ...base.messages }
    for (const botId of patch.messages.remove) delete messages[botId]
    for (const [botId, list] of Object.entries(patch.messages.upsert)) messages[botId] = list
  }

  let rooms = base.rooms
  if (patch.rooms) {
    const removed = new Set(patch.rooms.remove)
    const upsertById = new Map(patch.rooms.upsert.map((room) => [room.id, room]))
    const seen = new Set<string>()
    const merged: MobileSyncedRoom[] = []
    for (const room of base.rooms ?? []) {
      if (removed.has(room.id)) continue
      seen.add(room.id)
      const delta = upsertById.get(room.id)
      if (!delta) {
        merged.push(room)
      } else if (isFullSyncedRoom(delta)) {
        merged.push(delta)
      } else {
        merged.push({ ...room, ...delta })
      }
    }
    for (const delta of patch.rooms.upsert) {
      if (!seen.has(delta.id) && !removed.has(delta.id) && isFullSyncedRoom(delta)) merged.push(delta)
    }
    rooms = merged
  }

  const decisions = patch.decisions !== undefined ? patch.decisions : base.decisions

  return {
    version: 1,
    updatedAtMs: patch.updatedAtMs,
    hostName: base.hostName,
    selectedBotId: patch.selectedBotId !== undefined ? patch.selectedBotId : base.selectedBotId,
    groups: patch.groups ?? base.groups,
    bots: patch.bots ?? base.bots,
    accounts: patch.accounts ?? base.accounts,
    messages,
    approvals: patch.approvals ?? base.approvals,
    ...(rooms !== undefined ? { rooms } : {}),
    ...(decisions !== undefined ? { decisions } : {})
  }
}

export interface DirectHermesCredential {
  accountId: string
  botId?: string
  botName?: string
  baseUrl: string
  apiKey?: string
  model?: string
  displayName?: string
}

export interface PairedMobileDeviceView {
  deviceId: string
  deviceName: string
  deviceModel?: string
  pairedAtMs: number
  lastSeenAtMs: number
  connected: boolean
}

export interface MobileSyncStateView {
  running: boolean
  port: number | null
  hosts: string[]
  primaryHost: string | null
  hostName: string
  fingerprint: string
  pairUri: string | null
  pairExpiresAtMs: number | null
  includeDirectCredentials: boolean
  devices: PairedMobileDeviceView[]
  snapshotRequestId?: string
  error?: string
}

export type MobileBridgeLiveEvent =
  | {
      type: 'snapshot'
      snapshot: MobileWorkspaceSnapshot
      snapshotRevision?: number
    }
  | {
      type: 'snapshot_patch'
      patch: MobileWorkspaceSnapshotPatch
    }
  | {
      type: 'message_delta'
      botId: string
      accountId: string
      messageId: string
      text: string
      tools?: MuseToolCallView[]
      media?: MuseMediaPartView[]
    }
  | {
      type: 'message'
      botId: string
      message: MobileSyncedMessage
    }
  | {
      type: 'typing'
      botId: string
      isTyping: boolean
    }
  | {
      type: 'status'
      accountId: string
      status: MobileConnectionStatus
      detail?: string
    }
  | {
      type: 'approvals'
      accountId: string
      pending: MobileSyncedApproval[]
    }
  | {
      type: 'decisions'
      decisions: MobileSyncedDecision[]
    }

export interface MobileOutboundAttachment {
  name: string
  mimeType: string
  dataUrl: string
  size?: number
}

export interface MobileSendCommand {
  botId: string
  text: string
  clientMessageId: string
  attachments?: MobileOutboundAttachment[]
}

export interface MobileRoomSendCommand {
  roomId: string
  text: string
  clientMessageId: string
}

export type MobileRoomMode = 'auto' | 'manual'

export interface MobileRoomCreateCommand {
  deviceId?: string
  title?: string
  goal?: string
  memberIds: string[]
  mode?: MobileRoomMode
  turnLimit?: number
  clientRequestId?: string
}

export type MobileRoomCreateErrorCode =
  | 'invalid_request'
  | 'invalid_member_count'
  | 'unknown_bot'
  | 'ineligible_bot'
  | 'bot_offline'
  | 'duplicate_request'
  | 'unavailable'

export type MobileRoomCreateResult =
  | { ok: true; roomId: string; room?: MobileSyncedRoom }
  | { ok: false; status: 400 | 404 | 409 | 503; code: MobileRoomCreateErrorCode; message: string }

export function validateMobileRoomCreateInput(
  raw: unknown
):
  | { ok: true; command: MobileRoomCreateCommand }
  | { ok: false; code: 'invalid_request' | 'invalid_member_count'; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalid_request', message: 'JSON object expected' }
  }
  const body = raw as Record<string, unknown>

  let title: string | undefined
  if (body['title'] !== undefined) {
    if (typeof body['title'] !== 'string') {
      return { ok: false, code: 'invalid_request', message: 'Title must be a string' }
    }
    title = body['title'].trim()
    if ([...title].length > MOBILE_ROOM_TITLE_MAX_CHARS) {
      return {
        ok: false,
        code: 'invalid_request',
        message: `Title must be at most ${MOBILE_ROOM_TITLE_MAX_CHARS} characters`
      }
    }
  }

  let goal: string | undefined
  if (body['goal'] !== undefined) {
    if (typeof body['goal'] !== 'string') {
      return { ok: false, code: 'invalid_request', message: 'Goal must be a string' }
    }
    goal = body['goal'].trim()
    if ([...goal].length > MOBILE_ROOM_GOAL_MAX_CHARS) {
      return {
        ok: false,
        code: 'invalid_request',
        message: `Goal must be at most ${MOBILE_ROOM_GOAL_MAX_CHARS} characters`
      }
    }
  }

  const rawIds = body['memberIds']
  if (!Array.isArray(rawIds)) {
    return { ok: false, code: 'invalid_request', message: 'memberIds must be an array of bot IDs' }
  }
  if (rawIds.length < MOBILE_ROOM_MIN_MEMBERS || rawIds.length > MOBILE_ROOM_MAX_MEMBERS) {
    return {
      ok: false,
      code: 'invalid_member_count',
      message: `Choose ${MOBILE_ROOM_MIN_MEMBERS}–${MOBILE_ROOM_MAX_MEMBERS} members`
    }
  }
  const seen = new Set<string>()
  const memberIds: string[] = []
  for (const item of rawIds) {
    if (typeof item !== 'string') {
      return { ok: false, code: 'invalid_request', message: 'Each member ID must be a string' }
    }
    const id = item.trim()
    if (!id || id.length > 128 || id !== item) {
      return { ok: false, code: 'invalid_request', message: 'Invalid member bot ID' }
    }
    if (seen.has(id)) {
      return { ok: false, code: 'invalid_request', message: 'Duplicate member bot IDs are not allowed' }
    }
    seen.add(id)
    memberIds.push(id)
  }

  let mode: MobileRoomMode | undefined
  if (body['mode'] !== undefined) {
    if (body['mode'] !== 'auto' && body['mode'] !== 'manual') {
      return { ok: false, code: 'invalid_request', message: 'Mode must be "auto" or "manual"' }
    }
    mode = body['mode']
  }

  let turnLimit: number | undefined
  if (body['turnLimit'] !== undefined) {
    const value = body['turnLimit']
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < MOBILE_ROOM_MIN_TURN_LIMIT ||
      value > MOBILE_ROOM_MAX_TURN_LIMIT
    ) {
      return {
        ok: false,
        code: 'invalid_request',
        message: `Turn limit must be an integer between ${MOBILE_ROOM_MIN_TURN_LIMIT} and ${MOBILE_ROOM_MAX_TURN_LIMIT}`
      }
    }
    turnLimit = value
  }

  let clientRequestId: string | undefined
  if (body['clientRequestId'] !== undefined) {
    if (typeof body['clientRequestId'] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body['clientRequestId'])) {
      return { ok: false, code: 'invalid_request', message: 'Invalid client request ID' }
    }
    clientRequestId = body['clientRequestId']
  }

  return {
    ok: true,
    command: {
      ...(title !== undefined ? { title } : {}),
      ...(goal !== undefined ? { goal } : {}),
      memberIds,
      ...(mode !== undefined ? { mode } : {}),
      ...(turnLimit !== undefined ? { turnLimit } : {}),
      ...(clientRequestId !== undefined ? { clientRequestId } : {})
    }
  }
}

export type MobileSendResult =
  | { ok: true; messageId: string }
  | { ok: false; status: 400 | 404 | 409 | 503; message: string }

export interface MobileDecisionDecideCommand {
  deviceId?: string
  decisionId: string
  accountId: string
  approvalId?: string
  platformId?: MobilePlatformId
  optionId: string
  clientRequestId?: string
}

export type MobileDecisionDecideErrorCode =
  | 'invalid_request'
  | 'invalid_option'
  | 'unknown_decision'
  | 'already_resolved'
  | 'decision_expired'
  | 'duplicate_request'
  | 'unavailable'
  | 'failed'

export type MobileDecisionDecideResult =
  | {
      ok: true
      decisionId: string
      optionId: string
      status: 'resolved'
      alreadyResolved?: boolean
    }
  | {
      ok: false
      status: 400 | 401 | 404 | 409 | 410 | 503
      code: MobileDecisionDecideErrorCode
      message: string
    }

export function validateMobileDecisionDecideInput(
  raw: unknown
):
  | { ok: true; optionId: string; clientRequestId?: string }
  | { ok: false; code: 'invalid_request'; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalid_request', message: 'JSON object expected' }
  }
  const body = raw as Record<string, unknown>
  const optionId = body['optionId']
  if (typeof optionId !== 'string' || !optionId.trim() || optionId.length > 256 || optionId.trim() !== optionId) {
    return { ok: false, code: 'invalid_request', message: 'optionId must be a non-empty string' }
  }
  let clientRequestId: string | undefined
  if (body['clientRequestId'] !== undefined) {
    if (
      typeof body['clientRequestId'] !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(body['clientRequestId'])
    ) {
      return { ok: false, code: 'invalid_request', message: 'Invalid client request ID' }
    }
    clientRequestId = body['clientRequestId']
  }
  return { ok: true, optionId, ...(clientRequestId !== undefined ? { clientRequestId } : {}) }
}

export type MobileRelayCommand =
  | {
      kind: 'stopGeneration'
      botId: string
    }
  | {
      kind: 'newSession'
      botId: string
    }
  | {
      kind: 'stopRoom'
      roomId: string
    }
  | {
      kind: 'decideApproval'
      accountId: string
      platformId: MobilePlatformId
      approvalId: string
      decision: 'allow_once' | 'allow_session' | 'allow_always' | 'deny' | 'deny_always'
      scope?: string
      opensUrl?: string
    }

export interface PairingUriParts {
  version: number
  hosts: string[]
  port: number
  token: string
  key: string
  name: string
  fp: string
}

export function buildPairingUri(parts: PairingUriParts): string {
  const params = new URLSearchParams({
    v: String(parts.version),
    hosts: parts.hosts.join(','),
    port: String(parts.port),
    token: parts.token,
    key: parts.key,
    name: parts.name,
    fp: parts.fp
  })
  return `botark://pair?${params.toString()}`
}

export function parsePairingUri(raw: string): PairingUriParts | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'botark:' || u.host !== 'pair') return null
    const v = Number.parseInt(u.searchParams.get('v') || '1', 10)
    const hosts = (u.searchParams.get('hosts') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const port = Number.parseInt(u.searchParams.get('port') || '0', 10)
    const token = (u.searchParams.get('token') || '').trim()
    const key = (u.searchParams.get('key') || '').trim()
    const name = (u.searchParams.get('name') || 'BotArk Desktop').trim()
    const fp = (u.searchParams.get('fp') || '').trim()
    if (!hosts.length || !Number.isFinite(port) || port <= 0 || port > 65535 || !token || !key) {
      return null
    }
    return { version: v, hosts, port, token, key, name, fp }
  } catch {
    return null
  }
}
