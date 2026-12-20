import type { Session } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { HarkConversationSyncState, readHarkStream, watchHarkConversationSync } from './harkClient'

const { sessionFetch } = vi.hoisted(() => ({ sessionFetch: vi.fn<typeof fetch>() }))
vi.mock('electron', () => ({ session: { fromPartition: () => ({ fetch: sessionFetch }) } }))
vi.mock('../webContentsViewManager', () => ({ partitionForAccount: (id: string) => id }))
vi.mock('../muse/accountProxy', () => ({ applyProxyToPartition: vi.fn() }))
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, value?: unknown, opts?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => {
      if (opts?.signal?.aborted) return reject(opts.signal.reason)
      const onAbort = () => {
        clearTimeout(timer)
        reject(opts?.signal?.reason)
      }
      const timer = setTimeout(() => {
        opts?.signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }, ms)
      opts?.signal?.addEventListener('abort', onAbort, { once: true })
    })
}))

afterEach(() => sessionFetch.mockReset())

const snapshot = (messages: Array<Record<string, unknown>>) => JSON.stringify({ type: 'snapshot', data: { messages } })
const patch = (id: string, fields: Record<string, unknown>) => JSON.stringify({
  type: 'patches', data: [{ op: 'message_update', id, fields }]
})
const encodeEvent = (frame: string) => new TextEncoder().encode(`data: ${frame}\n\n`)

function openStream(frames: string[] = []) {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(controller) { stream = controller; for (const frame of frames) stream.enqueue(encodeEvent(frame)) },
    cancel
  })
  return { stream, cancel, response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }) }
}

it('decodes split SSE records for the selected conversation and ignores heartbeat events', async () => {
  const chunks = ['event: ping\r\ndata: beat\r\n\r\ndata: {"text":"', 'line"}\ndata: part two\n\n']
  const fetch = vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      for (const part of chunks) controller.enqueue(new TextEncoder().encode(part))
      controller.close()
    }
  }), { headers: { 'Content-Type': 'text/event-stream' } }))
  const frames: string[] = []
  await readHarkStream({ fetch } as unknown as Session, 'fixture/thread', 'manager', 'initial',
    new AbortController().signal, (frame) => frames.push(frame))
  expect(frames).toEqual(['{"text":"line"}\npart two'])
  const url = new URL((fetch.mock.calls as unknown as [string][])[0]![0])
  expect(url.searchParams.get('conversationId')).toBe('fixture/thread')
})

it('keeps the current browser frame in the selected conversation as Hark updates its activity window', async () => {
  const { currentHarkBrowser } = await import('@shared/harkBrowserPreview')
  const state = new HarkConversationSyncState()
  state.applyFrame(JSON.stringify({ type: 'snapshot', data: {
    windows: { w: { panels: [
      { dispatchId: 'browser', kind: 'browser', status: 'active', title: 'Schedule', screenshot: { key: 'frame1' } },
      { dispatchId: 'old', kind: 'browser', status: 'completed', screenshot: { key: 'old-frame' } }
    ] } }
  } }))
  expect(currentHarkBrowser(state.extractPanels())).toMatchObject({ label: 'Schedule', screenshotKey: 'frame1' })
  state.applyFrame(JSON.stringify({ type: 'patches', data: [{
    op: 'panel_update', id: 'w', dispatchId: 'browser', fields: { screenshot: { key: 'frame2' } }
  }] }))
  expect(currentHarkBrowser(state.extractPanels())?.screenshotKey).toBe('frame2')
  state.applyFrame(JSON.stringify({ type: 'snapshot', data: {} }))
  expect(currentHarkBrowser(state.extractPanels())).toBeNull()
})

it('uses only SSE while it is live and honours the exact response ID and explicit job status', async () => {
  const sse = openStream([snapshot([
    { id: 'other', role: 'assistant', content: 'other send', jobStatus: 'completed' },
    { id: 'target', role: 'assistant', content: 'partial', isStreaming: false, jobStatus: 'running' }
  ])])
  sessionFetch.mockResolvedValueOnce(sse.response)
  const onUpdate = vi.fn()
  const reply = watchHarkConversationSync('account', 'project', { responseMessageId: 'target', onUpdate })
  await vi.waitFor(() => expect(onUpdate).toHaveBeenCalledOnce())
  expect(onUpdate.mock.calls[0]?.[0]).toMatchObject({ id: 'target', content: 'partial' })
  expect(onUpdate.mock.calls[0]?.[2]).toBe(false)
  expect(sessionFetch).toHaveBeenCalledOnce()
  sse.stream.enqueue(encodeEvent(patch('target', { content: 'final reply', jobStatus: 'completed', isStreaming: true })))
  await expect(reply).resolves.toMatchObject({ outcome: 'completed', reply: { id: 'target', content: 'final reply' } })
  expect(onUpdate.mock.calls.filter((call) => call[2])).toHaveLength(1)
  expect(sse.cancel).toHaveBeenCalledOnce()
  expect(sessionFetch).toHaveBeenCalledOnce()
})

it('cancels idle SSE before polling and keeps a lagging poll snapshot from rolling back live text', async () => {
  const sse = openStream([snapshot([{ id: 'target', content: 'long live reply', jobStatus: 'running' }])])
  sessionFetch.mockResolvedValueOnce(sse.response).mockImplementationOnce(async () => {
    expect(sse.cancel).toHaveBeenCalledOnce()
    return Response.json({ frames: [
      snapshot([{ id: 'target', content: 'long live', jobStatus: 'running' }]),
      patch('target', { content: 'long live reply finished', jobStatus: 'completed' })
    ] })
  })
  const texts: string[] = []
  await expect(watchHarkConversationSync('account', 'project', {
    responseMessageId: 'target', idleTimeoutMs: 25, onUpdate: (message) => texts.push(message.content)
  })).resolves.toMatchObject({ outcome: 'completed' })
  expect(texts).toEqual(['long live reply', 'long live reply', 'long live reply finished'])
  expect(sessionFetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/api/sync/conversation', '/api/sync/poll'])
})

it('returns timeout without taking another send’s completed reply', async () => {
  const sse = openStream([snapshot([{ id: 'other', content: 'wrong send', jobStatus: 'completed' }])])
  sessionFetch.mockResolvedValueOnce(sse.response)
  const onUpdate = vi.fn()
  await expect(watchHarkConversationSync('account', 'project', {
    responseMessageId: 'missing', timeoutMs: 30, onUpdate
  })).resolves.toEqual({ reply: null, outcome: 'timed-out' })
  expect(onUpdate).not.toHaveBeenCalled()
  expect(sessionFetch).toHaveBeenCalledOnce()
})

it.each(['cancelled', 'failed'] as const)('does not publish partial text as done on %s jobs', async (jobStatus) => {
  sessionFetch.mockResolvedValueOnce(openStream([snapshot([{ id: 'target', content: 'partial', jobStatus }])]).response)
  const onUpdate = vi.fn()
  await expect(watchHarkConversationSync('account', 'project', { responseMessageId: 'target', onUpdate }))
    .resolves.toMatchObject({ reply: null, outcome: jobStatus })
  expect(onUpdate).not.toHaveBeenCalled()
})

it('cancels the fallback retry wait when the observer aborts', async () => {
  sessionFetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  const controller = new AbortController()
  const reply = watchHarkConversationSync('account', 'project', { signal: controller.signal })
  await vi.waitFor(() => expect(sessionFetch).toHaveBeenCalledTimes(2))
  const fallback = sessionFetch.mock.calls[1]?.[1]?.signal
  controller.abort()
  await expect(reply).resolves.toMatchObject({ outcome: 'cancelled', reply: null })
  expect(fallback?.aborted).toBe(true)
  expect(sessionFetch).toHaveBeenCalledTimes(2)
})

it('does not mutate the caller-supplied afterMessageIds set when skipping blank completed placeholders', async () => {
  const sse = openStream([snapshot([
    { id: 'seed', role: 'assistant', content: 'Earlier', jobStatus: 'completed' },
    { id: 'blank', role: 'assistant', content: '', jobStatus: 'completed' },
    { id: 'real', role: 'assistant', content: 'Actual reply', jobStatus: 'completed' }
  ])])
  sessionFetch.mockResolvedValueOnce(sse.response)
  const callerIds = new Set(['seed'])
  await expect(watchHarkConversationSync('account', 'project', { afterMessageIds: callerIds }))
    .resolves.toMatchObject({ outcome: 'completed', reply: { id: 'real', content: 'Actual reply' } })
  expect([...callerIds]).toEqual(['seed'])
})

it('does not invalidate project history for narration-only frames', () => {
  const state = new HarkConversationSyncState()
  state.applyFrame(snapshot([{ id: 'one', content: 'hello' }]))
  const before = state.historyRevision
  expect(state.applyFrame(patch('one', { narration: 'Thinking' }))).toBe(true)
  expect(state.applyFrame(JSON.stringify({ type: 'patches', data: [{ op: 'active_activity_set', value: 'Working' }] }))).toBe(true)
  expect(state.historyRevision).toBe(before)
  expect(state.activeActivity).toBe('Working')
})

it('advances the fallback poll cursor even when a poll response has no frames array', async () => {
  vi.useFakeTimers()
  try {
    const sse = openStream()
    sessionFetch.mockResolvedValueOnce(sse.response)
      .mockResolvedValueOnce(Response.json({ cursor: 'c1', floor: 'f1' }))
      .mockResolvedValueOnce(Response.json({
        cursor: 'c2',
        floor: 'f1',
        frames: [patch('target', { content: 'incremental done', jobStatus: 'completed' })]
      }))

    const watched = watchHarkConversationSync('account', 'project', {
      responseMessageId: 'target', idleTimeoutMs: 15
    })
    await vi.advanceTimersByTimeAsync(1_300)
    await expect(watched).resolves.toMatchObject({ outcome: 'completed', reply: { id: 'target', content: 'incremental done' } })

    const pollUrls = sessionFetch.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname === '/api/sync/poll')
    expect(pollUrls).toHaveLength(2)
    expect(pollUrls[0]!.searchParams.get('first')).toBe('1')
    expect(pollUrls[1]!.searchParams.get('first')).toBeNull()
    expect(pollUrls[1]!.searchParams.get('cursor')).toBe('c1')
    expect(pollUrls[1]!.searchParams.get('floor')).toBe('f1')
  } finally {
    vi.useRealTimers()
  }
})

it('backs off on transient poll failures and stops immediately on 401 instead of polling until timeout', async () => {
  vi.useFakeTimers()
  try {
    sessionFetch.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
    await expect(watchHarkConversationSync('account', 'project', {
      responseMessageId: 'target', timeoutMs: 60_000
    })).rejects.toMatchObject({ name: 'HarkApiError', status: 401 })
    expect(sessionFetch).toHaveBeenCalledOnce()

    sessionFetch.mockReset()
    const controller = new AbortController()
    sessionFetch.mockImplementation(async () => new Response(null, { status: 503 }))
    const watched = watchHarkConversationSync('account', 'project', {
      responseMessageId: 'target', timeoutMs: 60_000, signal: controller.signal
    })
    const pollCalls = () => sessionFetch.mock.calls.filter(([url]) => String(url).includes('/api/sync/poll')).length
    // Each pollHarkConversation GET retries 503 twice inside harkFetch (350ms + 700ms = 1.05s).
    await vi.advanceTimersByTimeAsync(1_100)
    expect(pollCalls()).toBe(3)
    // Round 2 waits 1.2s after round 1 finished (starts at ~2.25s, finishes at ~3.3s).
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pollCalls()).toBe(3)
    await vi.advanceTimersByTimeAsync(1_250)
    expect(pollCalls()).toBe(6)
    // Round 3 backs off to 2.4s: still waiting at +1.5s, fires by +2.5s.
    await vi.advanceTimersByTimeAsync(1_500)
    expect(pollCalls()).toBe(6)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pollCalls()).toBeGreaterThan(6)
    controller.abort()
    await expect(watched).resolves.toMatchObject({ outcome: 'cancelled' })
  } finally {
    vi.useRealTimers()
  }
})
