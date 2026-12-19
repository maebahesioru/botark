import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import type { MuseApproval, PlatformAdapter, PlatformId } from '@adapters/types'
import { useBotStore } from '@/store/botStore'
import { useRooms } from '@/rooms/roomStore'
import { takeRoomMessageFocus } from '@/rooms/roomFocus'
import type { CollabRoom, RoomMember } from '@/rooms/model'
import type { Bot, BotAccount, ChatMessage } from '@/types'
import {
  collectArtifacts,
  collectNeedsYou,
  collectWorkingNow,
  filterArtifacts,
  memoizeWorkspaceSelector,
  summarizeCanvas,
  type ArtifactItem,
  type NeedsYouItem
} from '@/workspace/canvasModel'
import { openCanvasSource, submitCanvasBrief } from './canvasNavigation'
import {
  type ApprovalAccountTarget,
  buildArtifactDocumentTarget,
  buildBriefTargets,
  canSubmitBrief,
  collectArtifactAuthors,
  flattenApprovals,
  formatCanvasSummaryLine,
  formatRelativeTime,
  greetingPeriodForHour,
  needsYouDisplayTitle,
  needsYouSource,
  pickDefaultBriefTargetKey,
  resolveArtifactAccountId,
  resolveArtifactAgentId,
  resolveArtifactSourceName,
  resolveBriefTarget,
  resolveNeedsYouSourceName,
  selectApprovalCapableAccounts,
  stripMarkdownForPreview,
  upsertAccountApprovals
} from './canvasView'

function makeBot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    emoji: '🤖',
    description: '',
    platformId: 'meta-muse',
    groupId: 'default',
    accountIds: [`acct-${id}`],
    activeAccountId: `acct-${id}`,
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0,
    ...overrides
  }
}

function makeAccount(id: string, overrides: Partial<BotAccount> = {}): BotAccount {
  return {
    id,
    platformId: 'meta-muse',
    displayName: id,
    handle: `@${id}`,
    status: 'online',
    ...overrides
  }
}

function makeMember(botId: string, name = botId): RoomMember {
  return { botId, name, accountId: `acct-${botId}`, platform: 'meta-muse', cursor: 0 }
}

function makeRoom(id: string, overrides: Partial<CollabRoom> = {}): CollabRoom {
  return {
    id,
    title: `Room ${id}`,
    members: [makeMember('muse', 'Muse'), makeMember('dot', 'Dot')],
    mode: 'auto',
    limit: 4,
    brief: '',
    messages: [],
    ...overrides
  }
}

function makeApproval(id: string, status = 'pending'): MuseApproval {
  return { id, status, title: `Approve ${id}`, detail: 'Needs confirmation' }
}

function fakeAdapter(id: PlatformId, overrides: Partial<PlatformAdapter> = {}): PlatformAdapter {
  return {
    id,
    name: id,
    listAccounts: async () => [],
    connect: async () => 'online',
    disconnect: async () => {},
    sendMessage: async (message) => {
      message.onAccepted?.()
      return { messageId: `ack-${message.conversationId}`, acceptedAt: Date.now(), sessionId: 'session-1' }
    },
    subscribe: () => () => {},
    onMessage: () => () => {},
    getStatus: () => 'online',
    ...overrides
  }
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing fixture: ${label}`)
  return value
}

function registerAdapters(): void {
  const capable: PlatformId[] = ['meta-muse', 'grok', 'hermes', 'ds-bot']
  for (const id of capable) {
    if (!adapterRegistry.has(id)) {
      adapterRegistry.register(fakeAdapter(id, { listApprovals: async () => [], decideApproval: async () => {} }))
    }
  }
  if (!adapterRegistry.has('hark')) adapterRegistry.register(fakeAdapter('hark'))
}

beforeEach(() => {
  registerAdapters()
  useBotStore.setState({
    bots: [],
    accounts: {},
    messages: {},
    typing: {},
    activity: {},
    selectedBotId: null,
    canvasOpen: true,
    webSessionOpen: false,
    webSessionByBot: {},
    activeDocument: null
  })
  useRooms.setState({
    rooms: [],
    speakers: {},
    liveReplies: {},
    turnProgress: {},
    errors: {},
    slackDestinations: {},
    externalAudiences: {}
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('quick-brief target resolution and dispatch', () => {
  it('builds collision-safe bot and room targets and resolves the selected target first', () => {
    const bots = [makeBot('shared'), makeBot('second')]
    const rooms = [makeRoom('shared'), makeRoom('design')]
    const targets = buildBriefTargets(bots, rooms)

    expect(targets.map((t) => t.key)).toEqual(['bot:shared', 'bot:second', 'room:shared', 'room:design'])
    expect(pickDefaultBriefTargetKey(bots, rooms, 'missing')).toBe('bot:shared')
    expect(pickDefaultBriefTargetKey(bots, rooms, 'shared')).toBe('room:shared')
    expect(pickDefaultBriefTargetKey([makeBot('muse')], [makeRoom('design')], 'design')).toBe('room:design')
    expect(pickDefaultBriefTargetKey([], [makeRoom('design')], null)).toBe('room:design')
    expect(pickDefaultBriefTargetKey([], [], null)).toBeUndefined()

    const roomTarget = resolveBriefTarget('room:shared', targets)
    expect(roomTarget?.kind).toBe('room')
    expect(canSubmitBrief('   ', roomTarget)).toBe(false)
    expect(canSubmitBrief('Review the launch plan', roomTarget)).toBe(true)
    expect(canSubmitBrief('Review', undefined)).toBe(false)
  })

  it('sends a bot brief through the real botStore pipeline, selects the bot, and closes the canvas', async () => {
    const sent: string[] = []
    vi.spyOn(adapterRegistry.require('meta-muse'), 'sendMessage').mockImplementation(async (message) => {
      sent.push(message.text)
      message.onAccepted?.()
      return { messageId: 'ack-muse', acceptedAt: 10 }
    })
    const bot = makeBot('muse')
    useBotStore.setState({
      bots: [bot],
      accounts: { 'acct-muse': makeAccount('acct-muse') },
      selectedBotId: null,
      canvasOpen: true
    })
    const target = must(resolveBriefTarget('bot:muse', buildBriefTargets([bot], [])), 'bot target')

    await submitCanvasBrief(target, '  Draft the announcement  ')

    expect(sent).toEqual(['Draft the announcement'])
    expect(useBotStore.getState().selectedBotId).toBe('muse')
    expect(useBotStore.getState().canvasOpen).toBe(false)
    const history = useBotStore.getState().messages['muse'] ?? []
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({ role: 'user', text: 'Draft the announcement', delivery: 'sent' })
  })

  it('submits a room brief through submitBrief and records the collaborator reply', async () => {
    let emitRoomMessage: ((message: import('@adapters/types').IncomingMessage) => void) | undefined
    vi.spyOn(adapterRegistry.require('meta-muse'), 'onMessage').mockImplementation((listener) => {
      emitRoomMessage = listener
      return () => {}
    })
    vi.spyOn(adapterRegistry.require('meta-muse'), 'sendMessage').mockImplementation(async (message) => {
      message.onAccepted?.()
      emitRoomMessage?.({
        id: 'room-reply-1',
        conversationId: message.conversationId,
        accountId: message.accountId,
        text: '[FINAL]\nRollout looks good',
        createdAt: Date.now()
      })
      return { messageId: 'ack-room', acceptedAt: Date.now(), sessionId: 'session-room' }
    })
    const room = makeRoom('launch', { mode: 'manual' })
    useRooms.setState({ rooms: [room] })
    useBotStore.setState({
      bots: [makeBot('muse'), makeBot('dot')],
      accounts: { 'acct-muse': makeAccount('acct-muse'), 'acct-dot': makeAccount('acct-dot') },
      canvasOpen: true
    })
    const target = must(resolveBriefTarget('room:launch', buildBriefTargets(useBotStore.getState().bots, [room])), 'room target')

    await submitCanvasBrief(target, '@Muse check the rollout')

    expect(useBotStore.getState().selectedBotId).toBe('launch')
    expect(useBotStore.getState().canvasOpen).toBe(false)
    const updated = must(useRooms.getState().rooms.find((r) => r.id === 'launch'), 'updated room')
    expect(updated.brief).toBe('@Muse check the rollout')
    expect(updated.messages[0]).toMatchObject({ author: 'User', text: '@Muse check the rollout' })
    expect(updated.messages.at(-1)).toMatchObject({ authorBotId: 'muse', text: '[FINAL]\nRollout looks good', final: true })
  })
})

describe('canvas navigation', () => {
  it('dispatches chat focus after selecting a bot and closes an open web session', () => {
    const events = new EventTarget()
    vi.stubGlobal('window', events)
    const listener = vi.fn()
    events.addEventListener('bothub:focus-message', listener)
    useBotStore.setState({
      bots: [makeBot('muse')],
      selectedBotId: null,
      canvasOpen: true,
      webSessionOpen: true
    })

    openCanvasSource(needsYouSource({
      id: 'failed:m1',
      kind: 'failed',
      priority: 1,
      title: 'Message not sent',
      at: 100,
      botId: 'muse',
      messageId: 'm1',
      accountId: 'acct-muse',
      platformId: 'meta-muse'
    }))

    expect(useBotStore.getState().selectedBotId).toBe('muse')
    expect(useBotStore.getState().canvasOpen).toBe(false)
    expect(useBotStore.getState().webSessionOpen).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('routes room items to room focus so a freshly mounted RoomView receives the pending message', () => {
    const events = new EventTarget()
    vi.stubGlobal('window', events)
    const room = makeRoom('design', {
      messages: [{ id: 'notice-1', author: 'BotArk', notice: true, text: 'Muse offline', createdAt: 50 }]
    })
    useRooms.setState({ rooms: [room], errors: { design: 'Muse offline' } })
    useBotStore.setState({ canvasOpen: true })

    const needsYou = collectNeedsYou({
      bots: [],
      accounts: {},
      messages: {},
      rooms: [room],
      roomErrors: { design: 'Muse offline' }
    })
    expect(needsYou).toHaveLength(1)
    openCanvasSource(needsYouSource(needsYou[0]!))

    expect(useBotStore.getState().selectedBotId).toBe('design')
    expect(takeRoomMessageFocus('design')).toBe('notice-1')
  })

  it('maps every NeedsYou variant to its navigable source without inventing message ids', () => {
    const approval: NeedsYouItem = {
      id: 'approval:a1',
      kind: 'approval',
      priority: 0,
      title: 'Allow',
      at: 0,
      accountId: 'acct-muse',
      platformId: 'meta-muse',
      botId: 'muse',
      approval: makeApproval('a1')
    }
    const unread: NeedsYouItem = {
      id: 'unread:muse',
      kind: 'unread',
      priority: 3,
      title: 'Muse',
      at: 100,
      botId: 'muse',
      accountId: 'acct-muse',
      platformId: 'meta-muse'
    }
    expect(needsYouSource(approval)).toEqual({ botId: 'muse' })
    expect(needsYouSource(unread)).toEqual({ botId: 'muse' })
  })
})

describe('artifact gallery view models', () => {
  const bots = [
    makeBot('muse', { selectedAgentId: 'agent-muse', activeAccountId: 'acct-muse' }),
    makeBot('dot', { platformId: 'dot', activeAccountId: 'acct-dot' })
  ]
  const roomMembers = [makeMember('muse', 'Muse'), { ...makeMember('dot', 'Dot'), agentId: 'agent-dot' }]
  const rooms = [makeRoom('design', { members: roomMembers })]
  const messages: Record<string, ChatMessage[]> = {
    muse: [
      {
        id: 'dm-1',
        botId: 'muse',
        accountId: 'acct-muse',
        role: 'bot',
        text: '```ts\nexport const answer = 42\n```',
        createdAt: 200
      }
    ]
  }

  it('collects unique authors and resolves owner account, agent, and source room name', () => {
    const artifacts = collectArtifacts({
      bots,
      messages: {
        ...messages,
        dot: [
          {
            id: 'dm-2',
            botId: 'dot',
            accountId: 'acct-dot',
            role: 'bot',
            text: '# Dot Report\n\n- One\n- Two\n- Three\n\n' + 'Detailed findings. '.repeat(15),
            createdAt: 100
          }
        ]
      },
      rooms: [
        makeRoom('design', {
          members: roomMembers,
          messages: [
            { id: 'h', author: 'User', text: 'Go', createdAt: 150 },
            { id: 'rf', author: 'Dot', authorBotId: 'dot', text: '[FINAL]\n# Launch Plan\nReady to ship', final: true, createdAt: 300 }
          ],
          finalId: 'rf'
        })
      ]
    })

    expect(collectArtifactAuthors(artifacts).map((a) => a.botId)).toEqual(['dot', 'muse'])
    const code = must(artifacts.find((a) => a.kind === 'code'), 'code artifact')
    const final = must(artifacts.find((a) => a.kind === 'final'), 'final artifact')

    expect(resolveArtifactAccountId(code, bots, rooms)).toBe('acct-muse')
    expect(resolveArtifactAgentId(code, bots, rooms)).toBe('agent-muse')
    expect(resolveArtifactSourceName(code, bots, rooms)).toBe('Muse')

    expect(resolveArtifactAccountId(final, bots, rooms)).toBe('acct-dot')
    expect(resolveArtifactAgentId(final, bots, rooms)).toBe('agent-dot')
    expect(resolveArtifactSourceName(final, bots, rooms)).toBe('Room design')
    expect(filterArtifacts(artifacts, { kind: 'final', authorBotId: 'dot' }).map((a) => a.id)).toEqual([final.id])
  })

  it('builds NativeDocumentTarget payloads per artifact kind without emitting untrusted markup for code', () => {
    const base = { messageId: 'm1', authorBotId: 'muse', authorName: 'Muse', createdAt: 10, sourceKind: 'chat', botId: 'muse' } as const
    const doc: ArtifactItem = { ...base, id: 'doc:1', kind: 'document', title: 'Spec', previewText: '# Spec\nBody' }
    const code: ArtifactItem = { ...base, id: 'code:1', kind: 'code', title: 'Snippet', language: 'ts', code: 'const x = 1' }
    const trickyCode: ArtifactItem = { ...base, id: 'code:2', kind: 'code', title: 'Fence', code: '```\ninner\n```' }
    const html: ArtifactItem = { ...base, id: 'html:1', kind: 'html', title: 'Page', html: '<title>Page</title><script>evil()</script>' }
    const image: ArtifactItem = {
      ...base,
      id: 'img:1',
      kind: 'image',
      title: 'shot.png',
      media: [{ kind: 'image', path: 'workspace/shot.png', name: 'shot.png', mimeType: 'image/png' }]
    }

    expect(buildArtifactDocumentTarget(doc, { accountId: 'acct-muse' })).toMatchObject({
      accountId: 'acct-muse',
      title: 'Spec',
      markdown: '# Spec\nBody'
    })
    expect(buildArtifactDocumentTarget(code, { accountId: 'acct-muse', agentId: 'agent-muse' })).toMatchObject({
      accountId: 'acct-muse',
      agentId: 'agent-muse',
      markdown: '```ts\nconst x = 1\n```'
    })
    expect(buildArtifactDocumentTarget(trickyCode, { accountId: 'acct-muse' })?.markdown).toBe('````\n```\ninner\n```\n````')
    expect(buildArtifactDocumentTarget(html, { accountId: 'acct-muse' })).toMatchObject({
      html: '<title>Page</title><script>evil()</script>'
    })
    expect(buildArtifactDocumentTarget(image, { accountId: 'acct-muse' })).toMatchObject({
      accountId: 'acct-muse',
      path: 'workspace/shot.png',
      mimeType: 'image/png'
    })
    expect(buildArtifactDocumentTarget(image, {})).toBeUndefined()
  })

  it('strips markdown and html down to readable plain text for typographic previews', () => {
    expect(stripMarkdownForPreview('## Heading\n\n**Bold** and [link](https://example.com)\n```js\nsecret()\n```')).toBe(
      'Heading Bold and link'
    )
    expect(stripMarkdownForPreview('<style>body{color:red}</style><h1>Title</h1><p>Hello <b>world</b></p>')).toBe('Title Hello world')
  })
})

describe('workspace approvals model', () => {
  it('selects only non-offline accounts whose platform adapter implements listApprovals and links their bot', () => {
    const accounts: Record<string, BotAccount> = {
      muse: makeAccount('muse', { platformId: 'meta-muse' }),
      grok: makeAccount('grok', { platformId: 'grok', status: 'busy' }),
      hermes: makeAccount('hermes', { platformId: 'hermes' }),
      dsbot: makeAccount('dsbot', { platformId: 'ds-bot' }),
      offline: makeAccount('offline', { platformId: 'meta-muse', status: 'offline' }),
      hark: makeAccount('hark', { platformId: 'hark' })
    }
    const bots = [
      makeBot('muse-bot', { activeAccountId: 'muse', accountIds: ['muse'] }),
      makeBot('shared-bot', { accountIds: ['other', 'hermes'], activeAccountId: 'other' })
    ]
    const supports = (platformId: PlatformId) => Boolean(adapterRegistry.get(platformId)?.listApprovals)

    expect(selectApprovalCapableAccounts(accounts, bots, supports)).toEqual([
      { accountId: 'dsbot', platformId: 'ds-bot' },
      { accountId: 'grok', platformId: 'grok' },
      { accountId: 'hermes', platformId: 'hermes', botId: 'shared-bot' },
      { accountId: 'muse', platformId: 'meta-muse', botId: 'muse-bot' }
    ])
  })

  it('reconciles approval snapshots by reference and filters terminal or duplicate entries', () => {
    const a1 = makeApproval('a1')
    const a2 = makeApproval('a2')
    const initial = upsertAccountApprovals({}, 'acct-muse', [a1, a2])
    const same = upsertAccountApprovals(initial, 'acct-muse', [a1, a2])
    expect(same).toBe(initial)

    const targets: ApprovalAccountTarget[] = [
      { accountId: 'acct-muse', platformId: 'meta-muse', botId: 'muse' },
      { accountId: 'acct-grok', platformId: 'grok' }
    ]
    const merged = flattenApprovals(
      {
        'acct-muse': [a1, makeApproval('a1'), makeApproval('a2', 'approved'), makeApproval('a3', 'denied')],
        'acct-grok': [a1, makeApproval('a4', 'timed_out')]
      },
      targets
    )
    expect(merged.map((entry) => [entry.accountId, entry.approval.id, entry.botId])).toEqual([
      ['acct-muse', 'a1', 'muse'],
      ['acct-grok', 'a1', undefined]
    ])
    expect(upsertAccountApprovals(initial, 'acct-muse', [])).toEqual({})
  })
})

describe('overview summary, formatting, and memoized selectors with live store updates', () => {
  it('formats greetings, relative timestamps, and summary counts from real store fixtures', () => {
    expect(greetingPeriodForHour(4)).toBe('evening')
    expect(greetingPeriodForHour(5)).toBe('morning')
    expect(greetingPeriodForHour(12)).toBe('afternoon')
    expect(greetingPeriodForHour(18)).toBe('evening')

    const now = 1_000_000_000
    expect(formatRelativeTime(0, now, 'en')).toBe('')
    expect(formatRelativeTime(now - 10_000, now, 'en')).toBe('just now')
    expect(formatRelativeTime(now - 5 * 60_000, now, 'zh')).toBe('5 分钟前')
    expect(formatRelativeTime(now - 3 * 3_600_000, now, 'en')).toBe('3h ago')
    expect(formatRelativeTime(now - 2 * 86_400_000, now, 'zh')).toBe('2 天前')
    expect(formatRelativeTime(now - 5 * 60_000, now, 'ko')).toBe('5분 전')
    expect(formatRelativeTime(now - 10_000, now, 'ko')).toBe('방금')

    const failedMessage: ChatMessage = {
      id: 'f1',
      botId: 'muse',
      accountId: 'acct-muse',
      role: 'user',
      text: 'Send it',
      createdAt: 100,
      delivery: 'failed',
      error: 'Offline'
    }
    expect(needsYouDisplayTitle({
      id: 'failed:f1',
      kind: 'failed',
      priority: 1,
      title: 'Message not sent',
      at: 100,
      botId: 'muse',
      messageId: 'f1',
      accountId: 'acct-muse',
      platformId: 'meta-muse'
    }, 'zh')).toBe('消息未发送')

    useBotStore.setState({
      bots: [makeBot('muse'), makeBot('dot', { platformId: 'dot' })],
      accounts: {
        'acct-muse': makeAccount('acct-muse', { status: 'online' }),
        'acct-dot': makeAccount('acct-dot', { platformId: 'dot', status: 'error', statusDetail: 'Token expired' })
      },
      messages: { muse: [failedMessage] },
      typing: { dot: true }
    })
    useRooms.setState({
      rooms: [
        makeRoom('r1', {
          messages: [{ id: 'h1', author: 'User', text: 'Go', createdAt: 1 }],
          finalId: undefined
        })
      ],
      speakers: { r1: 'Muse' },
      turnProgress: { r1: { turn: 2, limit: 6 } }
    })

    const state = useBotStore.getState()
    const roomState = useRooms.getState()
    const needsYou = collectNeedsYou({
      bots: state.bots,
      accounts: state.accounts,
      messages: state.messages,
      rooms: roomState.rooms,
      roomErrors: roomState.errors,
      approvals: [{ accountId: 'acct-muse', platformId: 'meta-muse', approval: makeApproval('ap1') }]
    })
    const working = collectWorkingNow({
      bots: state.bots,
      accounts: state.accounts,
      messages: state.messages,
      typing: state.typing,
      activity: state.activity,
      rooms: roomState.rooms,
      speakers: roomState.speakers,
      turnProgress: roomState.turnProgress,
      liveReplies: roomState.liveReplies
    })
    const summary = summarizeCanvas({ needsYou, working, artifacts: [], accounts: state.accounts })

    expect(resolveNeedsYouSourceName(needsYou[0]!, state.bots, roomState.rooms)).toBe('Muse')
    expect(formatCanvasSummaryLine(summary, 'en')).toBe('2 need you · 2 working · 0 artifacts')
    expect(formatCanvasSummaryLine({ ...summary, needsYouCount: 1, workingCount: 1, artifactCount: 1 }, 'en')).toBe(
      '1 needs you · 1 working · 1 artifact'
    )
    expect(formatCanvasSummaryLine(summary, 'zh')).toBe('2 项待你处理 · 2 个进行中 · 0 个产物')
    expect(formatCanvasSummaryLine(summary, 'ko')).toBe('2건 확인 필요 · 2건 진행 중 · 0개 결과물')
  })

  it('preserves unchanged sibling rows and summary counts when another bot streams a message delta', () => {
    const bots = [makeBot('alpha'), makeBot('beta')]
    useBotStore.setState({
      bots,
      accounts: { 'acct-alpha': makeAccount('acct-alpha'), 'acct-beta': makeAccount('acct-beta') },
      typing: { alpha: true, beta: true },
      messages: {
        alpha: [{ id: 'a1', botId: 'alpha', accountId: 'acct-alpha', role: 'user', text: 'Task A', createdAt: 10 }],
        beta: [
          { id: 'b1', botId: 'beta', accountId: 'acct-beta', role: 'user', text: 'Task B', createdAt: 20 },
          {
            id: 'b2',
            botId: 'beta',
            accountId: 'acct-beta',
            role: 'bot',
            text: '```ts\nconst betaResult = 1\n```',
            createdAt: 30
          }
        ]
      }
    })

    const selectWorking = memoizeWorkspaceSelector(collectWorkingNow)
    const selectArtifacts = memoizeWorkspaceSelector(collectArtifacts)
    const selectSummary = memoizeWorkspaceSelector(summarizeCanvas)

    const read = () => {
      const s = useBotStore.getState()
      const r = useRooms.getState()
      const working = selectWorking({
        bots: s.bots,
        accounts: s.accounts,
        messages: s.messages,
        typing: s.typing,
        activity: s.activity,
        rooms: r.rooms,
        speakers: r.speakers,
        turnProgress: r.turnProgress,
        liveReplies: r.liveReplies
      })
      const artifacts = selectArtifacts({ bots: s.bots, messages: s.messages, rooms: r.rooms })
      const summary = selectSummary({ needsYou: [], working, artifacts, accounts: s.accounts })
      return { working, artifacts, summary }
    }

    const first = read()
    useBotStore.setState({ paletteOpen: true })
    const afterUnrelatedStoreChange = read()
    expect(afterUnrelatedStoreChange.working).toBe(first.working)
    expect(afterUnrelatedStoreChange.artifacts).toBe(first.artifacts)
    expect(afterUnrelatedStoreChange.summary).toBe(first.summary)

    useBotStore.getState().applyMessageDelta('stream-a', 'alpha', 'acct-alpha', 'partial reply for alpha')
    const second = read()

    expect(second.working.find((item) => item.targetId === 'beta')).toBe(first.working.find((item) => item.targetId === 'beta'))
    expect(second.artifacts.find((item) => item.botId === 'beta')).toBe(first.artifacts.find((item) => item.botId === 'beta'))
    expect(second.summary).toBe(first.summary)
  })
})
