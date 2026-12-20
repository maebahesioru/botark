import { belongsToSelectedSession } from './sessionEvents'
import {
  clearFailedMediaForAccount,
  createMobileSnapshotBuilder,
  isDesktopOnlyMobilePlatform,
  resolveMediaForMobile
} from './mobileSnapshotBuilder'
import { adapterRegistry } from '@adapters/registry'
import type { AdapterEvent, PlatformId } from '@adapters/types'
import { createId } from '@shared/id'
import {
  diffMobileSnapshots,
  MOBILE_ROOM_DEFAULT_TURN_LIMIT,
  validateMobileRoomCreateInput,
  type MobileDecisionDecideCommand,
  type MobileDecisionDecideResult,
  type MobileRoomCreateCommand,
  type MobileRoomCreateResult,
  type MobileRoomSendCommand,
  type MobileSendCommand,
  type MobileSendResult,
  type MobileSyncedApproval,
  type MobileSyncedDecision,
  type MobileSyncStateView,
  type MobileWorkspaceSnapshot,
  type MobileWorkspaceSnapshotUpdate
} from '@shared/mobileSync'
import { getBridge } from '@/lib/bridge'
import { isHumanRoomMessage, supportsCollabRooms } from '@/rooms/model'
import { addRoom, stopRoom, submitBrief, useRooms } from '@/rooms/roomStore'
import { useBotStore } from '@/store/botStore'
import {
  collectApprovalDecisions,
  createAdapterApprovalDecisionSource,
  createDecisionSourceRegistry,
  createDecisionTimestampTracker,
  findDecisionForCommand,
  toMobileDecisionDecideResult,
  toMobileSyncedApproval,
  toMobileSyncedDecision,
  type ApprovalDecisionTarget,
  type DecisionItem,
  type DecisionSource
} from '@/workspace/decisionsModel'

const SNAPSHOT_DEBOUNCE_MS = 750
const SNAPSHOT_MAX_WAIT_MS = 3_000
const MAX_RECENT_ROOM_CREATES = 256

let latestApprovals: Record<string, MobileSyncedApproval[]> = {}
let latestDecisions: DecisionItem[] = []
let latestSyncedDecisions: MobileSyncedDecision[] = []
const approvalTimestamps = createDecisionTimestampTracker()
const recentRoomCreates = new Map<string, { fingerprint: string; roomId: string }>()

export function selectMobileApprovalTargets(
  accounts: ReturnType<typeof useBotStore.getState>['accounts'],
  bots: ReturnType<typeof useBotStore.getState>['bots']
): ApprovalDecisionTarget[] {
  const targets: ApprovalDecisionTarget[] = []
  for (const account of Object.values(accounts)) {
    if (account.status === 'offline') continue
    const adapter = adapterRegistry.get(account.platformId)
    if (!adapter?.listApprovals || !adapter.decideApproval) continue
    const bot =
      bots.find((candidate) => candidate.activeAccountId === account.id) ??
      bots.find((candidate) => candidate.accountIds.includes(account.id))
    targets.push({
      accountId: account.id,
      platformId: account.platformId,
      ...(bot ? { botId: bot.id } : {})
    })
  }
  return targets.sort((a, b) => a.accountId.localeCompare(b.accountId))
}

function recomputeDecisions(extra: readonly DecisionItem[] = []): MobileSyncedDecision[] {
  const store = useBotStore.getState()
  const targets = selectMobileApprovalTargets(store.accounts, store.bots)
  const approvalDecisions = collectApprovalDecisions(latestApprovals, targets, Date.now(), approvalTimestamps)
  const byId = new Map<string, DecisionItem>()
  for (const item of [...approvalDecisions, ...extra]) {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  const nextDecisions = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const sameItems =
    nextDecisions.length === latestDecisions.length &&
    nextDecisions.every((item, index) => item === latestDecisions[index])
  if (sameItems) return latestSyncedDecisions
  const nextSynced = nextDecisions.map(toMobileSyncedDecision)
  const sameWire =
    nextSynced.length === latestSyncedDecisions.length &&
    nextSynced.every((item, index) => {
      const prev = latestSyncedDecisions[index]
      return (
        prev !== undefined &&
        prev.id === item.id &&
        prev.status === item.status &&
        prev.resolvedOptionId === item.resolvedOptionId &&
        prev.title === item.title &&
        prev.detail === item.detail &&
        prev.createdAt === item.createdAt &&
        prev.expiresAt === item.expiresAt &&
        prev.botId === item.botId &&
        prev.roomId === item.roomId &&
        prev.options.length === item.options.length &&
        prev.options.every((opt, i) => {
          const p = item.options[i]
          return (
            p?.id === opt.id &&
            p?.label === opt.label &&
            p?.style === opt.style &&
            p?.scope === opt.scope &&
            p?.decision === opt.decision &&
            p?.opensUrl === opt.opensUrl
          )
        })
      )
    })
  latestDecisions = nextDecisions
  if (!sameWire) latestSyncedDecisions = nextSynced
  return latestSyncedDecisions
}

function botIdForEvent(idOrAccount: string): string {
  const { bots } = useBotStore.getState()
  return bots.some((b) => b.id === idOrAccount)
    ? idOrAccount
    : bots.find((b) => b.accountIds.includes(idOrAccount) || b.activeAccountId === idOrAccount)?.id ?? idOrAccount
}

function queueCompanionMessage(command: MobileSendCommand): MobileSendResult {
  const store = useBotStore.getState()
  const existing = store.messages[command.botId]?.find((message) => message.id === command.clientMessageId)
  if (existing?.role === 'user') {
    const incoming = command.attachments ?? []
    const stored = existing.attachments ?? []
    const matches = stored.length === incoming.length && stored.every((attachment, index) => {
      const next = incoming[index]!
      const bytes = next.dataUrl.slice(next.dataUrl.indexOf(',') + 1)
      return attachment.name === next.name && attachment.mimeType === next.mimeType && attachment.dataBase64 === bytes
    })
    if (!matches) return { ok: false, status: 409, message: 'Message ID is already in use' }
  }
  return store.queueMobileMessage(command)
}

function queueCompanionRoomMessage(command: MobileRoomSendCommand): MobileSendResult {
  const room = useRooms.getState().rooms.find((r) => r.id === command.roomId)
  if (!room) return { ok: false, status: 404, message: 'Room no longer exists on the desktop' }
  const text = command.text.trim()
  if (!text) return { ok: false, status: 400, message: 'Message text is required' }
  const existing = room.messages.find((m) => m.id === command.clientMessageId)
  if (existing) {
    return isHumanRoomMessage(existing) && existing.text === text
      ? { ok: true, messageId: existing.id }
      : { ok: false, status: 409, message: 'Message ID is already in use' }
  }
  if (room.members.length === 0) {
    return { ok: false, status: 409, message: 'Room has no members on the desktop' }
  }
  void submitBrief(command.roomId, text, { author: 'User', messageId: command.clientMessageId })
  return { ok: true, messageId: command.clientMessageId }
}

function createCompanionRoom(
  command: MobileRoomCreateCommand,
  publishNow: () => MobileWorkspaceSnapshot
): MobileRoomCreateResult {
  const validated = validateMobileRoomCreateInput(command)
  if (!validated.ok) {
    return { ok: false, status: 400, code: validated.code, message: validated.message }
  }
  const {
    title = '',
    goal = '',
    memberIds,
    mode = 'auto',
    turnLimit = MOBILE_ROOM_DEFAULT_TURN_LIMIT,
    clientRequestId
  } = validated.command
  const fingerprint = JSON.stringify([title, goal, memberIds, mode, turnLimit])
  const requestKey = clientRequestId
    ? JSON.stringify([command.deviceId ?? '', clientRequestId])
    : undefined
  const previous = requestKey ? recentRoomCreates.get(requestKey) : undefined
  if (previous) {
    if (previous.fingerprint !== fingerprint) {
      return { ok: false, status: 409, code: 'duplicate_request', message: 'Request ID is already in use' }
    }
    if (useRooms.getState().rooms.some((r) => r.id === previous.roomId)) {
      return { ok: true, roomId: previous.roomId }
    }
    recentRoomCreates.delete(requestKey!)
  }

  const store = useBotStore.getState()
  const isConnected = (status?: string) =>
    status === 'online' || status === 'attention' || status === 'busy'
  for (const id of memberIds) {
    const bot = store.bots.find((b) => b.id === id)
    if (!bot) {
      return { ok: false, status: 404, code: 'unknown_bot', message: `Bot "${id}" was not found on the desktop` }
    }
    if (isDesktopOnlyMobilePlatform(bot.platformId) || !supportsCollabRooms(bot.platformId)) {
      return {
        ok: false,
        status: 400,
        code: 'ineligible_bot',
        message: `${bot.name || id} is not eligible for collaboration rooms`
      }
    }
    const storeStatus = store.accounts[bot.activeAccountId]?.status
    const adapterStatus = adapterRegistry.get(bot.platformId)?.getStatus(bot.activeAccountId)
    if (!isConnected(storeStatus) && !isConnected(adapterStatus)) {
      return {
        ok: false,
        status: 409,
        code: 'bot_offline',
        message: `${bot.name || id} is not connected on the desktop`
      }
    }
  }
  try {
    const room = addRoom(title, memberIds, mode, turnLimit)
    if (requestKey) {
      if (recentRoomCreates.size >= MAX_RECENT_ROOM_CREATES) {
        const oldest = recentRoomCreates.keys().next().value
        if (oldest !== undefined) recentRoomCreates.delete(oldest)
      }
      recentRoomCreates.set(requestKey, { fingerprint, roomId: room.id })
    }
    if (goal) {
      const messageId = clientRequestId ? `${clientRequestId.slice(0, 120)}_brief` : createId('mobile_room')
      void submitBrief(room.id, goal, { author: 'User', messageId })
    }
    const snapshot = publishNow()
    const synced = snapshot.rooms?.find((r) => r.id === room.id)
    return { ok: true, roomId: room.id, ...(synced ? { room: synced } : {}) }
  } catch (error) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_request',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

export interface MobileSyncBridgeOptions {
  decisionSources?: readonly DecisionSource[]
}

/**
 * Connects BotArk Desktop's renderer store & adapters to the local zero-server
 * MobileSyncServer running in the Electron main process.
 */
export function startMobileSyncBridge(options: MobileSyncBridgeOptions = {}): () => void {
  const mobileSync = getBridge()?.mobileSync
  if (!mobileSync) return () => undefined

  const buildSnapshot = createMobileSnapshotBuilder()
  const syncEpoch = createId('msync')
  let syncRevision = 0
  let lastSyncedSnapshot: MobileWorkspaceSnapshot | undefined
  let status: MobileSyncStateView | undefined
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstChangeAt = 0
  const hasClients = () => !disposed && Boolean(status?.running && status.devices.some((d) => d.connected))
  const cancelSnapshotPush = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const sendFullSnapshot = (
    snapshot: MobileWorkspaceSnapshot,
    meta?: { snapshotRequestId: string; publishSnapshot: boolean }
  ) => {
    syncRevision++
    lastSyncedSnapshot = snapshot
    const payload: MobileWorkspaceSnapshotUpdate = {
      ...snapshot,
      syncEpoch,
      syncRevision,
      ...(meta ?? {})
    }
    mobileSync.pushSnapshot(payload)
  }

  const pushWorkspaceSnapshot = (): MobileWorkspaceSnapshot => {
    const syncedDecisions = recomputeDecisions()
    const next = buildSnapshot(scheduleSnapshotPush, latestApprovals, syncedDecisions)
    if (!lastSyncedSnapshot || !mobileSync.pushSnapshotPatch) {
      sendFullSnapshot(next)
      return next
    }
    const patch = diffMobileSnapshots(lastSyncedSnapshot, next, syncEpoch, syncRevision, syncRevision + 1)
    if (!patch) return next
    syncRevision++
    lastSyncedSnapshot = next
    mobileSync.pushSnapshotPatch(patch)
    return next
  }

  const scheduleSnapshotPush = () => {
    if (!hasClients()) return
    if (timer) clearTimeout(timer)
    else firstChangeAt = Date.now()
    const delay = Math.min(SNAPSHOT_DEBOUNCE_MS, Math.max(0, firstChangeAt + SNAPSHOT_MAX_WAIT_MS - Date.now()))
    timer = setTimeout(() => {
      timer = null
      if (hasClients()) pushWorkspaceSnapshot()
    }, delay)
  }

  const publishApprovals = (accountId: string, pending: readonly MobileSyncedApproval[]) => {
    const now = Date.now()
    const store = useBotStore.getState()
    const platformId = store.accounts[accountId]?.platformId ?? 'meta-muse'
    const enriched = pending.map((approval) =>
      toMobileSyncedApproval(approval, approvalTimestamps.resolve(`${platformId}:${accountId}:${approval.id}`, approval, now))
    )
    latestApprovals = { ...latestApprovals, [accountId]: enriched }
    const syncedDecisions = recomputeDecisions()
    if (!hasClients()) return
    mobileSync.pushEvent({ type: 'approvals', accountId, pending: enriched })
    mobileSync.pushEvent({ type: 'decisions', decisions: syncedDecisions })
    scheduleSnapshotPush()
  }

  const refreshAccountApprovals = async (
    accountId: string,
    platformId: PlatformId,
    decidedApprovalId?: string
  ): Promise<void> => {
    const adapter = adapterRegistry.get(platformId)
    const current = latestApprovals[accountId]
    try {
      const refreshed = await adapter?.listApprovals?.(accountId)
      // A live update may have arrived while the refresh was in flight.
      if (latestApprovals[accountId] !== current) return
      publishApprovals(
        accountId,
        refreshed ?? (decidedApprovalId ? (current ?? []).filter((a) => a.id !== decidedApprovalId) : current ?? [])
      )
    } catch {
      if (decidedApprovalId && current) {
        publishApprovals(accountId, current.filter((a) => a.id !== decidedApprovalId))
      }
    }
  }

  const decisionRegistry = createDecisionSourceRegistry([
    createAdapterApprovalDecisionSource((platformId) => adapterRegistry.get(platformId)),
    ...(options.decisionSources ?? [])
  ])

  const handleDecideDecisionCommand = async (
    command: MobileDecisionDecideCommand
  ): Promise<MobileDecisionDecideResult> => {
    recomputeDecisions()
    let item = findDecisionForCommand(latestDecisions, command)
    if (!item) {
      const listed = await decisionRegistry.list()
      item = findDecisionForCommand(listed, command)
    }
    if (!item) {
      return { ok: false, status: 404, code: 'unknown_decision', message: 'Decision not found on the desktop' }
    }
    const outcome = await decisionRegistry.decide(item, command.optionId)
    if ((outcome.ok || outcome.code === 'already_resolved') && item.approvalId) {
      await refreshAccountApprovals(item.accountId, item.platformId, item.approvalId)
    } else if (outcome.ok) {
      const syncedDecisions = recomputeDecisions()
      if (hasClients()) mobileSync.pushEvent({ type: 'decisions', decisions: syncedDecisions })
      scheduleSnapshotPush()
    }
    return toMobileDecisionDecideResult(item.id, outcome)
  }

  const refreshApprovalTargets = () => {
    const store = useBotStore.getState()
    for (const target of selectMobileApprovalTargets(store.accounts, store.bots)) {
      void refreshAccountApprovals(target.accountId, target.platformId)
    }
  }

  // Push whenever bots, groups, accounts, or messages change
  const unsubStore = useBotStore.subscribe((state, prev) => {
    if (
      state.bots !== prev.bots ||
      state.groups !== prev.groups ||
      state.accounts !== prev.accounts ||
      state.messages !== prev.messages ||
      state.collapsedGroups !== prev.collapsedGroups ||
      state.selectedBotId !== prev.selectedBotId
    ) {
      scheduleSnapshotPush()
    }
  })

  // Push when collaboration rooms, live speaker turns, streaming replies, or room errors change
  const unsubRooms = useRooms.subscribe((state, prev) => {
    if (
      state.rooms !== prev.rooms ||
      state.speakers !== prev.speakers ||
      state.liveReplies !== prev.liveReplies ||
      state.turnProgress !== prev.turnProgress ||
      state.errors !== prev.errors
    ) {
      scheduleSnapshotPush()
    }
  })

  // Forward real-time streaming deltas, typing, status, and approvals immediately
  const handleAdapterEvent = (platformId: PlatformId, event: AdapterEvent) => {
    if (isDesktopOnlyMobilePlatform(platformId)) return
    const store = useBotStore.getState()
    const accountId = event.type === 'message' ? event.message.accountId : event.accountId
    const account = store.accounts[accountId]
    if (account && account.platformId !== platformId) return
    if (!belongsToSelectedSession(event, store.bots)) return
    if (
      (event.type === 'status' && event.status === 'online') ||
      (event.type === 'login' && event.signedIn)
    ) {
      clearFailedMediaForAccount(event.accountId)
    }
    if (!hasClients() && event.type !== 'approvals') return
    switch (event.type) {
      case 'message_delta':
        mobileSync.pushEvent({
          type: 'message_delta',
          botId: botIdForEvent(event.conversationId),
          accountId: event.accountId,
          messageId: event.messageId,
          text: event.text,
          tools: event.tools,
          media: resolveMediaForMobile(event.accountId, event.media, undefined, scheduleSnapshotPush)
        })
        break
      case 'message':
        mobileSync.pushEvent({
          type: 'message',
          botId: botIdForEvent(event.message.conversationId),
          message: {
            id: event.message.id,
            botId: botIdForEvent(event.message.conversationId),
            accountId: event.message.accountId,
            role: 'bot',
            text: event.message.text,
            createdAt: event.message.createdAt,
            tools: event.message.tools,
            media: resolveMediaForMobile(
              event.message.accountId,
              event.message.media,
              undefined,
              scheduleSnapshotPush
            )
          }
        })
        break
      case 'typing':
        mobileSync.pushEvent({
          type: 'typing',
          botId: botIdForEvent(event.conversationId),
          isTyping: event.isTyping
        })
        break
      case 'status':
        mobileSync.pushEvent({
          type: 'status',
          accountId: event.accountId,
          status: event.status,
          detail: event.detail
        })
        break
      case 'approvals':
        publishApprovals(event.accountId, event.pending)
        break
    }
  }

  const adapterUnsubs = adapterRegistry.list().map((adapter) =>
    adapter.subscribe((event) => handleAdapterEvent(adapter.id, event))
  )

  const unsubscribeSend = mobileSync.onSendCommand(queueCompanionMessage)
  const unsubscribeRoomSend = mobileSync.onSendRoomCommand?.(queueCompanionRoomMessage)
  const unsubscribeRoomCreate = mobileSync.onCreateRoomCommand?.((command) =>
    createCompanionRoom(command, () => {
      cancelSnapshotPush()
      return pushWorkspaceSnapshot()
    })
  )
  const unsubscribeDecisionDecide = mobileSync.onDecideDecisionCommand?.(handleDecideDecisionCommand)

  // Execute the remaining commands sent from paired devices.
  const unsubCommands = mobileSync.onCommand((cmd) => {
    const store = useBotStore.getState()
    if (cmd.kind === 'stopGeneration') {
      void store.cancelGeneration(cmd.botId)
    } else if (cmd.kind === 'stopRoom') {
      stopRoom(cmd.roomId)
      scheduleSnapshotPush()
    } else if (cmd.kind === 'newSession') {
      const bot = store.bots.find((b) => b.id === cmd.botId)
      if (!bot) return
      if (bot.platformId === 'meta-muse') void store.startNewMuseSession(bot.id)
      else if (bot.platformId === 'hermes') void store.startNewHermesSession(bot.id)
      else if (bot.platformId === 'antigravity') store.startNewAntigravitySession(bot.id)
      else if (bot.platformId === 'grok' && bot.activeAccountId && bot.selectedAgentId) {
        void getBridge()
          ?.grok?.rpc({
            accountId: bot.activeAccountId,
            op: 'call',
            method: 'StartFreshGrokBotConversation',
            params: { agent_id: bot.selectedAgentId }
          })
          .then(() => store.setSelectedAgent(bot.id, bot.selectedAgentId!))
          .catch(() => undefined)
      }
    } else if (cmd.kind === 'decideApproval') {
      const adapter = adapterRegistry.get(cmd.platformId)
      if (adapter?.decideApproval) {
        void adapter
          .decideApproval(cmd.accountId, cmd.approvalId, cmd.decision, {
            ...(cmd.scope ? { scope: cmd.scope } : {}),
            ...(cmd.opensUrl ? { opensUrl: cmd.opensUrl } : {})
          })
          .then(() => refreshAccountApprovals(cmd.accountId, cmd.platformId, cmd.approvalId))
          .catch(() => {
            const current = latestApprovals[cmd.accountId]
            if (current) publishApprovals(cmd.accountId, current)
          })
      }
    }
  })

  const unsubState = mobileSync.onStateChanged((st) => {
    const wasRunning = status?.running
    status = st
    if (wasRunning === false && st.running) lastSyncedSnapshot = undefined
    if (!hasClients()) cancelSnapshotPush()
    if (st.snapshotRequestId) {
      // A pending store update can share the same snapshot as the explicit request.
      const publishSnapshot = timer !== null
      cancelSnapshotPush()
      sendFullSnapshot(buildSnapshot(scheduleSnapshotPush, latestApprovals, recomputeDecisions()), {
        snapshotRequestId: st.snapshotRequestId,
        publishSnapshot
      })
      if (hasClients()) refreshApprovalTargets()
    }
  })
  void mobileSync.getState().then((st) => {
    if (disposed || status) return
    status = st
    if (hasClients()) refreshApprovalTargets()
    scheduleSnapshotPush()
  }).catch(() => undefined)

  return () => {
    disposed = true
    cancelSnapshotPush()
    unsubStore()
    unsubRooms()
    unsubscribeSend()
    unsubscribeRoomSend?.()
    unsubscribeRoomCreate?.()
    unsubscribeDecisionDecide?.()
    unsubCommands()
    unsubState()
    for (const u of adapterUnsubs) u()
  }
}
