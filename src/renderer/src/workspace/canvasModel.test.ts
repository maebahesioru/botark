import { describe, expect, it } from 'vitest'
import type { MuseApproval } from '@adapters/types'
import type { CollabRoom, RoomMember } from '@/rooms/model'
import type { Bot, BotAccount, ChatMessage } from '@/types'
import {
  collectArtifacts,
  collectNeedsYou,
  collectWorkingNow,
  extractFirstHeading,
  filterArtifacts,
  memoizeWorkspaceSelector,
  summarizeCanvas,
  type ArtifactItem
} from './canvasModel'

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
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

function account(id: string, status: BotAccount['status'] = 'online'): BotAccount {
  return { id, platformId: 'meta-muse', displayName: id, handle: `@${id}`, status }
}

function chatMessage(id: string, botId: string, role: ChatMessage['role'], text: string, createdAt: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, botId, accountId: `acct-${botId}`, role, text, createdAt, ...extra }
}

function roomMember(botId: string, name = botId): RoomMember {
  return { botId, name, accountId: `acct-${botId}`, platform: 'meta-muse', cursor: 0 }
}

function room(overrides: Partial<CollabRoom> = {}): CollabRoom {
  return {
    id: 'room-1',
    title: 'Design Room',
    members: [roomMember('muse', 'Muse'), roomMember('dot', 'Dot')],
    mode: 'auto',
    limit: 8,
    brief: '',
    messages: [],
    ...overrides
  }
}

function approval(id: string, status = 'pending'): MuseApproval {
  return { id, status, title: `Allow ${id}`, detail: 'Needs confirmation' }
}

describe('collectNeedsYou', () => {
  it('returns an empty list for an empty workspace', () => {
    expect(
      collectNeedsYou({ bots: [], accounts: {}, messages: {}, rooms: [], roomErrors: {} })
    ).toEqual([])
  })

  it('orders approvals > failed > no-reply / room-error > unread > final and breaks ties by recency', () => {
    const bots = [
      bot('failed-bot'),
      bot('noreply-bot'),
      bot('unread-bot', { unread: 3 }),
      bot('approval-bot')
    ]
    const messages: Record<string, ChatMessage[]> = {
      'failed-bot': [chatMessage('f1', 'failed-bot', 'user', 'Send email', 100, { delivery: 'failed', error: 'Offline' })],
      'noreply-bot': [chatMessage('n1', 'noreply-bot', 'user', 'Check calendar', 200, { delivery: 'no-reply' })],
      'unread-bot': [
        chatMessage('u0', 'unread-bot', 'user', 'Hi', 150, { delivery: 'sent' }),
        chatMessage('u1', 'unread-bot', 'bot', 'Here is the summary you asked for', 300)
      ]
    }
    const rooms = [
      room({
        id: 'room-err',
        title: 'Error Room',
        messages: [
          { id: 're1', author: 'User', text: 'Do work', createdAt: 250 },
          { id: 're2', author: 'BotArk', notice: true, text: 'Muse 本轮未送达。', createdAt: 260 }
        ]
      }),
      room({
        id: 'room-final',
        title: 'Final Room',
        messages: [
          { id: 'rf1', author: 'User', text: 'Write report', createdAt: 400 },
          { id: 'rf2', author: 'Muse', authorBotId: 'muse', text: '[FINAL]\n# Launch Report\nAll done', final: true, createdAt: 500 }
        ],
        finalId: 'rf2'
      })
    ]
    const items = collectNeedsYou({
      bots,
      accounts: {},
      messages,
      rooms,
      roomErrors: { 'room-err': '@Muse：offline' },
      approvals: [{ accountId: 'acct-approval-bot', platformId: 'meta-muse', approval: approval('ap1') }]
    })

    expect(items.map((item) => [item.kind, item.priority])).toEqual([
      ['approval', 0],
      ['failed', 1],
      ['room-error', 2],
      ['no-reply', 2],
      ['unread', 3],
      ['final', 4]
    ])
    expect(items[0]).toMatchObject({ botId: 'approval-bot', accountId: 'acct-approval-bot', title: 'Allow ap1' })
    expect(items[1]).toMatchObject({ botId: 'failed-bot', messageId: 'f1', detail: 'Offline · Send email' })
    expect(items[2]).toMatchObject({ roomId: 'room-err', messageId: 're2', detail: '@Muse：offline', at: 260 })
    expect(items[4]).toMatchObject({ botId: 'unread-bot', messageId: 'u1', detail: 'Here is the summary you asked for' })
    expect(items[5]).toMatchObject({ roomId: 'room-final', messageId: 'rf2', title: 'Launch Report' })
  })

  it('ignores terminal approvals and infers the bot from the approval account', () => {
    const items = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {},
      rooms: [],
      roomErrors: {},
      approvals: [
        { accountId: 'acct-muse', platformId: 'meta-muse', approval: approval('done', 'approved') },
        { accountId: 'acct-muse', platformId: 'meta-muse', approval: approval('open') }
      ]
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'approval', botId: 'muse', approval: { id: 'open' } })
  })

  it('suppresses superseded failures and keeps active failed or no-reply turns', () => {
    const items = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {
        muse: [
          chatMessage('old-failed', 'muse', 'user', 'Old failed', 10, { delivery: 'failed' }),
          chatMessage('sent-turn', 'muse', 'user', 'Retry that worked', 20, { delivery: 'sent' }),
          chatMessage('old-noreply', 'muse', 'user', 'Old no reply', 30, { delivery: 'no-reply' }),
          chatMessage('legacy-turn', 'muse', 'user', 'Legacy turn', 40),
          chatMessage('bot-reply', 'muse', 'bot', 'Answered', 50),
          chatMessage('accepted-turn', 'muse', 'user', 'Accepted turn', 60, { delivery: 'accepted' }),
          chatMessage('latest-failed', 'muse', 'user', 'Still broken', 70, { delivery: 'failed', error: 'Timeout' })
        ]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'failed', messageId: 'latest-failed', at: 70 })
  })

  it('does not report superseded turns as failed while a newer message is still sending', () => {
    const items = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {
        muse: [
          chatMessage('superseded-turn', 'muse', 'user', 'First question', 10, { delivery: 'superseded' }),
          chatMessage('follow-up', 'muse', 'user', 'Follow-up', 20, { delivery: 'sending' })
        ]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(items).toEqual([])
  })

  it('surfaces only the latest failure in a retry streak and keeps a prior failure while a new turn is still sending', () => {
    const failedTwice = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {
        muse: [
          chatMessage('f1', 'muse', 'user', 'First', 10, { delivery: 'failed' }),
          chatMessage('f2', 'muse', 'user', 'Second', 20, { delivery: 'failed' })
        ]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(failedTwice.map((item) => item.messageId)).toEqual(['f2'])

    const whileSending = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {
        muse: [
          chatMessage('nr1', 'muse', 'user', 'First', 10, { delivery: 'no-reply' }),
          chatMessage('s1', 'muse', 'user', 'Sending', 20, { delivery: 'sending' })
        ]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(whileSending.map((item) => item.messageId)).toEqual(['nr1'])
  })

  it('scans at most the last 30 messages per direct chat', () => {
    const history: ChatMessage[] = [
      chatMessage('ancient-failure', 'muse', 'user', 'Failed long ago', 1, { delivery: 'failed' })
    ]
    for (let i = 0; i < 30; i++) {
      history.push(chatMessage(`filler-${i}`, 'muse', 'bot', 'Reply', 10 + i))
    }
    expect(
      collectNeedsYou({ bots: [bot('muse')], accounts: {}, messages: { muse: history }, rooms: [], roomErrors: {} })
    ).toEqual([])
  })

  it('deduplicates unread rows when the same bot has an active failure', () => {
    const items = collectNeedsYou({
      bots: [bot('muse', { unread: 5 }), bot('dot', { unread: 2 })],
      accounts: {},
      messages: {
        muse: [
          chatMessage('m1', 'muse', 'bot', 'Earlier reply', 10),
          chatMessage('m2', 'muse', 'user', 'Failed prompt', 20, { delivery: 'failed' })
        ],
        dot: [
          chatMessage('d1', 'dot', 'user', 'Question', 10, { delivery: 'sent' }),
          chatMessage('d2', 'dot', 'bot', '', 20, { media: [{ kind: 'image', path: '/tmp/chart.png', name: 'chart.png' }] })
        ]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ kind: 'failed', botId: 'muse' })
    expect(items[1]).toMatchObject({ kind: 'unread', botId: 'dot', detail: 'chart.png' })
  })

  it('deduplicates room errors between roomErrors and failure notices and ignores resolved notices', () => {
    const failedRoom = room({
      id: 'r1',
      messages: [
        { id: 'p1', author: 'User', text: 'Brief' },
        { id: 'p2', author: 'BotArk', notice: true, text: 'Dot 本轮未送达。', createdAt: 42 }
      ]
    })
    const live = collectNeedsYou({
      bots: [],
      accounts: {},
      messages: {},
      rooms: [failedRoom],
      roomErrors: { r1: '@Dot：offline' }
    })
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ kind: 'room-error', detail: '@Dot：offline', messageId: 'p2', at: 42 })

    const reloaded = collectNeedsYou({ bots: [], accounts: {}, messages: {}, rooms: [failedRoom], roomErrors: {} })
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0]).toMatchObject({ kind: 'room-error', detail: 'Dot 本轮未送达。', messageId: 'p2' })

    const resolved = room({
      id: 'r1',
      messages: [...failedRoom.messages, { id: 'p3', author: 'User', text: 'Try again', createdAt: 50 }]
    })
    expect(collectNeedsYou({ bots: [], accounts: {}, messages: {}, rooms: [resolved], roomErrors: {} })).toEqual([])
  })

  it('surfaces only the latest current-round final deliverable per room', () => {
    const target = room({
      messages: [
        { id: 'h1', author: 'User', text: 'Brief 1' },
        { id: 'f1', author: 'Muse', authorBotId: 'muse', text: '[FINAL]\nFirst report', final: true, createdAt: 10 },
        { id: 'h2', author: 'User', text: 'Brief 2' },
        { id: 'f2', author: 'Dot', authorBotId: 'dot', text: '[FINAL]\nSecond report', final: true, createdAt: 20 }
      ],
      finalId: 'f2'
    })
    const items = collectNeedsYou({ bots: [], accounts: {}, messages: {}, rooms: [target], roomErrors: {} })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'final', messageId: 'f2', title: 'Second report', botId: 'dot' })

    const inProgress = room({
      messages: [
        { id: 'h1', author: 'User', text: 'Brief 1' },
        { id: 'f1', author: 'Muse', authorBotId: 'muse', text: '[FINAL]\nFirst report', final: true, createdAt: 10 },
        { id: 'h2', author: 'User', text: 'Brief 2' }
      ]
    })
    expect(collectNeedsYou({ bots: [], accounts: {}, messages: {}, rooms: [inProgress], roomErrors: {} })).toEqual([])
  })
})

describe('collectWorkingNow', () => {
  it('returns an empty list when nothing is working', () => {
    expect(
      collectWorkingNow({
        bots: [bot('muse')],
        accounts: {},
        messages: {},
        typing: {},
        activity: {},
        rooms: [room()],
        speakers: {},
        turnProgress: {},
        liveReplies: {},
        webSessionByBot: { muse: true }
      })
    ).toEqual([])
  })

  it('includes typing bots and busy accounts with the latest running tool name', () => {
    const items = collectWorkingNow({
      bots: [bot('muse'), bot('dot', { platformId: 'grok' })],
      accounts: {},
      messages: {
        muse: [
          chatMessage('m1', 'muse', 'user', 'Find the latest metrics', 10),
          chatMessage('m2', 'muse', 'bot', '', 20, {
            tools: [
              { id: 't1', name: 'web_search', status: 'completed' },
              { id: 't2', name: 'browser_open', status: 'running' }
            ]
          })
        ]
      },
      typing: { dot: true },
      activity: {
        'acct-muse': { code: 'search', text: 'Searching the web', emoji: '🔍', busy: true }
      },
      rooms: [],
      speakers: {},
      turnProgress: {},
      liveReplies: {}
    })
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'bot:muse',
      targetKind: 'bot',
      targetId: 'muse',
      name: 'Muse',
      statusText: '🔍 Searching the web',
      detail: 'Find the latest metrics',
      toolName: 'browser_open',
      busy: true
    })
    expect(items[1]).toMatchObject({
      id: 'bot:dot',
      platformId: 'grok',
      statusText: 'Typing…',
      busy: true
    })
  })

  it('includes speaking rooms with turn progress, speaker identity, and live reply snippet', () => {
    const target = room({
      title: 'Research Room',
      messages: [{ id: 'h1', author: 'User', text: 'Compare the options' }],
      members: [roomMember('muse', 'Muse'), { ...roomMember('dot', 'Dot'), platform: 'grok' }]
    })
    const items = collectWorkingNow({
      bots: [],
      accounts: {},
      messages: {},
      typing: {},
      activity: {},
      rooms: [target, room({ id: 'idle-room' })],
      speakers: { 'research-room': undefined, [target.id]: 'Dot' },
      turnProgress: { [target.id]: { turn: 2, limit: 6 } },
      liveReplies: {
        [target.id]: { id: 'live', author: 'Dot', authorBotId: 'dot', text: '[FINAL]\nDrafting comparison table' }
      }
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `room:${target.id}`,
      targetKind: 'room',
      targetId: target.id,
      name: 'Research Room',
      platformId: 'grok',
      speakerBotId: 'dot',
      statusText: '@Dot…',
      detail: 'Drafting comparison table',
      progress: { current: 2, total: 6 },
      busy: true
    })
  })
})

describe('collectArtifacts and filterArtifacts', () => {
  it('extracts markdown, html, and slides widgets from direct bot messages', () => {
    const items = collectArtifacts({
      bots: [bot('muse')],
      messages: {
        muse: [
          chatMessage('m1', 'muse', 'user', 'Ignore user message', 5),
          chatMessage('m2', 'muse', 'bot', '', 10, {
            richWidgets: [
              { kind: 'markdown', widgetId: 'w-md', title: 'Quarterly Plan', markdown: '# Quarterly Plan\n\n- Grow revenue' },
              { kind: 'html', widgetId: 'w-html', html: '<html><head><title>Dashboard</title></head><body><h1>Metrics</h1></body></html>' },
              { kind: 'slides', widgetId: 'w-slides', label: 'Pitch Deck', slug: 'pitch-deck', path: '/tmp/pitch.pdf' }
            ]
          })
        ]
      },
      rooms: []
    })
    expect(items.map((item) => [item.kind, item.title])).toEqual([
      ['document', 'Quarterly Plan'],
      ['html', 'Dashboard'],
      ['document', 'Pitch Deck']
    ])
    expect(items[1]).toMatchObject({ html: expect.stringContaining('<h1>Metrics</h1>'), authorBotId: 'muse' })
  })

  it('extracts fenced code blocks with CRLF, tildes, and unclosed fences without misreading code comments as markdown', () => {
    const text = [
      '## Implementation',
      '```ts\r\nconst answer: number = 42\r\nconsole.log(answer)\r\n```',
      '~~~python',
      '# not a markdown heading',
      'print("hi")',
      '~~~',
      '```bash',
      'npm test'
    ].join('\n')
    const items = collectArtifacts({
      bots: [bot('muse')],
      messages: { muse: [chatMessage('m1', 'muse', 'bot', text, 10)] },
      rooms: []
    })
    expect(items.map((item) => [item.kind, item.language, item.code])).toEqual([
      ['code', 'ts', 'const answer: number = 42\nconsole.log(answer)'],
      ['code', 'python', '# not a markdown heading\nprint("hi")'],
      ['code', 'bash', 'npm test']
    ])
    expect(items[0]?.title).toBe('Implementation')
  })

  it('extracts substantial markdown reports (>= 200 chars with structure) and skips short chat replies', () => {
    const report = [
      '# Market Analysis',
      '',
      'The market grew steadily across all regions during the last quarter.',
      '',
      '| Region | Growth |',
      '| --- | --- |',
      '| NA | 12% |',
      '| EU | 9% |',
      '',
      '- Expand enterprise sales',
      '- Invest in self-serve onboarding'
    ].join('\n')
    const items = collectArtifacts({
      bots: [bot('muse')],
      messages: {
        muse: [
          chatMessage('short', 'muse', 'bot', 'Sure, I can help with that. Let me know what you need.', 10),
          chatMessage('report', 'muse', 'bot', report, 20)
        ]
      },
      rooms: []
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: 'doc:report', kind: 'document', title: 'Market Analysis', previewText: report })
  })

  it('extracts direct and room media parts including media-only replies', () => {
    const items = collectArtifacts({
      bots: [bot('muse')],
      messages: {
        muse: [
          chatMessage('dm-media', 'muse', 'bot', '', 30, {
            media: [
              { kind: 'image', path: '/tmp/chart.png', name: 'chart.png', mimeType: 'image/png' },
              { kind: 'file', path: '/tmp/data.csv', name: 'data.csv' }
            ]
          })
        ]
      },
      rooms: [
        room({
          messages: [
            {
              id: 'room-media',
              author: 'Dot',
              authorBotId: 'dot',
              text: '',
              localOnly: true,
              media: [{ kind: 'image', path: 'grokatt://diagram', name: 'diagram.png' }],
              createdAt: 40
            }
          ]
        })
      ]
    })
    expect(items.map((item) => [item.kind, item.title, item.roomId])).toEqual([
      ['image', 'diagram.png', 'room-1'],
      ['image', 'chart.png', undefined],
      ['file', 'data.csv', undefined]
    ])
    expect(items[0]?.media).toEqual([{ kind: 'image', path: 'grokatt://diagram', name: 'diagram.png' }])
  })

  it('extracts room final deliverables, substantial reports, code blocks, and skips tool requests and notices', () => {
    const longReport = `# Research Findings\n\n${'Detailed analysis of the system behavior. '.repeat(8)}\n\n- Finding one\n- Finding two`
    const items = collectArtifacts({
      bots: [],
      messages: {},
      rooms: [
        room({
          finalId: 'final-msg',
          messages: [
            { id: 'tool-msg', author: 'Muse', authorBotId: 'muse', text: '[TOOL] {"name":"read","args":{}}', createdAt: 10 },
            { id: 'notice-msg', author: 'BotArk', notice: true, text: 'Dot failed', createdAt: 20 },
            { id: 'doc-msg', author: 'Dot', authorBotId: 'dot', text: longReport, createdAt: 30 },
            {
              id: 'final-msg',
              author: 'Muse',
              authorBotId: 'muse',
              text: '## Final Recommendation\n\nShip it with the following rollout plan for all teams.',
              final: true,
              createdAt: 40
            }
          ]
        })
      ]
    })
    expect(items.map((item) => [item.kind, item.title])).toEqual([
      ['final', 'Final Recommendation'],
      ['document', 'Research Findings']
    ])
  })

  it('orders artifacts newest first (including room messages without timestamps) and caps at 100', () => {
    const undated = collectArtifacts({
      bots: [],
      messages: {},
      rooms: [
        room({
          messages: [
            { id: 'older', author: 'Muse', authorBotId: 'muse', text: '```ts\nconst a = 1\n```' },
            { id: 'newer', author: 'Muse', authorBotId: 'muse', text: '```ts\nconst b = 2\n```' }
          ]
        })
      ]
    })
    expect(undated.map((item) => item.messageId)).toEqual(['newer', 'older'])

    const many: ChatMessage[] = []
    for (let i = 0; i < 105; i++) {
      many.push(
        chatMessage(`m-${i}`, 'muse', 'bot', '', i, {
          media: [{ kind: 'file', path: `/tmp/file-${i}.txt`, name: `file-${i}.txt` }]
        })
      )
    }
    const capped = collectArtifacts({ bots: [bot('muse')], messages: { muse: many }, rooms: [] })
    expect(capped).toHaveLength(100)
    expect(capped[0]?.messageId).toBe('m-104')
    expect(capped.at(-1)?.messageId).toBe('m-5')
  })

  it('filters artifacts by kind, query, authorBotId, and roomId', () => {
    const items: ArtifactItem[] = [
      {
        id: '1',
        kind: 'code',
        title: 'Auth helper',
        sourceKind: 'chat',
        botId: 'muse',
        language: 'ts',
        code: 'export function login() {}',
        authorBotId: 'muse',
        authorName: 'Muse',
        messageId: 'm1',
        createdAt: 30
      },
      {
        id: '2',
        kind: 'final',
        title: 'Auth Review',
        sourceKind: 'room',
        roomId: 'room-1',
        previewText: 'Security review of login flow',
        authorBotId: 'dot',
        authorName: 'Dot',
        messageId: 'm2',
        createdAt: 20
      },
      {
        id: '3',
        kind: 'image',
        title: 'chart.png',
        sourceKind: 'chat',
        botId: 'muse',
        media: [{ kind: 'image', path: '/tmp/chart.png', name: 'chart.png' }],
        authorBotId: 'muse',
        authorName: 'Muse',
        messageId: 'm3',
        createdAt: 10
      }
    ]
    expect(filterArtifacts(items, { kind: 'all' })).toHaveLength(3)
    expect(filterArtifacts(items, { kind: 'code' }).map((item) => item.id)).toEqual(['1'])
    expect(filterArtifacts(items, { query: 'LOGIN' }).map((item) => item.id)).toEqual(['1', '2'])
    expect(filterArtifacts(items, { query: 'security login' }).map((item) => item.id)).toEqual(['2'])
    expect(filterArtifacts(items, { query: 'muse' }).map((item) => item.id)).toEqual(['1', '3'])
    expect(filterArtifacts(items, { authorBotId: 'muse' }).map((item) => item.id)).toEqual(['1', '3'])
    expect(filterArtifacts(items, { authorBotId: 'dot', roomId: 'room-1' }).map((item) => item.id)).toEqual(['2'])
    expect(filterArtifacts(items, { roomId: 'other-room' })).toEqual([])
  })
})

describe('extractFirstHeading', () => {
  it('ignores code fences and extracts markdown or html headings', () => {
    expect(extractFirstHeading('```python\n# comment\n```\n## Real **Heading**')).toBe('Real Heading')
    expect(extractFirstHeading('<h1>Hello <em>World</em></h1>')).toBe('Hello World')
    expect(extractFirstHeading('no heading here')).toBeUndefined()
  })
})

describe('summarizeCanvas', () => {
  it('counts canvas items and connected vs error accounts', () => {
    const summary = summarizeCanvas({
      needsYou: [
        { id: '1', kind: 'approval', priority: 0, title: 'Approve', at: 0, accountId: 'a1', platformId: 'meta-muse', approval: approval('ap1') }
      ],
      working: [
        { id: 'bot:muse', targetKind: 'bot', targetId: 'muse', botId: 'muse', platformId: 'meta-muse', name: 'Muse', statusText: 'Typing…', busy: true }
      ],
      artifacts: [
        { id: 'a1', kind: 'code', title: 'x', sourceKind: 'chat', botId: 'muse', code: 'const x = 1', messageId: 'm1', authorName: 'Muse', createdAt: 1 }
      ],
      accounts: {
        a1: account('a1', 'online'),
        a2: account('a2', 'busy'),
        a3: account('a3', 'attention'),
        a4: account('a4', 'offline'),
        a5: account('a5', 'error')
      }
    })
    expect(summary).toEqual({
      needsYouCount: 1,
      workingCount: 1,
      artifactCount: 1,
      onlineAccounts: 3,
      errorAccounts: 1
    })
  })
})

describe('memoizeWorkspaceSelector', () => {
  it('preserves referential stability across new input wrapper objects when slices are unchanged', () => {
    const compute = (input: { bots: Bot[]; filter: string }) => input.bots.map((b) => `${input.filter}:${b.id}`)
    const selector = memoizeWorkspaceSelector(compute)
    const bots = [bot('muse')]

    const first = selector({ bots, filter: 'all' })
    const second = selector({ bots, filter: 'all' })
    expect(second).toBe(first)

    const changed = selector({ bots, filter: 'unread' })
    expect(changed).not.toBe(first)
    expect(changed).toEqual(['unread:muse'])
  })

  it('preserves unchanged row references by id when a sibling bot updates', () => {
    const bots = [bot('muse', { unread: 2 }), bot('dot', { unread: 1 })]
    const messages = {
      muse: [chatMessage('m1', 'muse', 'bot', 'Muse reply', 100)],
      dot: [chatMessage('d1', 'dot', 'bot', 'Dot reply', 200)]
    }
    const selector = memoizeWorkspaceSelector(collectNeedsYou)
    const first = selector({ bots, accounts: {}, messages, rooms: [], roomErrors: {} })
    const second = selector({
      bots: [...bots],
      accounts: {},
      messages: { ...messages, dot: [...messages.dot!, chatMessage('d2', 'dot', 'bot', 'Dot reply 2', 300)] },
      rooms: [],
      roomErrors: {}
    })
    expect(second).not.toBe(first)
    expect(second.find((item) => item.botId === 'muse')).toBe(first.find((item) => item.botId === 'muse'))
    expect(second.find((item) => item.botId === 'dot')).not.toBe(first.find((item) => item.botId === 'dot'))
  })

  it('reuses cached artifact extraction for unchanged messages and invalidates on bot or room metadata changes', () => {
    const bots = [bot('muse'), bot('dot')]
    const msg = chatMessage(
      'm1',
      'muse',
      'bot',
      `# Report\n\n${'Detailed architecture analysis with concrete tradeoffs and rollout notes. '.repeat(4)}\n\n- item\n\n\`\`\`ts\nconst a = 1\n\`\`\``,
      100
    )
    const roomMsg = { id: 'r1', author: 'Dot', authorBotId: 'dot', text: '# Room Doc\n\n- detail', createdAt: 200 }
    const rooms = [room({ messages: [roomMsg] })]
    const selector = memoizeWorkspaceSelector(collectArtifacts)

    const first = selector({ bots, messages: { muse: [msg] }, rooms })
    const streaming = selector({
      bots,
      messages: { muse: [msg], dot: [chatMessage('d1', 'dot', 'bot', 'partial', 300)] },
      rooms
    })
    expect(streaming.find((i) => i.id === 'doc:m1')).toBe(first.find((i) => i.id === 'doc:m1'))
    expect(streaming.find((i) => i.id === 'code:m1:0')).toBe(first.find((i) => i.id === 'code:m1:0'))
    expect(streaming.find((i) => i.id === 'doc:room-1:r1')).toBe(first.find((i) => i.id === 'doc:room-1:r1'))

    const renamedRoom = selector({ bots, messages: { muse: [msg] }, rooms: [{ ...rooms[0]!, finalId: 'r1' }] })
    expect(renamedRoom.find((i) => i.id === 'final:room-1:r1')).toBeDefined()
    expect(renamedRoom.find((i) => i.id === 'doc:room-1:r1')).toBeUndefined()

    const renamedBot = selector({ bots: [{ ...bots[0]!, name: 'Renamed Muse' }, bots[1]!], messages: { muse: [msg] }, rooms: [] })
    expect(renamedBot.find((i) => i.id === 'doc:m1')?.authorName).toBe('Renamed Muse')
  })

  it('tracks nearest headings across multiple fences, empty fences, and CRLF and preserves equal-timestamp order', () => {
    const doc = [
      '# Alpha',
      '',
      '```ts',
      'const a = 1',
      '```',
      '',
      '## ![]()',
      '',
      '```py',
      '# comment title',
      'print(1)',
      '```',
      '',
      '```',
      '```',
      '',
      '### Beta',
      '',
      '~~~js',
      'const b = 2',
      '~~~'
    ].join('\r\n')
    const items = collectArtifacts({
      bots: [bot('muse')],
      messages: { muse: [chatMessage('m1', 'muse', 'bot', doc, 100)] },
      rooms: []
    })
    expect(items.filter((i) => i.kind === 'code').map((i) => [i.id, i.title])).toEqual([
      ['code:m1:0', 'Alpha'],
      ['code:m1:1', 'comment title'],
      ['code:m1:3', 'Beta']
    ])

    const tieMessages = {
      a: [chatMessage('a1', 'a', 'bot', '# Doc A\n\n- item', 500), chatMessage('a2', 'a', 'bot', '# Doc A2\n\n- item', 500)],
      b: [chatMessage('b1', 'b', 'bot', '# Doc B\n\n- item', 500)]
    }
    const bots = [bot('a'), bot('b')]
    const first = collectArtifacts({ bots, messages: tieMessages, rooms: [] })
    const afterStream = collectArtifacts({
      bots,
      messages: { ...tieMessages, c: [chatMessage('c1', 'c', 'bot', 'partial', 100)] },
      rooms: []
    })
    expect(afterStream.map((i) => i.id)).toEqual(first.map((i) => i.id))
  })

  it('invalidates per-bot and per-room NeedsYou caches when metadata or errors change', () => {
    const bots = [bot('muse', { unread: 1 }), bot('dot')]
    const rooms = [room({ id: 'r1', messages: [{ id: 'f1', author: 'Dot', authorBotId: 'dot', text: '[FINAL]\n# Done', createdAt: 200 }] })]
    const messages = {
      muse: [chatMessage('m1', 'muse', 'bot', '## Summary\n\n- **ok**', 100)],
      dot: [chatMessage('d1', 'dot', 'bot', 'streaming', 300)]
    }
    const input = { bots, accounts: {}, messages, rooms, roomErrors: {} }
    expect(collectNeedsYou(input).map((i) => i.id)).toEqual(['unread:muse', 'final:r1:f1'])

    const renamed = collectNeedsYou({ ...input, bots: [{ ...bots[0]!, name: 'Renamed', unread: 0 }, bots[1]!] })
    expect(renamed.map((i) => i.id)).toEqual(['final:r1:f1'])

    const roomResolved = collectNeedsYou({
      ...input,
      rooms: [{ ...rooms[0]!, messages: [...rooms[0]!.messages, { id: 'h2', author: 'User', text: 'next round', createdAt: 400 }] }]
    })
    expect(roomResolved.map((i) => i.id)).toEqual(['unread:muse'])

    const roomFailed = collectNeedsYou({ ...input, roomErrors: { r1: '  disconnected  ' } })
    expect(roomFailed.find((i) => i.id === 'room-error:r1')?.detail).toBe('disconnected')
  })
})

describe('canvas graft edge cases', () => {
  it('deduplicates repeated approval events and collapses a retry streak to the latest failure', () => {
    const items = collectNeedsYou({
      bots: [bot('muse')],
      accounts: {},
      messages: {
        muse: [
          chatMessage('u1', 'muse', 'user', 'Try 1', 100, { delivery: 'failed' }),
          chatMessage('u2', 'muse', 'user', 'Try 2', 200, { delivery: 'failed' })
        ]
      },
      rooms: [],
      roomErrors: {},
      approvals: [
        { accountId: 'acct-muse', platformId: 'meta-muse', approval: approval('ap1') },
        { accountId: 'acct-muse', platformId: 'meta-muse', approval: approval('ap1') }
      ]
    })
    expect(items.map((item) => item.kind)).toEqual(['approval', 'failed'])
    expect(items[1]).toMatchObject({ messageId: 'u2' })
  })

  it('skips [TOOL] request messages when extracting room artifacts', () => {
    const items = collectArtifacts({
      bots: [],
      messages: {},
      rooms: [
        room({
          messages: [
            { id: 't1', author: 'Muse', authorBotId: 'muse', text: '[TOOL] {"name":"write","args":{"code":"```ts\\nconst x = 1\\n```"}}' }
          ]
        })
      ]
    })
    expect(items).toEqual([])
  })

  it('strips markdown syntax from Needs-you and Working-now detail snippets', () => {
    const [unread] = collectNeedsYou({
      bots: [bot('muse', { unread: 1 })],
      accounts: {},
      messages: {
        muse: [chatMessage('m1', 'muse', 'bot', '## 本周周报\n\n- **核心贡献**：提升 `58%`，详见 [报告](https://example.com)', 100)]
      },
      rooms: [],
      roomErrors: {}
    })
    expect(unread?.detail).toBe('本周周报 核心贡献：提升 58%，详见 报告')

    const [working] = collectWorkingNow({
      bots: [bot('muse')],
      accounts: {},
      messages: { muse: [chatMessage('u1', 'muse', 'user', '**Review** `src/app.ts`', 100)] },
      typing: { muse: true },
      activity: {},
      rooms: [],
      speakers: {},
      turnProgress: {},
      liveReplies: {}
    })
    expect(working?.detail).toBe('Review src/app.ts')
  })
})
