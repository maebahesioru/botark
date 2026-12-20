import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TodayAdapter } from './TodayAdapter'
import { AdapterError, type AdapterEvent, type IncomingMessage } from '../types'

type TodayBridgeMock = {
  authStatus: ReturnType<typeof vi.fn>
  listAccounts: ReturnType<typeof vi.fn>
  importCredentials: ReturnType<typeof vi.fn>
  clearAuth: ReturnType<typeof vi.fn>
  sendMessage: ReturnType<typeof vi.fn>
  messages: ReturnType<typeof vi.fn>
  rpc: ReturnType<typeof vi.fn>
  openLogin: ReturnType<typeof vi.fn>
  cancelLogin: ReturnType<typeof vi.fn>
}

describe('TodayAdapter', () => {
  const originalWindow = (globalThis as { window?: unknown }).window
  let bridge: TodayBridgeMock

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    bridge = {
      authStatus: vi.fn(),
      listAccounts: vi.fn(),
      importCredentials: vi.fn(),
      clearAuth: vi.fn(),
      sendMessage: vi.fn(),
      messages: vi.fn(),
      rpc: vi.fn().mockResolvedValue({ ok: true, data: { data: [] } }),
      openLogin: vi.fn(),
      cancelLogin: vi.fn()
    }
    ;(globalThis as { window?: unknown }).window = { electron: { today: bridge } }
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = originalWindow
  })

  it('prunes accounts that are no longer signed in from listAccounts', async () => {
    const adapter = new TodayAdapter()
    bridge.listAccounts
      .mockResolvedValueOnce([
        { accountId: 'acc_a', signedIn: true, displayName: 'A' },
        { accountId: 'acc_b', signedIn: true, displayName: 'B' }
      ])
      .mockResolvedValueOnce([
        { accountId: 'acc_a', signedIn: true, displayName: 'A' },
        { accountId: 'acc_b', signedIn: false }
      ])

    expect((await adapter.listAccounts()).map((a) => a.id)).toEqual(['acc_a', 'acc_b'])
    expect((await adapter.listAccounts()).map((a) => a.id)).toEqual(['acc_a'])
  })

  it('correlates a 202-accepted reply strictly against the current send', async () => {
    const base = Date.now()
    const mk = (id: string, role: string, content: string, offset: number, isFinal = true) => ({
      id,
      role,
      content,
      isFinal,
      createdAt: new Date(base + offset).toISOString()
    })
    const oldUser = {
      uid: 'u-old',
      role: 'user',
      content: 'ok',
      isFinal: true,
      createdAt: new Date(base - 60_000).toISOString()
    }
    const oldReply = {
      uid: 'a-old',
      role: 'assistant',
      content: 'old reply',
      isFinal: true,
      createdAt: new Date(base - 59_000).toISOString()
    }
    bridge.sendMessage.mockResolvedValue({
      ok: true,
      threadId: 'thread-1',
      messageId: 'server-user-1',
      clientMessageId: 'client-1'
    })
    // pre-send baseline, first poll (stale assistant, user not visible yet), second poll (full turn)
    bridge.messages
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          { id: oldUser.uid, role: oldUser.role, content: oldUser.content, isFinal: true, createdAt: oldUser.createdAt }
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          { id: oldUser.uid, role: oldUser.role, content: oldUser.content, isFinal: true, createdAt: oldUser.createdAt },
          { id: oldReply.uid, role: oldReply.role, content: oldReply.content, isFinal: true, createdAt: oldReply.createdAt },
          mk('stale-a', 'assistant', 'stale reply from prior turn', 100)
        ]
      })
      .mockResolvedValueOnce({
        ok: true,
        messages: [
          { id: oldUser.uid, role: oldUser.role, content: oldUser.content, isFinal: true, createdAt: oldUser.createdAt },
          { id: oldReply.uid, role: oldReply.role, content: oldReply.content, isFinal: true, createdAt: oldReply.createdAt },
          mk('new-u', 'user', 'ok', 100),
          mk('new-a-partial', 'assistant', 'working', 200, false),
          mk('new-a', 'assistant', 'final answer', 300)
        ]
      })

    const adapter = new TodayAdapter()
    const incoming: IncomingMessage[] = []
    adapter.onMessage((m) => incoming.push(m))

    const promise = adapter.sendMessage({
      userMessageId: 'msg-1',
      conversationId: 'bot-1',
      accountId: 'acc_today',
      text: 'ok',
      sessionId: 'thread-1'
    })
    await vi.advanceTimersByTimeAsync(0)
    // Only the old baseline + first (stale) poll happened so far: nothing delivered yet.
    expect(incoming).toEqual([])
    await vi.advanceTimersByTimeAsync(1500)
    const receipt = await promise
    expect(receipt).toMatchObject({ sessionId: 'thread-1' })
    expect(incoming.map((m) => m.text)).toEqual(['final answer'])
    expect(bridge.messages).toHaveBeenCalledTimes(3)
    await adapter.disconnect('acc_today')
  })

  it('surfaces expired tokens as not-connected instead of polling until timeout', async () => {
    bridge.sendMessage.mockResolvedValue({
      ok: true,
      threadId: 'thread-401',
      messageId: 'm-401',
      clientMessageId: 'client-401'
    })
    bridge.messages
      .mockResolvedValueOnce({ ok: true, messages: [] })
      .mockResolvedValueOnce({ ok: false, status: 401, message: 'expired token' })

    const adapter = new TodayAdapter()
    const promise = adapter.sendMessage({
      userMessageId: 'msg-401',
      conversationId: 'bot-401',
      accountId: 'acc_401',
      text: 'hello',
      sessionId: 'thread-401'
    })
    const error = await promise.catch((e) => e)
    expect(error).toBeInstanceOf(AdapterError)
    expect(error.code).toBe('not-connected')
    await adapter.disconnect('acc_401')
  })

  it('aborts the reply poll and always clears typing on Stop', async () => {
    bridge.sendMessage.mockResolvedValue({
      ok: true,
      threadId: 'thread-abort',
      messageId: 'm-abort',
      clientMessageId: 'client-abort'
    })
    bridge.messages.mockResolvedValue({ ok: true, messages: [] })

    const adapter = new TodayAdapter()
    const events: AdapterEvent[] = []
    adapter.subscribe((event) => events.push(event))
    const controller = new AbortController()
    const promise = adapter.sendMessage({
      userMessageId: 'msg-abort',
      conversationId: 'bot-abort',
      accountId: 'acc_abort',
      text: 'hello',
      sessionId: 'thread-abort',
      signal: controller.signal,
      onAccepted: () => controller.abort()
    })
    const error = await promise.catch((e) => e)
    expect(error?.name).toBe('AbortError')
    const typing = events.filter((e) => e.type === 'typing')
    expect(typing.length).toBeGreaterThanOrEqual(2)
    expect((typing.at(-1) as { isTyping: boolean }).isTyping).toBe(false)
    await adapter.disconnect('acc_abort')
  })

  it('does not mark non-final replies as seen, so the final message arrives on a later poll', async () => {
    bridge.authStatus.mockResolvedValue({
      accountId: 'acc_poll',
      signedIn: true,
      displayName: 'Poller',
      threadId: 'thread-p'
    })
    const base = Date.now()
    const old = { id: 'old-a', threadId: 'thread-p', role: 'assistant', content: 'old', isFinal: true, createdAt: new Date(base - 60_000).toISOString() }
    const partial = { id: 'partial-a', threadId: 'thread-p', role: 'assistant', content: 'partial', isFinal: false, createdAt: new Date(base + 1000).toISOString() }
    const final = { ...partial, content: 'final text', isFinal: true }
    bridge.rpc
      .mockResolvedValueOnce({ ok: true, data: { data: [old] } })
      .mockResolvedValueOnce({ ok: true, data: { data: [old, partial] } })
      .mockResolvedValueOnce({ ok: true, data: { data: [old, final] } })

    const adapter = new TodayAdapter()
    const incoming: IncomingMessage[] = []
    adapter.onMessage((m) => incoming.push(m))
    await adapter.connect('acc_poll')
    await vi.advanceTimersByTimeAsync(0)
    expect(incoming).toEqual([])

    await vi.advanceTimersByTimeAsync(15_000)
    expect(incoming).toEqual([])

    await vi.advanceTimersByTimeAsync(15_000)
    expect(incoming.map((m) => m.text)).toEqual(['final text'])
    await adapter.disconnect('acc_poll')
  })
})
