import { afterEach, expect, it, vi } from 'vitest'
import { CueAdapter } from '../../adapters/cue/CueAdapter'
import type { CueTurnEvent } from '../../adapters/cue/events'
import type { CueRpcRequest, CueRpcResponse } from '@shared/ipc'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('correlates immediate Cue acceptance and emits authoritative final replies with tools and media', async () => {
  let emit!: (event: CueTurnEvent) => void
  let finish!: (response: CueRpcResponse) => void
  const rpc = vi.fn(
    (_request: CueRpcRequest & { requestId?: string }) =>
      new Promise<CueRpcResponse>((resolve) => {
        finish = resolve
      })
  )
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: (listener: typeof emit) => {
          emit = listener
          return () => undefined
        },
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  const accepted = vi.fn()
  const listener = vi.fn()
  adapter.subscribe(listener)
  const accountId = 'fixture'
  const send = adapter.sendMessage({
    accountId,
    conversationId: 'bot',
    sessionId: 'session',
    text: 'Hello',
    attachments: [{ id: 'a1', name: 'pic.png', size: 4, mimeType: 'image/png', dataBase64: 'dGVzdA==' }],
    onAccepted: accepted
  })
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce())
  expect(rpc.mock.calls[0]![0]).toMatchObject({
    op: 'sendMessage',
    attachments: [{ id: 'a1', name: 'pic.png', mimeType: 'image/png', dataBase64: 'dGVzdA==' }]
  })
  const requestId = rpc.mock.calls[0]![0].requestId!
  const echo = { type: 'accepted', accountId, requestId, sessionId: 'session' } as const
  emit({ ...echo, requestId: 'unrelated' })
  expect(accepted).not.toHaveBeenCalled()
  emit(echo)
  emit(echo)
  expect(accepted).toHaveBeenCalledOnce()
  finish({
    ok: true,
    data: {
      sessionId: 'session',
      replies: [
        {
          id: 'reply',
          text: 'Fixed',
          tools: [{ id: 't1', name: 'shell', status: 'completed' }],
          media: [{ kind: 'image', path: 'https://files.manuscdn.com/x.png', name: 'x.png' }]
        }
      ]
    }
  })
  await send
  expect(accepted).toHaveBeenCalledOnce()
  expect(listener).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'message',
      message: expect.objectContaining({
        id: 'reply',
        text: 'Fixed',
        authoritative: true,
        tools: [{ id: 't1', name: 'shell', status: 'completed' }],
        media: [{ kind: 'image', path: 'https://files.manuscdn.com/x.png', name: 'x.png' }]
      })
    })
  )
})

it('immediately triggers stopRun and aborts pending sendMessage when signal aborts', async () => {
  const rpc = vi.fn((req: CueRpcRequest & { requestId?: string }) => {
    if (req.op === 'stopRun') {
      return Promise.resolve({ ok: true, data: { stopped: true } } as CueRpcResponse)
    }
    return new Promise<CueRpcResponse>(() => {
      /* never resolves unless aborted */
    })
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: () => () => undefined,
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  const controller = new AbortController()
  const send = adapter.sendMessage({
    accountId: 'acc_abort',
    conversationId: 'bot_1',
    sessionId: 'sess_1',
    agentId: 'ag_1',
    text: 'Slow task',
    signal: controller.signal
  })
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce())
  controller.abort()
  await expect(send).rejects.toThrow('Aborted')
  expect(rpc).toHaveBeenCalledWith(
    expect.objectContaining({
      accountId: 'acc_abort',
      op: 'stopRun',
      sessionId: 'sess_1',
      agentId: 'ag_1'
    })
  )
  expect(adapter.getStatus('acc_abort')).toBe('online')
})

it('settles cleanly on 499 user cancel without setting account error', async () => {
  const rpc = vi.fn(async (req: CueRpcRequest): Promise<CueRpcResponse> => {
    if (req.op === 'sendMessage') {
      return { ok: false, status: 499, code: 'cancelled', message: 'Cue 运行已停止' }
    }
    return { ok: true, data: { stopped: true } }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: () => () => undefined,
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  const receipt = await adapter.sendMessage({
    accountId: 'acc_stop',
    conversationId: 'bot_stop',
    sessionId: 'sess_stop',
    text: 'Run'
  })
  expect(receipt.sessionId).toBe('sess_stop')
  expect(adapter.getStatus('acc_stop')).toBe('online')
})

it('clears cached agents, conversation bindings, and approvals when Cue credentials change or sign out', async () => {
  let emit!: (event: CueTurnEvent) => void
  const rpc = vi.fn(async (req: CueRpcRequest): Promise<CueRpcResponse> => {
    if (req.op === 'listAgents') {
      return { ok: true, data: [{ id: 'agent_alice', name: 'Alice Agent', sessionId: 'sess_alice' }] }
    }
    return { ok: true, data: { sessionId: req.op === 'sendMessage' ? req.sessionId ?? 'resolved' : 'resolved' } }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: (listener: typeof emit) => { emit = listener; return () => undefined },
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  emit({ type: 'auth', accountId: 'acc_switch', signedIn: true, accountSlot: 'alice', handle: 'alice@example.com' })
  await adapter.refreshAgents('acc_switch')
  adapter.bindConversationAgent('bot_conv', 'agent_alice', 'acc_switch')
  emit({
    type: 'approvals',
    accountId: 'acc_switch',
    pending: [{ id: 'appr_alice', status: 'pending', title: 'Alice approval', approvalType: 'cue', raw: {} }]
  } as CueTurnEvent)
  expect(adapter.listCachedAgents('acc_switch')).toHaveLength(1)
  await expect(adapter.listApprovals('acc_switch')).resolves.toHaveLength(1)

  // Switching to a different Cue identity in the same slot must not reuse Alice's agent/session.
  emit({ type: 'auth', accountId: 'acc_switch', signedIn: true, accountSlot: 'bob', handle: 'bob@example.com' })
  expect(adapter.listCachedAgents('acc_switch')).toEqual([])
  expect(adapter.getBoundAgentId('acc_switch', 'bot_conv')).toBeUndefined()
  await expect(adapter.listApprovals('acc_switch')).resolves.toEqual([])

  await adapter.sendMessage({ accountId: 'acc_switch', conversationId: 'bot_conv', text: 'Hello Bob' })
  const sendReq = rpc.mock.calls.map(([req]) => req).find((req): req is Extract<CueRpcRequest, { op: 'sendMessage' }> => req.op === 'sendMessage')
  expect(sendReq?.agentId).not.toBe('agent_alice')
  expect(sendReq?.sessionId).not.toBe('sess_alice')

  await adapter.refreshAgents('acc_switch')
  emit({ type: 'auth', accountId: 'acc_switch', signedIn: false })
  expect(adapter.listCachedAgents('acc_switch')).toEqual([])
  expect(adapter.getBoundAgentId('acc_switch', 'bot_conv')).toBeUndefined()
})

it.each([false, true])('surfaces agents_quota_exhausted as an actionable quota error (accepted=%s) while keeping account online', async (emitAccepted) => {
  let emit!: (event: CueTurnEvent) => void
  const rpc = vi.fn(async (_req: CueRpcRequest & { requestId?: string }): Promise<CueRpcResponse> => {
    if (emitAccepted) {
      emit({ type: 'accepted', accountId: 'acc_quota', requestId: _req.requestId!, sessionId: 'sess_quota' })
    }
    return { ok: false, status: 429, code: 'agents_quota_exhausted', message: 'Cue 会话额度已用尽' }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: (listener: typeof emit) => { emit = listener; return () => undefined },
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  await expect(
    adapter.sendMessage({ accountId: 'acc_quota', conversationId: 'bot_quota', sessionId: 'sess_quota', text: 'hi' })
  ).rejects.toMatchObject({
    code: emitAccepted ? 'no-reply' : 'network',
    message: 'Cue 会话额度已用尽'
  })
  expect(adapter.getStatus('acc_quota')).toBe('online')
})

it('classifies post-acceptance stream failure as no-reply and post-acceptance abort as AbortError no-reply', async () => {
  let emit!: (event: CueTurnEvent) => void
  let finish!: (response: CueRpcResponse) => void
  const rpc = vi.fn((req: CueRpcRequest & { requestId?: string }) => {
    if (req.op === 'stopRun') return Promise.resolve({ ok: true, data: { stopped: true } } as CueRpcResponse)
    return new Promise<CueRpcResponse>((resolve) => { finish = resolve })
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: (listener: typeof emit) => { emit = listener; return () => undefined },
        rpc
      }
    }
  })
  const adapter = new CueAdapter()
  const accepted = vi.fn()
  const failing = adapter.sendMessage({ accountId: 'acc_pa', conversationId: 'bot', sessionId: 's1', text: 'Hi', onAccepted: accepted })
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce())
  const reqId = rpc.mock.calls[0]![0].requestId!
  emit({ type: 'accepted', accountId: 'acc_pa', requestId: reqId, sessionId: 's1' })
  expect(accepted).toHaveBeenCalledOnce()
  finish({ ok: false, status: 502, message: 'Socket dropped mid-turn' })
  await expect(failing).rejects.toMatchObject({ code: 'no-reply' })

  const controller = new AbortController()
  const aborting = adapter.sendMessage({
    accountId: 'acc_pa', conversationId: 'bot', sessionId: 's1', text: 'Again', signal: controller.signal
  })
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
  emit({ type: 'accepted', accountId: 'acc_pa', requestId: rpc.mock.calls[1]![0].requestId!, sessionId: 's1' })
  controller.abort()
  await expect(aborting).rejects.toMatchObject({ code: 'no-reply', name: 'AbortError' })
})

it.each([0, 429, 500, 503])('retries transient OpenAPI watchUntilReply failure (status %i) instead of abandoning an accepted turn', async (transientStatus) => {
  const rpc = vi.fn(async (req: CueRpcRequest): Promise<CueRpcResponse> => {
    if (req.op === 'sendMessage') {
      return { ok: true, data: { sessionId: 'task_1', awaitReply: true, afterMessageId: 'before_1' } }
    }
    if (req.op === 'watchUntilReply') {
      if (rpc.mock.calls.filter(([r]) => r.op === 'watchUntilReply').length === 1) {
        return { ok: false, status: transientStatus, message: 'transient failure' }
      }
      return { ok: true, data: { done: true, reply: { id: 'ans_1', text: 'Recovered answer' } } }
    }
    return { ok: true, data: {} }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: { onEvent: () => () => undefined, rpc }
    }
  })
  vi.useFakeTimers()
  try {
    const adapter = new CueAdapter()
    const messages: unknown[] = []
    adapter.onMessage((msg) => messages.push(msg))
    const send = adapter.sendMessage({ accountId: 'acc_oa', conversationId: 'bot', sessionId: 'task_1', text: 'Hi' })
    await vi.advanceTimersByTimeAsync(15_000)
    const receipt = await send
    expect(receipt.noReply).toBeUndefined()
    expect(messages).toEqual([expect.objectContaining({ id: 'ans_1', text: 'Recovered answer' })])
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  [{ ok: false, status: 502, code: 'turn_failed', message: 'Cue 执行出错，请在 Manus 中查看会话' }],
  [{ ok: false, status: 404, message: 'Task not found' }],
  [{ ok: false, status: 422, message: 'Invalid task state' }]
])('fails fast as no-reply on non-retryable OpenAPI poll failure (%o)', async (failure) => {
  const rpc = vi.fn(async (req: CueRpcRequest): Promise<CueRpcResponse> => {
    if (req.op === 'sendMessage') {
      return { ok: true, data: { sessionId: 'task_fail', awaitReply: true, afterMessageId: 'before_1' } }
    }
    if (req.op === 'watchUntilReply') return failure as CueRpcResponse
    return { ok: true, data: {} }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: { onEvent: () => () => undefined, rpc }
    }
  })
  vi.useFakeTimers()
  try {
    const adapter = new CueAdapter()
    const send = adapter.sendMessage({ accountId: 'acc_fail', conversationId: 'bot', sessionId: 'task_fail', text: 'Hi' })
    const rejected = expect(send).rejects.toMatchObject({ code: 'no-reply' })
    await vi.advanceTimersByTimeAsync(5_000)
    await rejected
    expect(rpc.mock.calls.filter(([r]) => r.op === 'watchUntilReply')).toHaveLength(1)
    expect(adapter.getStatus('acc_fail')).toBe('online')
  } finally {
    vi.useRealTimers()
  }
})

it('detects accountSlot switches even with an unchanged handle and keeps busy state on secondary window close', async () => {
  let emit!: (event: CueTurnEvent) => void
  const rpc = vi.fn(async (req: CueRpcRequest): Promise<CueRpcResponse> => {
    if (req.op === 'listAgents') {
      return { ok: true, data: [{ id: 'agent_shared_name', name: 'Agent', sessionId: 'sess_1' }] }
    }
    return { ok: true, data: {} }
  })
  vi.stubGlobal('window', {
    electron: {
      cue: {
        onEvent: (listener: typeof emit) => { emit = listener; return () => undefined },
        rpc,
        authStatus: async () => ({
          accountId: 'acc_slot', signedIn: true, handle: 'Cue用户', accountSlot: 'uid_alice'
        })
      }
    }
  })
  const adapter = new CueAdapter()
  await adapter.connect('acc_slot')
  adapter.bindConversationAgent('bot_slot', 'agent_shared_name', 'acc_slot')
  expect(adapter.listCachedAgents('acc_slot')).toHaveLength(1)

  // Same nickname/handle, different stable user ID: must invalidate caches.
  emit({ type: 'auth', accountId: 'acc_slot', signedIn: true, handle: 'Cue用户', accountSlot: 'uid_bob' })
  expect(adapter.listCachedAgents('acc_slot')).toEqual([])
  expect(adapter.getBoundAgentId('acc_slot', 'bot_slot')).toBeUndefined()

  // Same accountSlot authenticating via a different handle source (email vs nickname) must NOT wipe caches.
  await adapter.refreshAgents('acc_slot')
  adapter.bindConversationAgent('bot_slot', 'agent_shared_name', 'acc_slot')
  emit({ type: 'auth', accountId: 'acc_slot', signedIn: true, handle: 'bob@example.com', accountSlot: 'uid_bob' })
  expect(adapter.listCachedAgents('acc_slot')).toHaveLength(1)
  expect(adapter.getBoundAgentId('acc_slot', 'bot_slot')).toBe('agent_shared_name')

  // Closing a secondary login window while busy must not wipe caches or flip offline.
  emit({ type: 'activity', accountId: 'acc_slot', sessionId: 'sess_1', busy: true, activityCode: 'running' })
  expect(adapter.getStatus('acc_slot')).toBe('busy')
  emit({ type: 'auth', accountId: 'acc_slot', signedIn: false, windowClosed: true })
  expect(adapter.getStatus('acc_slot')).toBe('busy')
  expect(adapter.listCachedAgents('acc_slot')).toHaveLength(1)
})
