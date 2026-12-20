import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HermesApprovalView } from '@shared/ipc'
import {
  applyMobileSnapshotPatch,
  diffMobileSnapshots,
  type MobilePlatformId,
  type MobileSyncedAccount,
  type MobileSyncedRoom,
  type MobileSyncedRoomMessage,
  type MobileWorkspaceSnapshot,
  type MobileWorkspaceSnapshotPatch
} from '@shared/mobileSync'
import type { CollabRoom } from '@/rooms/model'
import { useRooms } from '@/rooms/roomStore'
import { useBotStore } from '@/store/botStore'
import type { Bot, BotAccount, ChatMessage } from '@/types'
import { deriveRoomTasks } from '@/workspace/roomTasks'
import { createMobileSnapshotBuilder, isDesktopOnlyMobilePlatform, resolveMediaForMobile } from './mobileSnapshotBuilder'

const MOBILE_PLATFORMS = new Set(['meta-muse', 'grok', 'hark', 'dot', 'hermes', 'antigravity', 'cue', 'ds-bot', 'orca'])
const IMAGE_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

/** Unoptimized reference mapping preserved from the original full-rebuild snapshot builder. */
function buildReferenceSnapshot(approvals: Record<string, HermesApprovalView[]>): MobileWorkspaceSnapshot {
  const s = useBotStore.getState()
  const accounts: Record<string, MobileSyncedAccount> = {}
  for (const [id, acc] of Object.entries(s.accounts)) {
    const pid = acc.platformId
    if (isDesktopOnlyMobilePlatform(pid)) continue
    accounts[id] = {
      id: acc.id,
      platformId: pid,
      displayName: acc.displayName,
      handle: acc.handle,
      status: acc.status,
      statusDetail: acc.statusDetail
    }
  }
  const desktopOnlyBots = new Set<string>()
  const bots = s.bots.flatMap((b) => {
    if (isDesktopOnlyMobilePlatform(b.platformId)) {
      desktopOnlyBots.add(b.id)
      return []
    }
    const botMsgs = s.messages[b.id] ?? []
    const lastMsgAt = botMsgs.length ? botMsgs[botMsgs.length - 1]!.createdAt : b.createdAt
    return {
      id: b.id,
      platformId: b.platformId as MobilePlatformId,
      name: b.name,
      avatar: b.avatar,
      avatarShape: b.avatarShape,
      avatarColor: b.avatarColor,
      emoji: b.emoji,
      groupId: b.groupId,
      pinned: b.pinned,
      activeAccountId: b.activeAccountId,
      activeSessionId: b.activeSessionId,
      lastActivityAt: lastMsgAt
    }
  })
  const messages: MobileWorkspaceSnapshot['messages'] = {}
  for (const [botId, list] of Object.entries(s.messages)) {
    if (desktopOnlyBots.has(botId)) continue
    messages[botId] = list.slice(-60).map((m) => ({
      id: m.id,
      botId: m.botId,
      accountId: m.accountId,
      role: m.role,
      text: m.text,
      createdAt: m.createdAt,
      delivery: m.delivery,
      error: m.error,
      tools: m.tools,
      media: resolveMediaForMobile(m.accountId, m.media, m.attachments)
    }))
  }

  const roomState = useRooms.getState()
  const onlineBotIds = new Set(
    s.bots
      .filter((bot) => {
        const status = s.accounts[bot.activeAccountId]?.status
        return status === 'online' || status === 'attention' || status === 'busy'
      })
      .map((bot) => bot.id)
  )
  const mapRoomMsg = (message: CollabRoom['messages'][number]): MobileSyncedRoomMessage => {
    const media = message.media?.length
      ? resolveMediaForMobile(message.mediaSource?.accountId ?? '', message.media, undefined)
      : undefined
    return {
      id: message.id,
      author: message.author,
      ...(message.authorBotId ? { authorBotId: message.authorBotId } : {}),
      text: message.text,
      ...(message.createdAt !== undefined ? { createdAt: message.createdAt } : {}),
      ...(message.notice ? { notice: true } : {}),
      ...(message.final ? { final: true } : {}),
      ...(message.handoffBotIds?.length ? { handoffBotIds: message.handoffBotIds } : {}),
      ...(media ? { media } : {})
    }
  }
  const rooms: MobileSyncedRoom[] = roomState.rooms.map((room) => {
    const speaker = roomState.speakers[room.id]
    const error = roomState.errors[room.id]
    const turnProgress = roomState.turnProgress[room.id]
    const liveReply = roomState.liveReplies[room.id]
    const taskSnapshot = deriveRoomTasks(room, { speaker, error, onlineBotIds })
    const lastMessage = room.messages.at(-1)
    return {
      id: room.id,
      title: room.title,
      ...(room.pinned ? { pinned: true } : {}),
      mode: room.mode,
      ...(room.coordinatorId ? { coordinatorId: room.coordinatorId } : {}),
      goal: taskSnapshot.goal,
      isFinal: taskSnapshot.isFinal,
      running: Boolean(speaker || liveReply || turnProgress),
      ...(speaker ? { speaker } : {}),
      ...(turnProgress ? { turn: turnProgress.turn } : {}),
      turnLimit: turnProgress?.limit ?? room.limit,
      ...(error ? { error } : {}),
      taskCounts: taskSnapshot.counts,
      members: taskSnapshot.members.map((member) => {
        const platformId = room.members.find((m) => m.botId === member.botId)?.platform ??
          s.bots.find((b) => b.id === member.botId)?.platformId ??
          'meta-muse'
        const mobilePlatform = MOBILE_PLATFORMS.has(platformId) ? (platformId as MobilePlatformId) : undefined
        return {
          botId: member.botId,
          name: member.name,
          ...(mobilePlatform ? { platformId: mobilePlatform } : {}),
          role: member.role,
          state: member.state,
          ...(member.detail ? { detail: member.detail } : {})
        }
      }),
      tasks: taskSnapshot.tasks.slice(-40),
      messages: room.messages.slice(-60).map(mapRoomMsg),
      ...(liveReply ? { liveReply: mapRoomMsg(liveReply) } : {}),
      updatedAtMs: lastMessage?.createdAt ?? room.createdAt ?? 0
    }
  })

  return {
    version: 1,
    updatedAtMs: Date.now(),
    hostName: 'BotArk Desktop',
    selectedBotId: s.selectedBotId && desktopOnlyBots.has(s.selectedBotId) ? null : s.selectedBotId,
    groups: s.groups.map((g) => ({ id: g.id, name: g.name, collapsed: Boolean(s.collapsedGroups[g.id]) })),
    bots,
    accounts,
    messages,
    approvals: Object.fromEntries(Object.entries(approvals).filter(([accountId]) => Object.hasOwn(accounts, accountId))),
    rooms
  }
}

function seedWorkspace() {
  const accounts: Record<string, BotAccount> = {}
  const bots: Bot[] = []
  const messages: Record<string, ChatMessage[]> = {}
  for (let i = 0; i < 6; i++) {
    const botId = `bot_${i}`
    const accountId = `acc_${i}`
    accounts[accountId] = {
      id: accountId,
      platformId: i % 2 === 0 ? 'meta-muse' : 'hermes',
      displayName: `Bot ${i}`,
      handle: `b${i}`,
      status: i === 0 ? 'busy' : 'online'
    }
    bots.push({
      id: botId,
      name: `Bot ${i}`,
      emoji: '🤖',
      description: '',
      platformId: accounts[accountId]!.platformId,
      groupId: 'grp',
      accountIds: [accountId],
      activeAccountId: accountId,
      memory: [],
      notes: '',
      createdAt: 1,
      unread: 0
    })
    messages[botId] = Array.from({ length: 70 }, (_, k): ChatMessage => ({
      id: `m_${i}_${k}`,
      botId,
      accountId,
      role: k % 2 === 0 ? 'user' : 'bot',
      text: `Message ${k} from ${botId}`,
      createdAt: 100 + k,
      ...(k === 68 && i === 2
        ? { attachments: [{ id: `att_${i}`, name: 'pic.png', mimeType: 'image/png', size: 68, dataBase64: IMAGE_B64 }] }
        : {})
    }))
  }
  const rooms: CollabRoom[] = Array.from({ length: 3 }, (_, r) => ({
    id: `room_${r}`,
    title: `Room ${r}`,
    mode: 'auto',
    limit: 8,
    brief: `Brief ${r}`,
    coordinatorId: 'bot_0',
    createdAt: 10,
    members: [
      { botId: 'bot_0', accountId: 'acc_0', platform: 'meta-muse', name: 'Bot 0', cursor: 0 },
      { botId: 'bot_1', accountId: 'acc_1', platform: 'hermes', name: 'Bot 1', cursor: 0 }
    ],
    messages: [
      { id: `rm_${r}_0`, author: 'User', text: `@Bot 0 plan room ${r}`, createdAt: 20 },
      { id: `rm_${r}_1`, author: 'Bot 0', authorBotId: 'bot_0', text: '@Bot 1 please review', createdAt: 30 },
      { id: `rm_${r}_2`, author: 'Bot 1', authorBotId: 'bot_1', text: 'Reviewed', createdAt: 40 }
    ]
  }))
  useBotStore.setState({ accounts, bots, messages, groups: [{ id: 'grp', name: 'Group' }], collapsedGroups: {}, selectedBotId: 'bot_0' })
  useRooms.setState({ rooms, speakers: {}, liveReplies: {}, turnProgress: {}, errors: {} })
}

describe('createMobileSnapshotBuilder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_760_000_000_000)
    seedWorkspace()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('matches the full-rebuild reference across 200 streaming deltas and preserves structural sharing + patch parity', () => {
    const build = createMobileSnapshotBuilder()
    let approvals: Record<string, HermesApprovalView[]> = {}
    let previous = build(undefined, approvals)
    let patched = previous
    let revision = 1
    expect(previous).toEqual(buildReferenceSnapshot(approvals))

    for (let step = 1; step <= 200; step++) {
      vi.advanceTimersByTime(50)
      const botText = `Streaming bot answer ${'#'.repeat(step)}`
      useBotStore.getState().applyMessageDelta('live_msg', 'bot_0', 'acc_0', botText)
      useRooms.setState((s) => ({
        speakers: { ...s.speakers, room_0: 'Bot 0' },
        turnProgress: { ...s.turnProgress, room_0: { turn: 1, limit: 8 } },
        liveReplies: {
          ...s.liveReplies,
          room_0: { id: 'live_room', author: 'Bot 0', authorBotId: 'bot_0', text: `Room draft ${step}` }
        }
      }))
      if (step === 50) approvals = { acc_1: [{ id: 'ap1', status: 'pending', title: 'Approve' }] }
      if (step === 100) useBotStore.getState().toggleGroup('grp')
      if (step === 150) {
        useRooms.setState((s) => ({
          rooms: s.rooms.map((r) => r.id === 'room_0'
            ? { ...r, messages: [...r.messages, { id: 'done_msg', author: 'Bot 0', authorBotId: 'bot_0', text: '[FINAL]\nDone', final: true, createdAt: 999 }], finalId: 'done_msg' }
            : r),
          speakers: {},
          liveReplies: {},
          turnProgress: {}
        }))
      }

      const next = build(undefined, approvals)
      expect(next).toEqual(buildReferenceSnapshot(approvals))

      // Unchanged sections share references with the previous snapshot.
      expect(next.messages.bot_1).toBe(previous.messages.bot_1)
      expect(next.messages.bot_2).toBe(previous.messages.bot_2)
      expect(next.rooms?.[1]).toBe(previous.rooms?.[1])
      expect(next.rooms?.[2]).toBe(previous.rooms?.[2])
      expect(next.accounts).toBe(previous.accounts)

      const patch = diffMobileSnapshots(previous, next, 'epoch', revision, revision + 1)
      expect(patch).not.toBeNull()
      const wirePatch = JSON.parse(JSON.stringify(patch)) as MobileWorkspaceSnapshotPatch
      patched = applyMobileSnapshotPatch(patched, wirePatch)
      expect(patched).toEqual(next)

      if (step < 50) expect(patch?.approvals).toBeUndefined()
      if (step < 100) expect(patch?.groups).toBeUndefined()
      if (step < 150) {
        expect(patch?.rooms?.upsert).toHaveLength(1)
        expect(patch?.rooms?.upsert[0]?.id).toBe('room_0')
        expect('messages' in patch!.rooms!.upsert[0]!).toBe(false)
      }

      previous = next
      revision++
    }
  })

  it('revalidates unresolved Muse media once background preview resolves into a data URL', async () => {
    let resolvePreview!: (value: { mimeType: string; dataBase64: string; byteLength: number }) => void
    const previewWorkspaceFile = vi.fn().mockImplementation(
      () => new Promise((resolve) => { resolvePreview = resolve })
    )
    vi.stubGlobal('window', { electron: { muse: { previewWorkspaceFile } } })
    useBotStore.setState((s) => ({
      messages: {
        ...s.messages,
        bot_0: [
          {
            id: 'muse_img',
            botId: 'bot_0',
            accountId: 'acc_0',
            role: 'bot',
            text: 'Here is the chart',
            createdAt: 500,
            media: [{ kind: 'image', path: 'workspace/chart.png', name: 'chart.png' }]
          }
        ]
      }
    }))
    const build = createMobileSnapshotBuilder()
    const onResolved = vi.fn()
    const first = build(onResolved, {})
    expect(first.messages.bot_0?.[0]?.media?.[0]?.path).toBe('workspace/chart.png')

    resolvePreview({ mimeType: 'image/png', dataBase64: IMAGE_B64, byteLength: 68 })
    await vi.advanceTimersByTimeAsync(0)
    expect(onResolved).toHaveBeenCalledOnce()

    const second = build(onResolved, {})
    expect(second.messages.bot_0?.[0]?.media?.[0]?.path).toBe(`data:image/png;base64,${IMAGE_B64}`)
    expect(second).toEqual(buildReferenceSnapshot({}))
    const patch = diffMobileSnapshots(first, second, 'epoch', 1, 2)
    expect(applyMobileSnapshotPatch(first, patch!)).toEqual(second)
  })

  it('syncs orca bots, accounts, messages and room member platformId while gemini stays desktop-only', () => {
    expect(isDesktopOnlyMobilePlatform('orca')).toBe(false)
    expect(isDesktopOnlyMobilePlatform('gemini')).toBe(false)

    useBotStore.setState((s) => ({
      accounts: {
        ...s.accounts,
        acc_orca: { id: 'acc_orca', platformId: 'orca', displayName: 'Orcy', handle: 'Orcy @ local', status: 'online' },
        acc_gem: { id: 'acc_gem', platformId: 'gemini', displayName: 'Gem', handle: '@gem', status: 'online' }
      },
      bots: [
        ...s.bots,
        {
          id: 'bot_orca', name: 'Orcy', emoji: '', description: '', platformId: 'orca', groupId: 'grp',
          accountIds: ['acc_orca'], activeAccountId: 'acc_orca', memory: [], notes: '', createdAt: 1, unread: 0
        },
        {
          id: 'bot_gem', name: 'Gem', emoji: '', description: '', platformId: 'gemini', groupId: 'grp',
          accountIds: ['acc_gem'], activeAccountId: 'acc_gem', memory: [], notes: '', createdAt: 1, unread: 0
        }
      ],
      messages: {
        ...s.messages,
        bot_orca: [{ id: 'om1', botId: 'bot_orca', accountId: 'acc_orca', role: 'bot', text: 'From Orca', createdAt: 600 }],
        bot_gem: [{ id: 'gm1', botId: 'bot_gem', accountId: 'acc_gem', role: 'bot', text: 'From Gemini', createdAt: 600 }]
      },
      selectedBotId: 'bot_orca'
    }))
    useRooms.setState((s) => ({
      rooms: s.rooms.map((room, index) =>
        index === 0
          ? {
              ...room,
              members: [
                ...room.members,
                { botId: 'bot_orca', accountId: 'acc_orca', platform: 'orca' as const, name: 'Orcy', cursor: 0 },
                { botId: 'bot_gem', accountId: 'acc_gem', platform: 'gemini' as const, name: 'Gem', cursor: 0 }
              ]
            }
          : room
      )
    }))

    const snapshot = createMobileSnapshotBuilder()(undefined, {})
    expect(snapshot).toEqual(buildReferenceSnapshot({}))
    expect(snapshot.bots.find((bot) => bot.id === 'bot_orca')).toMatchObject({
      platformId: 'orca',
      name: 'Orcy',
      activeAccountId: 'acc_orca'
    })
    expect(snapshot.bots.some((bot) => bot.id === 'bot_gem')).toBe(false)
    expect(snapshot.accounts['acc_orca']).toMatchObject({ platformId: 'orca', status: 'online' })
    expect(snapshot.accounts['acc_gem']).toBeUndefined()
    expect(snapshot.messages['bot_orca']?.[0]?.text).toBe('From Orca')
    expect(snapshot.messages['bot_gem']).toBeUndefined()
    expect(snapshot.selectedBotId).toBe('bot_orca')
    const members = snapshot.rooms?.[0]?.members ?? []
    expect(members.find((member) => member.botId === 'bot_orca')?.platformId).toBe('orca')
    expect(members.find((member) => member.botId === 'bot_gem')?.platformId).toBeUndefined()
  })
})
