import type { MuseApproval, PlatformId } from '@adapters/types'
import type { DisplayLocale } from '@shared/displayLocale'
import { isHumanRoomMessage, normalizeMentionName, stripFinalPrefix, type CollabRoom, type RoomMessage } from '@/rooms/model'
import { hasLostAttachments } from '@/store/delivery'
import { isReplyStalled } from '@/store/replyWatchdog'
import type { Bot, BotAccount, BotActivity, ChatMediaPart, ChatMessage, ChatToolCall } from '@/types'
import { isTerminalApprovalStatus, stripMarkdownForPreview } from './canvasModel'
import { isQuotaExhaustedError, type AccountQuotaSummary } from './quotaOverview'
import { isRoomFinalDeliverable } from './roomTasks'

export type LiveRunWaitingOn = 'approval' | 'quota' | 'failed' | 'stalled' | 'retrying' | 'running'

export interface LiveRunToolSummary {
  name: string
  status: ChatToolCall['status']
}

interface LiveRunBase {
  id: string
  platformId: PlatformId
  accountId: string
  accountLabel: string
  title: string
  /** Epoch ms when this turn/round started, when a transcript timestamp exists. */
  startedAt?: number
  /** True when `startedAt` is inferred (handoff/first chunk) or unavailable. */
  timingApproximate: boolean
  summary?: string
  tool?: LiveRunToolSummary
  waitingOn: LiveRunWaitingOn
  waitingDetail?: string
  isRunning: boolean
  canStop: boolean
  canRetry: boolean
}

export type LiveRunItem =
  | (LiveRunBase & {
      kind: 'bot'
      botId: string
      roomId?: never
      sessionId?: string
      speakerBotId?: never
      speakerName?: never
      progress?: never
      retryMessageId?: string
    })
  | (LiveRunBase & {
      kind: 'room'
      roomId: string
      botId?: string
      sessionId?: string
      speakerBotId?: string
      speakerName?: string
      progress?: { current: number; total: number }
      retryMessageId?: never
    })

export interface LiveRunApprovalEntry {
  accountId: string
  approval: Pick<MuseApproval, 'id' | 'status' | 'title'> & { detail?: string; reason?: string }
}

export interface CollectLiveRunsInput {
  bots: readonly Bot[]
  accounts: Record<string, BotAccount>
  messages: Record<string, ChatMessage[]>
  typing: Record<string, boolean>
  activity: Record<string, BotActivity>
  rooms: readonly CollabRoom[]
  speakers: Record<string, string | undefined>
  turnProgress: Record<string, { turn: number; limit: number } | undefined>
  liveReplies: Record<string, RoomMessage | undefined>
  roomErrors?: Record<string, string | undefined>
  chatActionErrors?: Record<string, string | undefined>
  approvals?: readonly LiveRunApprovalEntry[]
  quotas?: Readonly<Record<string, AccountQuotaSummary | undefined>>
  /** Optional clock + watchdog signals for stall detection. */
  now?: number
  lastReplyEventAt?: Readonly<Record<string, number | undefined>>
  stalledBotIds?: readonly string[]
}

const DIRECT_SCAN_LIMIT = 30
const SUMMARY_MAX_LENGTH = 120
/** Kept in sync with `markStalledReply` in `store/replyWatchdog.ts`. */
const REPLY_STALLED_TEXT = '很久没有收到回复，已停止等待；可以刷新会话或再发一次'

export const LIVE_RUN_WAITING_PRIORITY: Record<LiveRunWaitingOn, number> = {
  approval: 0,
  quota: 1,
  failed: 2,
  stalled: 3,
  retrying: 4,
  running: 5
}

const NO_MESSAGES: ChatMessage[] = []

function truncateSummary(text: string, maxLength = SUMMARY_MAX_LENGTH): string | undefined {
  const cleaned = stripMarkdownForPreview(text)
  if (!cleaned) return undefined
  if (cleaned.length <= maxLength) return cleaned
  return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`
}

function mediaFallback(media: readonly ChatMediaPart[] | undefined): string | undefined {
  const first = media?.[0]
  if (!first) return undefined
  const name = first.name?.trim() || first.path.split(/[\\/]/).filter(Boolean).at(-1) || first.kind
  return media!.length > 1 ? `${name} (+${media!.length - 1})` : name
}

function accountDisplayLabel(account: BotAccount | undefined, accountId: string): string {
  if (!account) return accountId
  return account.label?.trim() || account.displayName?.trim() || account.handle?.trim() || accountId
}

function matchesBotScope(message: ChatMessage, bot: Bot): boolean {
  if (message.accountId !== bot.activeAccountId) return false
  if (bot.selectedAgentId && message.agentId && message.agentId !== bot.selectedAgentId) return false
  return true
}

function isSupersededFailure(recent: readonly ChatMessage[], index: number, bot: Bot): boolean {
  for (let i = index + 1; i < recent.length; i++) {
    const newer = recent[i]!
    if (!matchesBotScope(newer, bot)) continue
    if (newer.role === 'bot') return true
    if (newer.delivery === 'sent' || newer.delivery === 'accepted') return true
  }
  return false
}

interface BotTurnAnalysis {
  latestUser?: ChatMessage
  latestFailure?: ChatMessage
  tool?: LiveRunToolSummary
  streamingPreview?: string
  hasReplyInTurn: boolean
  startedAt?: number
  timingApproximate: boolean
}

interface CachedBotTurn extends BotTurnAnalysis {
  botId: string
  accountId: string
  agentId: string | undefined
}

const botTurnCache = new WeakMap<ChatMessage[], CachedBotTurn>()

function analyzeBotTranscript(bot: Bot, chatMessages: ChatMessage[]): BotTurnAnalysis {
  const cached = botTurnCache.get(chatMessages)
  if (
    cached &&
    cached.botId === bot.id &&
    cached.accountId === bot.activeAccountId &&
    cached.agentId === bot.selectedAgentId
  ) {
    return cached
  }

  const start = Math.max(0, chatMessages.length - DIRECT_SCAN_LIMIT)
  let latestUser: ChatMessage | undefined
  let latestUserIndex = -1
  let latestFailure: ChatMessage | undefined
  for (let i = chatMessages.length - 1; i >= start; i--) {
    const message = chatMessages[i]!
    if (!matchesBotScope(message, bot) || message.role !== 'user') continue
    if (!latestUser) {
      latestUser = message
      latestUserIndex = i
    }
    if (
      !latestFailure &&
      i === latestUserIndex &&
      (message.delivery === 'failed' || message.delivery === 'no-reply') &&
      !isSupersededFailure(chatMessages, i, bot)
    ) {
      latestFailure = message
    }
  }

  let tool: LiveRunToolSummary | undefined
  let streamingPreview: string | undefined
  let hasReplyInTurn = false
  let firstReplyAt: number | undefined
  for (let i = chatMessages.length - 1; i > latestUserIndex; i--) {
    const message = chatMessages[i]!
    if (!matchesBotScope(message, bot) || message.role !== 'bot') continue
    hasReplyInTurn = true
    if (firstReplyAt === undefined || message.createdAt < firstReplyAt) firstReplyAt = message.createdAt
    if (!streamingPreview) {
      streamingPreview = truncateSummary(stripFinalPrefix(message.text)) ?? mediaFallback(message.media)
    }
    if (!tool && message.tools?.length) {
      const running = [...message.tools].reverse().find((candidate) => candidate.status === 'running')
      const chosen = running ?? message.tools[message.tools.length - 1]!
      tool = { name: chosen.name, status: chosen.status }
    }
  }

  let startedAt: number | undefined
  let timingApproximate = true
  if (latestUser && Number.isFinite(latestUser.createdAt) && latestUser.createdAt > 0) {
    startedAt = latestUser.createdAt
    timingApproximate = false
  } else if (firstReplyAt !== undefined && Number.isFinite(firstReplyAt) && firstReplyAt > 0) {
    startedAt = firstReplyAt
    timingApproximate = true
  }

  const result: CachedBotTurn = {
    botId: bot.id,
    accountId: bot.activeAccountId,
    agentId: bot.selectedAgentId,
    ...(latestUser ? { latestUser } : {}),
    ...(latestFailure ? { latestFailure } : {}),
    ...(tool ? { tool } : {}),
    ...(streamingPreview ? { streamingPreview } : {}),
    hasReplyInTurn,
    ...(startedAt !== undefined ? { startedAt } : {}),
    timingApproximate
  }
  botTurnCache.set(chatMessages, result)
  return result
}

function buildPendingApprovalIndex(
  approvals: readonly LiveRunApprovalEntry[] | undefined
): Map<string, LiveRunApprovalEntry> {
  const byAccount = new Map<string, LiveRunApprovalEntry>()
  for (const entry of approvals ?? []) {
    if (isTerminalApprovalStatus(entry.approval.status)) continue
    if (!byAccount.has(entry.accountId)) byAccount.set(entry.accountId, entry)
  }
  return byAccount
}

function isBotReplyStalled(
  botId: string,
  input: CollectLiveRunsInput,
  analysis: BotTurnAnalysis,
  activeFailure: ChatMessage | undefined,
  busy: boolean,
  stalledSet: ReadonlySet<string>
): boolean {
  if (stalledSet.has(botId)) return true
  if (activeFailure?.delivery === 'no-reply' && activeFailure.error === REPLY_STALLED_TEXT) {
    return true
  }
  if (input.now === undefined || analysis.hasReplyInTurn) return false
  const lastEvent = input.lastReplyEventAt?.[botId] ?? analysis.startedAt
  if (lastEvent === undefined || lastEvent <= 0) return false
  return isReplyStalled(lastEvent, input.now, busy)
}

function buildBotRun(
  bot: Bot,
  input: CollectLiveRunsInput,
  pendingApprovals: ReadonlyMap<string, LiveRunApprovalEntry>,
  stalledSet: ReadonlySet<string>
): LiveRunItem | undefined {
  const accountId = bot.activeAccountId
  const account = input.accounts[accountId]
  const typing = input.typing[bot.id] === true
  const activity = input.activity[accountId]
  const busy = Boolean(activity?.busy)
  const analysis = analyzeBotTranscript(bot, input.messages[bot.id] ?? NO_MESSAGES)
  const failure = analysis.latestFailure
  const chatError = input.chatActionErrors?.[bot.id]?.trim()
  const approval = pendingApprovals.get(accountId)
  const hasActiveTurn = typing || busy
  const awaitingApproval = Boolean((hasActiveTurn || !failure) && (approval || account?.status === 'attention'))
  const isRunning = hasActiveTurn || awaitingApproval
  const activeFailure = isRunning ? undefined : failure

  if (!isRunning && !activeFailure) return undefined

  const quota = input.quotas?.[accountId]
  const quotaExhausted =
    quota?.status === 'exhausted' ||
    isQuotaExhaustedError(activeFailure?.error) ||
    isQuotaExhaustedError(account?.statusDetail) ||
    isQuotaExhaustedError(chatError)
  const stalled = isBotReplyStalled(bot.id, input, analysis, activeFailure, busy, stalledSet)
  const reconnecting = Boolean(
    hasActiveTurn &&
      (account?.status === 'error' || account?.pending === true || account?.status === 'offline')
  )

  let waitingOn: LiveRunWaitingOn = 'running'
  let waitingDetail: string | undefined
  if (awaitingApproval) {
    waitingOn = 'approval'
    waitingDetail = approval?.approval.detail || approval?.approval.reason || approval?.approval.title || account?.statusDetail
  } else if (quotaExhausted && (isRunning || activeFailure)) {
    waitingOn = 'quota'
    waitingDetail = activeFailure?.error || account?.statusDetail
  } else if (stalled) {
    waitingOn = 'stalled'
    waitingDetail = activeFailure?.error
  } else if (activeFailure) {
    waitingOn = 'failed'
    waitingDetail = activeFailure.error
  } else if (reconnecting) {
    waitingOn = 'retrying'
    waitingDetail = account?.statusDetail
  } else if (chatError) {
    waitingDetail = chatError
  }

  const emoji = activity?.emoji ? `${activity.emoji} ` : ''
  const activityText = activity?.text?.trim()
  const toolLabel = analysis.tool
    ? analysis.tool.status === 'running'
      ? `${analysis.tool.name}…`
      : analysis.tool.name
    : undefined
  const summary =
    (activityText ? `${emoji}${activityText}` : undefined) ??
    analysis.streamingPreview ??
    toolLabel ??
    (analysis.latestUser ? truncateSummary(analysis.latestUser.text) : undefined)

  const canRetry = Boolean(
    !isRunning &&
      activeFailure &&
      activeFailure.accountId === bot.activeAccountId &&
      !hasLostAttachments(activeFailure)
  )

  return {
    id: `bot:${bot.id}`,
    kind: 'bot',
    botId: bot.id,
    ...(bot.activeSessionId ? { sessionId: bot.activeSessionId } : {}),
    platformId: bot.platformId,
    accountId,
    accountLabel: accountDisplayLabel(account, accountId),
    title: bot.name,
    ...(analysis.startedAt !== undefined ? { startedAt: analysis.startedAt } : {}),
    timingApproximate: analysis.timingApproximate,
    ...(summary ? { summary } : {}),
    ...(analysis.tool ? { tool: analysis.tool } : {}),
    waitingOn,
    ...(waitingDetail ? { waitingDetail } : {}),
    isRunning,
    canStop: isRunning,
    canRetry,
    ...(canRetry && activeFailure ? { retryMessageId: activeFailure.id } : {})
  }
}

interface CachedRoomRunMeta {
  messages: CollabRoom['messages']
  members: CollabRoom['members']
  title: string
  createdAt: number | undefined
  startedAt?: number
  timingApproximate: boolean
  briefPreview?: string
  hasUnresolvedNotice: boolean
  latestNoticeText?: string
  roomErrorResolved: boolean
}

const NON_TURN_ROOM_ERROR_RE = /^Slack\s*(?:同步失败|sync failed)\s*[：:]/i

const roomRunMetaCache = new WeakMap<CollabRoom, CachedRoomRunMeta>()

function analyzeRoomMeta(room: CollabRoom): CachedRoomRunMeta {
  const cached = roomRunMetaCache.get(room)
  if (
    cached &&
    cached.messages === room.messages &&
    cached.members === room.members &&
    cached.title === room.title &&
    cached.createdAt === room.createdAt
  ) {
    return cached
  }
  const lastHumanIndex = room.messages.findLastIndex(isHumanRoomMessage)
  const lastHuman = lastHumanIndex >= 0 ? room.messages[lastHumanIndex] : undefined
  const latestMessage = room.messages.at(-1)
  const hasBotReplyAfterHuman =
    lastHumanIndex >= 0 &&
    room.messages.slice(lastHumanIndex + 1).some((message) => Boolean(message.authorBotId) && !message.notice)

  let startedAt: number | undefined
  let timingApproximate = true
  if (lastHuman?.createdAt && !hasBotReplyAfterHuman) {
    startedAt = lastHuman.createdAt
    timingApproximate = false
  } else if (latestMessage?.createdAt) {
    startedAt = latestMessage.createdAt
    timingApproximate = true
  } else if (room.createdAt) {
    startedAt = room.createdAt
    timingApproximate = true
  }

  const noticeIndex = room.messages.findLastIndex((message) => message.notice === true)
  const latestNotice = noticeIndex >= 0 ? room.messages[noticeIndex] : undefined
  const resolvedLater = latestNotice
    ? room.messages
        .slice(noticeIndex + 1)
        .some((message) => isHumanRoomMessage(message) || isRoomFinalDeliverable(room, message))
    : false
  const endsWithFinal = Boolean(latestMessage && isRoomFinalDeliverable(room, latestMessage))
  const briefText = lastHuman?.text.trim() || room.brief.trim()

  const meta: CachedRoomRunMeta = {
    messages: room.messages,
    members: room.members,
    title: room.title,
    createdAt: room.createdAt,
    ...(startedAt !== undefined ? { startedAt } : {}),
    timingApproximate,
    ...(briefText ? { briefPreview: truncateSummary(briefText) } : {}),
    hasUnresolvedNotice: Boolean(latestNotice && !resolvedLater),
    ...(latestNotice ? { latestNoticeText: latestNotice.text } : {}),
    roomErrorResolved: latestNotice ? resolvedLater : endsWithFinal
  }
  roomRunMetaCache.set(room, meta)
  return meta
}

const roomProgressCache = new WeakMap<CollabRoom, { current: number; total: number }>()

function stableRoomProgress(
  room: CollabRoom,
  progress: { turn: number; limit: number } | undefined
): { current: number; total: number } | undefined {
  if (!progress) return undefined
  const cached = roomProgressCache.get(room)
  if (cached && cached.current === progress.turn && cached.total === progress.limit) return cached
  const next = { current: progress.turn, total: progress.limit }
  roomProgressCache.set(room, next)
  return next
}

function buildRoomRun(
  room: CollabRoom,
  input: CollectLiveRunsInput,
  pendingApprovals: ReadonlyMap<string, LiveRunApprovalEntry>
): LiveRunItem | undefined {
  const speaker = input.speakers[room.id]?.trim()
  const liveReply = input.liveReplies[room.id]
  const rawRoomError = input.roomErrors?.[room.id]?.trim()
  const meta = analyzeRoomMeta(room)
  const roomError =
    rawRoomError && !NON_TURN_ROOM_ERROR_RE.test(rawRoomError) && !meta.roomErrorResolved
      ? rawRoomError
      : undefined
  const isRunning = Boolean(speaker)
  const hasFailure = Boolean(!isRunning && (roomError || meta.hasUnresolvedNotice))
  if (!isRunning && !hasFailure) return undefined

  const member =
    (speaker
      ? room.members.find((candidate) => candidate.name === speaker) ??
        room.members.find((candidate) => normalizeMentionName(candidate.name) === normalizeMentionName(speaker))
      : undefined) ??
    (liveReply?.authorBotId ? room.members.find((candidate) => candidate.botId === liveReply.authorBotId) : undefined) ??
    room.members[0]

  const platformId = member?.platform ?? 'meta-muse'
  const accountId = member?.accountId ?? ''
  const account = accountId ? input.accounts[accountId] : undefined
  const approval = accountId ? pendingApprovals.get(accountId) : undefined
  const quota = accountId ? input.quotas?.[accountId] : undefined
  const errorDetail = hasFailure ? (roomError || (meta.hasUnresolvedNotice ? meta.latestNoticeText : undefined)) : undefined

  let waitingOn: LiveRunWaitingOn = 'running'
  let waitingDetail: string | undefined
  if (isRunning && (approval || account?.status === 'attention')) {
    waitingOn = 'approval'
    waitingDetail = approval?.approval.detail || approval?.approval.reason || approval?.approval.title || account?.statusDetail
  } else if (
    quota?.status === 'exhausted' ||
    isQuotaExhaustedError(errorDetail) ||
    isQuotaExhaustedError(account?.statusDetail)
  ) {
    waitingOn = 'quota'
    waitingDetail = errorDetail || account?.statusDetail
  } else if (hasFailure) {
    waitingOn = 'failed'
    waitingDetail = errorDetail
  } else if (isRunning && (account?.status === 'error' || account?.pending || account?.status === 'offline')) {
    waitingOn = 'retrying'
    waitingDetail = account?.statusDetail
  }

  const livePreview = liveReply
    ? truncateSummary(stripFinalPrefix(liveReply.text)) ?? mediaFallback(liveReply.media)
    : undefined
  const summary = livePreview ?? errorDetail ?? meta.briefPreview
  const rawProgress = input.turnProgress[room.id]
  const progress = stableRoomProgress(room, rawProgress)
  const canRetry = Boolean(hasFailure && (room.brief.trim() || room.messages.some(isHumanRoomMessage)))

  return {
    id: `room:${room.id}`,
    kind: 'room',
    roomId: room.id,
    ...(member ? { botId: member.botId, speakerBotId: member.botId } : {}),
    ...(member?.sessionId ? { sessionId: member.sessionId } : {}),
    platformId,
    accountId,
    accountLabel: accountDisplayLabel(account, accountId),
    title: room.title,
    ...(speaker ? { speakerName: speaker } : {}),
    ...(meta.startedAt !== undefined ? { startedAt: meta.startedAt } : {}),
    timingApproximate: isRunning && Boolean(rawProgress && rawProgress.turn > 1) ? true : meta.timingApproximate,
    ...(summary ? { summary } : {}),
    waitingOn,
    ...(waitingDetail ? { waitingDetail } : {}),
    ...(progress ? { progress } : {}),
    isRunning,
    canStop: isRunning,
    canRetry
  }
}

export function compareLiveRuns(a: LiveRunItem, b: LiveRunItem): number {
  const priority = LIVE_RUN_WAITING_PRIORITY[a.waitingOn] - LIVE_RUN_WAITING_PRIORITY[b.waitingOn]
  if (priority !== 0) return priority
  const aStart = a.startedAt ?? Number.POSITIVE_INFINITY
  const bStart = b.startedAt ?? Number.POSITIVE_INFINITY
  if (aStart !== bStart) return aStart - bStart
  return a.id.localeCompare(b.id)
}

/**
 * Derive active 1:1 bot turns and collaboration room turns (plus unresolved
 * failed/stalled turns so Retry remains reachable) with WeakMap-backed
 * transcript caching so sibling streaming deltas do not rescan idle chats.
 */
export function collectLiveRuns(input: CollectLiveRunsInput): LiveRunItem[] {
  const pendingApprovals = buildPendingApprovalIndex(input.approvals)
  const stalledSet = new Set(input.stalledBotIds ?? [])
  const runs: LiveRunItem[] = []

  for (const bot of input.bots) {
    const run = buildBotRun(bot, input, pendingApprovals, stalledSet)
    if (run) runs.push(run)
  }
  for (const room of input.rooms) {
    const run = buildRoomRun(room, input, pendingApprovals)
    if (run) runs.push(run)
  }

  runs.sort(compareLiveRuns)
  return runs
}

export function getRunElapsedMs(startedAt: number | undefined, now: number): number | undefined {
  if (startedAt === undefined || !Number.isFinite(startedAt) || startedAt <= 0) return undefined
  return Math.max(0, now - startedAt)
}

/** Compact elapsed label (`~` prefix when the start time is inferred rather than exact). */
export function formatRunElapsed(
  startedAt: number | undefined,
  now: number,
  locale: DisplayLocale,
  approximate = false
): string | undefined {
  const elapsed = getRunElapsedMs(startedAt, now)
  if (elapsed === undefined) return undefined
  const prefix = approximate ? '~' : ''
  const seconds = Math.floor(elapsed / 1000)
  if (seconds < 60) {
    return locale === 'zh'
      ? `${prefix}${seconds} 秒`
      : locale === 'ja'
        ? `${prefix}${seconds}秒`
        : locale === 'es' || locale === 'ca'
          ? `${prefix}${seconds} s`
          : locale === 'ko'
            ? `${prefix}${seconds}초`
            : `${prefix}${seconds}s`
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return locale === 'zh'
      ? `${prefix}${minutes} 分钟`
      : locale === 'ja'
        ? `${prefix}${minutes}分`
        : locale === 'es' || locale === 'ca'
          ? `${prefix}${minutes} min`
          : locale === 'ko'
            ? `${prefix}${minutes}분`
            : `${prefix}${minutes}m`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (locale === 'zh') return rest ? `${prefix}${hours} 小时 ${rest} 分` : `${prefix}${hours} 小时`
  if (locale === 'ja') return rest ? `${prefix}${hours}時間${rest}分` : `${prefix}${hours}時間`
  if (locale === 'es' || locale === 'ca') return rest ? `${prefix}${hours} h ${rest} min` : `${prefix}${hours} h`
  if (locale === 'ko') return rest ? `${prefix}${hours}시간 ${rest}분` : `${prefix}${hours}시간`
  return rest ? `${prefix}${hours}h ${rest}m` : `${prefix}${hours}h`
}
