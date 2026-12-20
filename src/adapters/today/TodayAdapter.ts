import { getBotHubBridge } from '../meta-muse/electronBridge'
import {
  AdapterError,
  type AdapterEvent,
  type AdapterListener,
  type ConnectionStatus,
  type IncomingMessage,
  type OutgoingMessage,
  type PlatformAccount,
  type PlatformAdapter,
  type SendReceipt,
  type Unsubscribe
} from '../types'
import type { TodayBridge } from '@shared/bridge'

const POLL_INTERVAL_MS = 1500
const REPLY_TIMEOUT_MS = 120_000

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Today (today.ai) personal-agent adapter.
 *
 * Credentials are imported from the Today desktop app's provisioned
 * credential file (see main/today/todayClient.ts). Sending posts to
 * `POST /v1/messages` and the assistant reply is read back from
 * `GET /v1/messages?threadId=…` until a final assistant message appears.
 */
export class TodayAdapter implements PlatformAdapter {
  readonly id = 'today' as const
  readonly name = 'Today'

  private readonly accounts = new Map<string, PlatformAccount>()
  private readonly statuses = new Map<string, ConnectionStatus>()
  private readonly listeners = new Set<AdapterListener>()
  private readonly threadByAccount = new Map<string, string>()
  private readonly seenMessageIds = new Map<string, Set<string>>()
  private readonly baselineMessageIds = new Map<string, Set<string>>()
  private readonly pollTimers = new Map<string, ReturnType<typeof setInterval>>()

  private bridge(): TodayBridge {
    const bridge = getBotHubBridge()?.today
    if (!bridge) throw new AdapterError('not-connected', 'Today bridge unavailable (Electron main required)')
    return bridge
  }

  async listAccounts(): Promise<PlatformAccount[]> {
    try {
      const list = await this.bridge().listAccounts()
      const live = new Set<string>()
      for (const item of list) {
        if (!item.signedIn) {
          this.accounts.delete(item.accountId)
          continue
        }
        live.add(item.accountId)
        this.accounts.set(item.accountId, {
          id: item.accountId,
          platformId: 'today',
          displayName: item.displayName ?? 'Today',
          handle: item.handle ?? item.accountId
        })
      }
      // Cleared / revoked accounts disappear from the vault list: prune them here too.
      for (const id of [...this.accounts.keys()]) {
        if (!live.has(id)) {
          this.accounts.delete(id)
          this.clearPolling(id)
          this.statuses.delete(id)
          this.seenMessageIds.delete(id)
          this.baselineMessageIds.delete(id)
        }
      }
      return [...this.accounts.values()]
    } catch {
      return []
    }
  }

  async connect(accountId: string): Promise<ConnectionStatus> {
    const status = await this.bridge().authStatus(accountId)
    if (status.signedIn && status.displayName) {
      this.accounts.set(accountId, {
        id: accountId,
        platformId: 'today',
        displayName: status.displayName,
        handle: status.handle ?? accountId
      })
    }
    const next: ConnectionStatus = status.signedIn ? 'online' : 'offline'
    this.setStatus(accountId, next, status.detail)
    if (status.signedIn) {
      if (status.threadId) this.threadByAccount.set(accountId, status.threadId)
      this.startPolling(accountId)
    }
    return next
  }

  async disconnect(accountId: string): Promise<void> {
    this.clearPolling(accountId)
    this.setStatus(accountId, 'offline')
  }

  private clearPolling(accountId: string): void {
    const timer = this.pollTimers.get(accountId)
    if (timer) clearInterval(timer)
    this.pollTimers.delete(accountId)
  }

  /** Import the Today desktop credential into this BotArk account. */
  async openLogin(accountId: string): Promise<ConnectionStatus> {
    const status = await this.bridge().openLogin(accountId)
    if (!status.signedIn) {
      this.emit({ type: 'login', accountId, signedIn: false })
      this.setStatus(accountId, 'offline', status.detail)
      throw new AdapterError('not-connected', status.detail ?? 'No Today credential found')
    }
    this.accounts.set(accountId, {
      id: accountId,
      platformId: 'today',
      displayName: status.displayName ?? 'Today',
      handle: status.handle ?? accountId
    })
    this.emit({
      type: 'login',
      accountId,
      signedIn: true,
      handle: status.handle,
      displayName: status.displayName
    })
    this.setStatus(accountId, 'online')
    return 'online'
  }

  async cancelLogin(accountId: string): Promise<void> {
    try {
      await this.bridge().cancelLogin?.(accountId)
    } catch {
      /* ignore */
    }
  }

  async sendMessage(message: OutgoingMessage): Promise<SendReceipt> {
    message.signal?.throwIfAborted()
    const bridge = this.bridge()
    // Watermark before sending: only messages newer than this baseline can be replies to this turn.
    const baselineIds = new Set<string>()
    if (message.sessionId) {
      try {
        const pre = await bridge.messages({ accountId: message.accountId, threadId: message.sessionId })
        if (pre.ok) for (const m of pre.messages) baselineIds.add(m.id)
      } catch {
        /* best effort */
      }
    }
    const sentAtMs = Date.now()
    const sent = await bridge.sendMessage({
      accountId: message.accountId,
      text: message.text,
      threadId: message.sessionId
    })
    if (!sent.ok) {
      throw new AdapterError(sent.status === 401 ? 'not-connected' : 'network', sent.message)
    }
    const acceptedAt = Date.now()
    this.threadByAccount.set(message.accountId, sent.threadId)
    this.startPolling(message.accountId)
    message.onAccepted?.()
    this.setStatus(message.accountId, 'busy')
    this.emit({
      type: 'typing',
      conversationId: message.conversationId,
      sessionId: sent.threadId,
      accountId: message.accountId,
      isTyping: true
    })

    const deadline = Date.now() + REPLY_TIMEOUT_MS
    try {
      let replied = false
      while (Date.now() < deadline) {
        message.signal?.throwIfAborted()
        const res = await bridge.messages({ accountId: message.accountId, threadId: sent.threadId })
        if (!res.ok && res.status === 401) {
          throw new AdapterError('not-connected', res.message)
        }
        if (res.ok) {
          const list = [...res.messages].sort(
            (a, b) => (Date.parse(a.createdAt ?? '') || 0) - (Date.parse(b.createdAt ?? '') || 0)
          )
          const fresh = list.filter(
            (m) =>
              !baselineIds.has(m.id) &&
              (Date.parse(m.createdAt ?? '') || 0) >= sentAtMs - 5000
          )
          const byClient = fresh.findIndex(
            (m) =>
              m.role === 'user' &&
              ((m.clientMessageId && m.clientMessageId === sent.clientMessageId) ||
                m.id === sent.messageId)
          )
          let userIndex = byClient
          if (userIndex < 0) {
            const text = message.text.trim()
            for (let i = fresh.length - 1; i >= 0; i--) {
              if (fresh[i].role === 'user' && fresh[i].content.trim() === text) {
                userIndex = i
                break
              }
            }
          }
          // 202-accepted sends can be polled before the user turn is visible. Never
          // fall back to "any fresh assistant message" — that could surface an old reply.
          const reply =
            userIndex >= 0
              ? fresh
                  .slice(userIndex + 1)
                  .filter((m) => /^(assistant|bot)$/i.test(m.role) && m.isFinal && m.content.trim())
                  .at(-1)
              : undefined
          if (reply) {
            replied = true
            this.publishReply(message, sent.threadId, reply.id, reply.content.trim())
            return { messageId: sent.messageId, acceptedAt, sessionId: sent.threadId }
          }
        }
        await sleep(POLL_INTERVAL_MS, message.signal)
      }
      if (!replied) {
        this.emit({
          type: 'typing',
          conversationId: message.conversationId,
          sessionId: sent.threadId,
          accountId: message.accountId,
          isTyping: false
        })
        this.setStatus(message.accountId, 'online')
        return { messageId: sent.messageId, acceptedAt, sessionId: sent.threadId, noReply: true }
      }
      return { messageId: sent.messageId, acceptedAt, sessionId: sent.threadId }
    } finally {
      this.emit({
        type: 'typing',
        conversationId: message.conversationId,
        sessionId: sent.threadId,
        accountId: message.accountId,
        isTyping: false
      })
      this.setStatus(message.accountId, 'online')
    }
  }

  private publishReply(message: OutgoingMessage, threadId: string, id: string, text: string): void {
    const delivered = this.seenMessageIds.get(message.accountId)
    if (delivered?.has(id)) return
    this.markSeen(message.accountId, id)
    const incoming: IncomingMessage = {
      id: `today_${id}`,
      conversationId: message.conversationId,
      accountId: message.accountId,
      text,
      createdAt: Date.now()
    }
    this.emit({
      type: 'typing',
      conversationId: message.conversationId,
      sessionId: threadId,
      accountId: message.accountId,
      isTyping: false
    })
    this.emit({ type: 'message', message: incoming })
  }

  private markSeen(accountId: string, messageId: string): void {
    let set = this.seenMessageIds.get(accountId)
    if (!set) {
      set = new Set()
      this.seenMessageIds.set(accountId, set)
    }
    set.add(messageId)
  }

  /** Poll the Today thread for proactive assistant pushes (not only replies to our sends). */
  private startPolling(accountId: string): void {
    if (this.pollTimers.has(accountId)) return
    const timer = setInterval(() => void this.pollThread(accountId), 15_000)
    timer.unref?.()
    this.pollTimers.set(accountId, timer)
    void this.pollThread(accountId)
  }

  private async pollThread(accountId: string): Promise<void> {
    try {
      // Today proactive pushes land in fresh threads with no user message, so scan
      // the account-wide recent message feed rather than only the last thread.
      const res = (await this.bridge().rpc({
        accountId,
        op: 'call',
        method: 'GET',
        path: '/v1/messages',
        query: { limit: '100' }
      })) as { ok: boolean; data?: { data?: Array<{ id: string; threadId?: string; role: string; content?: string; isFinal?: boolean; createdAt?: string }> } }
      if (!res.ok) return
      const list = [...(res.data?.data ?? [])].sort(
        (a, b) => (Date.parse(a.createdAt ?? '') || 0) - (Date.parse(b.createdAt ?? '') || 0)
      )
      let delivered = this.seenMessageIds.get(accountId)
      const deliverable = (m: {
        role: string
        isFinal?: boolean
        content?: string
      }): boolean =>
        /^(assistant|bot)$/i.test(m.role) && m.isFinal !== false && Boolean((m.content ?? '').trim())
      let baseline = this.baselineMessageIds.get(accountId)
      if (!baseline) {
        // First poll captures a baseline: do not replay old history as new pushes.
        // Non-final / in-flight assistant rows are left unseen so their final form can arrive.
        baseline = new Set(list.filter(deliverable).map((m) => m.id))
        this.baselineMessageIds.set(accountId, baseline)
        if (!delivered) {
          delivered = new Set()
          this.seenMessageIds.set(accountId, delivered)
        }
        return
      }
      if (!delivered) {
        delivered = new Set()
        this.seenMessageIds.set(accountId, delivered)
      }
      for (const m of list) {
        if (baseline.has(m.id) || delivered.has(m.id)) continue
        if (!deliverable(m)) continue
        // Only mark a reply as delivered once its final text is actually emitted.
        delivered.add(m.id)
        const incoming: IncomingMessage = {
          id: `today_${m.id}`,
          conversationId: accountId,
          sessionId: m.threadId ?? this.threadByAccount.get(accountId),
          accountId,
          text: (m.content ?? '').trim(),
          createdAt: Date.parse(m.createdAt ?? '') || Date.now()
        }
        this.emit({ type: 'message', message: incoming })
      }
    } catch {
      /* transient poll failures are ignored */
    }
  }

  getStatus(accountId: string): ConnectionStatus {
    return this.statuses.get(accountId) ?? 'offline'
  }

  subscribe(listener: AdapterListener): Unsubscribe {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onMessage(listener: (message: IncomingMessage) => void): Unsubscribe {
    return this.subscribe((event) => {
      if (event.type === 'message') listener(event.message)
    })
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        console.error('[today] listener failed', error)
      }
    }
  }

  private setStatus(accountId: string, status: ConnectionStatus, detail?: string): void {
    this.statuses.set(accountId, status)
    this.emit({ type: 'status', accountId, status, detail })
  }
}

export function createTodayAdapter(): TodayAdapter {
  return new TodayAdapter()
}
