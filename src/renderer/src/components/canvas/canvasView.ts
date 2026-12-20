import type { MuseApproval, MuseApprovalOption, PlatformId } from '@adapters/types'
import type { NativeDocumentTarget } from '@/components/chat/NativeDocumentDialog'
import {
  extractFirstHeading,
  stripMarkdownForPreview,
  type ArtifactItem,
  type CanvasSummary,
  type NeedsYouItem
} from '@/workspace/canvasModel'
import type { CollabRoom } from '@/rooms/model'
import type { Bot, BotAccount } from '@/types'
import type { DisplayLocale } from '@shared/displayLocale'

export { stripMarkdownForPreview }

export type CanvasLens = 'overview' | 'artifacts'

export type BriefTarget =
  | { kind: 'bot'; key: string; id: string; label: string; platformId: PlatformId }
  | { kind: 'room'; key: string; id: string; label: string; memberCount: number }

export interface ApprovalAccountTarget {
  accountId: string
  platformId: PlatformId
  botId?: string
}

export interface WorkspaceApprovalEntry {
  accountId: string
  platformId: PlatformId
  approval: MuseApproval
  botId?: string
}

export interface ArtifactAuthor {
  botId: string
  name: string
}

export type GreetingPeriod = 'morning' | 'afternoon' | 'evening'

const TERMINAL_APPROVAL_STATUSES = new Set([
  'approved',
  'allowed',
  'denied',
  'rejected',
  'timed_out',
  'expired',
  'cancelled',
  'canceled',
  'resolved',
  'decided'
])

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export function buildBriefTargets(bots: readonly Bot[], rooms: readonly CollabRoom[]): BriefTarget[] {
  const botTargets: BriefTarget[] = bots.map((bot) => ({
    kind: 'bot',
    key: `bot:${bot.id}`,
    id: bot.id,
    label: bot.name,
    platformId: bot.platformId
  }))
  const roomTargets: BriefTarget[] = rooms.map((room) => ({
    kind: 'room',
    key: `room:${room.id}`,
    id: room.id,
    label: room.title,
    memberCount: room.members.length
  }))
  return [...botTargets, ...roomTargets]
}

export function resolveBriefTarget(key: string, targets: readonly BriefTarget[]): BriefTarget | undefined {
  return targets.find((target) => target.key === key)
}

export function pickDefaultBriefTargetKey(
  bots: readonly Bot[],
  rooms: readonly CollabRoom[],
  selectedBotId: string | null
): string | undefined {
  if (selectedBotId) {
    if (rooms.some((room) => room.id === selectedBotId)) return `room:${selectedBotId}`
    if (bots.some((bot) => bot.id === selectedBotId)) return `bot:${selectedBotId}`
  }
  const firstBot = bots[0]
  if (firstBot) return `bot:${firstBot.id}`
  const firstRoom = rooms[0]
  return firstRoom ? `room:${firstRoom.id}` : undefined
}

export function canSubmitBrief(text: string, target: BriefTarget | undefined): boolean {
  return Boolean(target && text.trim().length > 0)
}

export function briefTargetSource(target: BriefTarget): { botId?: string; roomId?: string } {
  return target.kind === 'room' ? { roomId: target.id } : { botId: target.id }
}

export function collectArtifactAuthors(artifacts: readonly ArtifactItem[]): ArtifactAuthor[] {
  const byId = new Map<string, string>()
  for (const artifact of artifacts) {
    const botId = artifact.authorBotId ?? artifact.botId
    if (!botId || byId.has(botId)) continue
    byId.set(botId, artifact.authorName)
  }
  return [...byId.entries()]
    .map(([botId, name]) => ({ botId, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.botId.localeCompare(b.botId))
}

export function resolveArtifactAccountId(
  artifact: ArtifactItem,
  bots: readonly Bot[],
  rooms: readonly CollabRoom[]
): string | undefined {
  if (artifact.sourceKind === 'chat') {
    return bots.find((bot) => bot.id === artifact.botId)?.activeAccountId
  }
  const room = rooms.find((candidate) => candidate.id === artifact.roomId)
  if (!room) return undefined
  const memberAccount = artifact.authorBotId
    ? room.members.find((member) => member.botId === artifact.authorBotId)?.accountId
    : undefined
  if (memberAccount) return memberAccount
  return room.messages.find((message) => message.id === artifact.messageId)?.mediaSource?.accountId
}

export function resolveArtifactSourceName(
  artifact: ArtifactItem,
  bots: readonly Bot[],
  rooms: readonly CollabRoom[]
): string {
  if (artifact.sourceKind === 'chat') {
    return bots.find((bot) => bot.id === artifact.botId)?.name ?? artifact.authorName
  }
  return rooms.find((room) => room.id === artifact.roomId)?.title ?? artifact.authorName
}

export function resolveArtifactAgentId(
  artifact: ArtifactItem,
  bots: readonly Bot[],
  rooms: readonly CollabRoom[]
): string | undefined {
  const botId = artifact.sourceKind === 'chat' ? artifact.botId : artifact.authorBotId
  const fromBot = botId ? bots.find((bot) => bot.id === botId)?.selectedAgentId : undefined
  if (fromBot) return fromBot
  if (artifact.sourceKind === 'room' && artifact.authorBotId) {
    return rooms.find((room) => room.id === artifact.roomId)?.members.find((m) => m.botId === artifact.authorBotId)?.agentId
  }
  return undefined
}

export function buildArtifactDocumentTarget(
  artifact: ArtifactItem,
  owner: { accountId?: string; agentId?: string }
): NativeDocumentTarget | undefined {
  const base = {
    accountId: owner.accountId ?? '',
    title: artifact.title,
    ...(artifact.platformId ? { platformId: artifact.platformId } : {}),
    ...(owner.agentId ? { agentId: owner.agentId } : {})
  }
  switch (artifact.kind) {
    case 'final':
    case 'document':
      return { ...base, markdown: artifact.previewText?.trim() || artifact.title }
    case 'code': {
      const fence = '`'.repeat(Math.max(3, ...[...artifact.code.matchAll(/`+/g)].map((m) => m[0].length + 1)))
      return { ...base, markdown: `${fence}${artifact.language ?? ''}\n${artifact.code}\n${fence}` }
    }
    case 'html':
      return { ...base, html: artifact.html }
    case 'image':
    case 'file': {
      const part = artifact.media[0]
      if (!part || !owner.accountId) return undefined
      return {
        ...base,
        title: part.name?.trim() || artifact.title,
        path: part.path,
        ...(part.mimeType ? { mimeType: part.mimeType } : {})
      }
    }
    default: {
      const _exhaustive: never = artifact
      return _exhaustive
    }
  }
}

export function greetingPeriodForHour(hour: number): GreetingPeriod {
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 18) return 'afternoon'
  return 'evening'
}

export function formatRelativeTime(at: number, now: number, locale: DisplayLocale): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const diff = Math.max(0, now - at)
  if (locale === 'ca') {
    if (diff < 45_000) return 'Ara mateix'
    if (diff < HOUR_MS) return `Fa ${Math.floor(diff / MINUTE_MS)} min`
    if (diff < DAY_MS) return `Fa ${Math.floor(diff / HOUR_MS)} h`
    if (diff < 7 * DAY_MS) return `Fa ${Math.floor(diff / DAY_MS)} d`
    return new Intl.DateTimeFormat('ca', { day: 'numeric', month: 'short' }).format(at)
  }
  if (diff < 45_000) return locale === 'zh' ? '刚刚' : locale === 'ja' ? 'たった今' : locale === 'es' ? 'ahora mismo' : locale === 'ko' ? '방금' : 'just now'
  if (diff < HOUR_MS) {
    const minutes = Math.floor(diff / MINUTE_MS)
    return locale === 'zh' ? `${minutes} 分钟前` : locale === 'ja' ? `${minutes}分前` : locale === 'es' ? `hace ${minutes} min` : locale === 'ko' ? `${minutes}분 전` : `${minutes}m ago`
  }
  if (diff < DAY_MS) {
    const hours = Math.floor(diff / HOUR_MS)
    return locale === 'zh' ? `${hours} 小时前` : locale === 'ja' ? `${hours}時間前` : locale === 'es' ? `hace ${hours} h` : locale === 'ko' ? `${hours}시간 전` : `${hours}h ago`
  }
  if (diff < 7 * DAY_MS) {
    const days = Math.floor(diff / DAY_MS)
    return locale === 'zh' ? `${days} 天前` : locale === 'ja' ? `${days}日前` : locale === 'es' ? `hace ${days} d` : locale === 'ko' ? `${days}일 전` : `${days}d ago`
  }
  const date = new Date(at)
  const month = date.toLocaleString(
    locale === 'zh' ? 'zh-CN' : locale === 'ja' ? 'ja-JP' : locale === 'es' ? 'es-ES' : locale === 'ko' ? 'ko-KR' : 'en-US',
    { month: 'short' }
  )
  if (locale === 'es') return `${date.getDate()} ${month}`
  if (locale === 'ko') return `${month} ${date.getDate()}일`
  return `${month} ${date.getDate()}`
}

export function selectApprovalCapableAccounts(
  accounts: Record<string, BotAccount>,
  bots: readonly Bot[],
  supportsApprovals: (platformId: PlatformId) => boolean
): ApprovalAccountTarget[] {
  const targets: ApprovalAccountTarget[] = []
  for (const account of Object.values(accounts)) {
    if (account.status === 'offline' || !supportsApprovals(account.platformId)) continue
    const bot = bots.find((candidate) => candidate.activeAccountId === account.id) ??
      bots.find((candidate) => candidate.accountIds.includes(account.id))
    targets.push({
      accountId: account.id,
      platformId: account.platformId,
      ...(bot ? { botId: bot.id } : {})
    })
  }
  return targets.sort((a, b) => a.accountId.localeCompare(b.accountId))
}

export function approvalTargetKey(targets: readonly ApprovalAccountTarget[]): string {
  return targets.map((target) => `${target.accountId}:${target.platformId}:${target.botId ?? ''}`).join('|')
}

export function upsertAccountApprovals(
  prev: Record<string, MuseApproval[]>,
  accountId: string,
  next: readonly MuseApproval[]
): Record<string, MuseApproval[]> {
  const current = prev[accountId]
  if (current && current.length === next.length && current.every((item, index) => item === next[index])) {
    return prev
  }
  if (next.length === 0) {
    if (!(accountId in prev)) return prev
    const { [accountId]: _removed, ...rest } = prev
    return rest
  }
  return { ...prev, [accountId]: [...next] }
}

export function flattenApprovals(
  byAccount: Record<string, readonly MuseApproval[]>,
  targets: readonly ApprovalAccountTarget[]
): WorkspaceApprovalEntry[] {
  const entries: WorkspaceApprovalEntry[] = []
  const seen = new Set<string>()
  for (const target of targets) {
    const list = byAccount[target.accountId]
    if (!list) continue
    for (const approval of list) {
      if (TERMINAL_APPROVAL_STATUSES.has(approval.status.trim().toLowerCase())) continue
      const key = `${target.accountId}:${approval.id}`
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({
        accountId: target.accountId,
        platformId: target.platformId,
        approval,
        ...(target.botId ? { botId: target.botId } : {})
      })
    }
  }
  return entries
}

export function resolveNeedsYouSourceName(
  item: NeedsYouItem,
  bots: readonly Bot[],
  rooms: readonly CollabRoom[]
): string | undefined {
  switch (item.kind) {
    case 'approval':
    case 'failed':
    case 'no-reply':
    case 'unread':
      return item.botId ? (bots.find((bot) => bot.id === item.botId)?.name ?? item.botId) : undefined
    case 'room-error':
      return rooms.find((room) => room.id === item.roomId)?.title ?? item.roomId
    case 'final':
      return rooms.find((room) => room.id === item.roomId)?.title
    default: {
      const _exhaustive: never = item
      return _exhaustive
    }
  }
}

export function needsYouSource(item: NeedsYouItem): { botId?: string; roomId?: string; messageId?: string } {
  switch (item.kind) {
    case 'approval':
      return item.botId ? { botId: item.botId } : {}
    case 'failed':
    case 'no-reply':
    case 'unread':
      return { botId: item.botId, ...(item.messageId ? { messageId: item.messageId } : {}) }
    case 'room-error':
    case 'final':
      return { roomId: item.roomId, ...(item.messageId ? { messageId: item.messageId } : {}) }
    default: {
      const _exhaustive: never = item
      return _exhaustive
    }
  }
}

export function artifactSource(artifact: ArtifactItem): { botId?: string; roomId?: string; messageId: string } {
  if (artifact.sourceKind === 'chat') {
    return { botId: artifact.botId, messageId: artifact.messageId }
  }
  return { roomId: artifact.roomId, messageId: artifact.messageId }
}

export function htmlPreviewHeading(html: string, fallback: string): string {
  return extractFirstHeading(html) ?? fallback
}

export function isPrimaryApprovalOption(option: MuseApprovalOption, index: number): boolean {
  return index === 0 && (option.kind === 'allow_once' || option.kind === 'allow_session' || option.kind === 'allow_always')
}

export function needsYouDisplayTitle(item: NeedsYouItem, locale: DisplayLocale): string {
  if (item.kind === 'failed') {
    if (locale === 'ca') return 'No s’ha enviat el missatge'
    return locale === 'zh' ? '消息未发送' : locale === 'ja' ? 'メッセージが送信されませんでした' : locale === 'es' ? 'Mensaje no enviado' : locale === 'ko' ? '메시지를 보내지 못했어요' : 'Message not sent'
  }
  if (item.kind === 'no-reply') {
    if (locale === 'ca') return 'S’ha lliurat, però no hi ha hagut resposta'
    return locale === 'zh' ? '已送达，但没有收到回复' : locale === 'ja' ? '送信済みですが返信がありません' : locale === 'es' ? 'Entregado, pero sin respuesta' : locale === 'ko' ? '전달됐지만 답장이 없어요' : 'Delivered, but no reply'
  }
  return item.title
}

export function formatCanvasSummaryLine(summary: CanvasSummary, locale: DisplayLocale): string {
  if (locale === 'zh') {
    return `${summary.needsYouCount} 项待你处理 · ${summary.workingCount} 个进行中 · ${summary.artifactCount} 个产物`
  }
  if (locale === 'ja') {
    return `${summary.needsYouCount} 件が要対応 · ${summary.workingCount} 件が進行中 · ${summary.artifactCount} 件の成果物`
  }
  if (locale === 'es') {
    const needs = summary.needsYouCount === 1 ? '1 pendiente de ti' : `${summary.needsYouCount} pendientes de ti`
    const working = summary.workingCount === 1 ? '1 en curso' : `${summary.workingCount} en curso`
    const artifacts = summary.artifactCount === 1 ? '1 artefacto' : `${summary.artifactCount} artefactos`
    return `${needs} · ${working} · ${artifacts}`
  }
  if (locale === 'ko') {
    return `${summary.needsYouCount}건 확인 필요 · ${summary.workingCount}건 진행 중 · ${summary.artifactCount}개 결과물`
  }
  if (locale === 'ca') {
    const needs = summary.needsYouCount === 1 ? '1 pendent de tu' : `${summary.needsYouCount} pendents de tu`
    const working = `${summary.workingCount} en curs`
    const artifacts = summary.artifactCount === 1 ? '1 artefacte' : `${summary.artifactCount} artefactes`
    return `${needs} · ${working} · ${artifacts}`
  }
  const needs = summary.needsYouCount === 1 ? '1 needs you' : `${summary.needsYouCount} need you`
  const working = summary.workingCount === 1 ? '1 working' : `${summary.workingCount} working`
  const artifacts = summary.artifactCount === 1 ? '1 artifact' : `${summary.artifactCount} artifacts`
  return `${needs} · ${working} · ${artifacts}`
}
