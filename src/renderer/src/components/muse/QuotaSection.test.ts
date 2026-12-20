import { act, createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MuseMainEvent, MuseQuotaSnapshot } from '@shared/ipc'
import { cleanSidebarError } from '@/lib/sidebarCompat'
import { usePrefsStore } from '@/store/prefsStore'
import { QuotaSection } from './QuotaSection'
import {
  createQuotaRequestGate,
  describeMuseQuotaError,
  resolveQuotaView,
  sanitizeQuotaErrorMessage,
  type QuotaViewState
} from './quotaDisplay'

const botStoreState = vi.hoisted(() => ({
  accounts: {} as Record<string, { status?: string }>
}))

vi.hoisted(() => {
  class FakeEvent {
    type: string
    bubbles: boolean
    defaultPrevented = false
    propagationStopped = false
    target: unknown = null
    currentTarget: unknown = null

    constructor(type: string, init: { bubbles?: boolean } = {}) {
      this.type = type
      this.bubbles = init.bubbles ?? true
    }

    preventDefault() {
      this.defaultPrevented = true
    }

    stopPropagation() {
      this.propagationStopped = true
    }
  }

  class FakeNode {
    nodeType: number
    nodeName: string
    tagName: string
    namespaceURI = 'http://www.w3.org/1999/xhtml'
    ownerDocument: FakeNode
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    nodeValue = ''
    attributes: Record<string, string> = {}
    listeners: Record<string, Array<(event: FakeEvent) => void>> = {}
    style: Record<string, unknown> & { setProperty: (name: string, value: string) => void } = Object.assign(
      {},
      {
        setProperty(this: Record<string, unknown>, name: string, value: string) {
          this[name] = value
        }
      }
    )
    disabled = false
    type = 'button'

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeNode) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.tagName = nodeName
      this.ownerDocument = ownerDocument
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return this.parentNode.childNodes[index + 1] ?? null
    }

    get textContent(): string {
      return this.childNodes.map((child) => (child.nodeType === 3 ? child.nodeValue : child.textContent)).join('')
    }

    set textContent(next: string) {
      for (const child of this.childNodes) child.parentNode = null
      this.childNodes = []
      if (next !== '') this.appendChild(this.ownerDocument.createTextNode(next))
    }

    appendChild(child: FakeNode): FakeNode {
      return this.insertBefore(child, null)
    }

    insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
      if (child.parentNode) child.parentNode.removeChild(child)
      const index = ref ? this.childNodes.indexOf(ref) : -1
      this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child)
      child.parentNode = this
      return child
    }

    removeChild(child: FakeNode): FakeNode {
      const index = this.childNodes.indexOf(child)
      if (index >= 0) this.childNodes.splice(index, 1)
      child.parentNode = null
      return child
    }

    setAttribute(name: string, value: unknown) {
      this.attributes[name] = String(value)
      if (name === 'disabled') this.disabled = true
    }

    removeAttribute(name: string) {
      delete this.attributes[name]
      if (name === 'disabled') this.disabled = false
    }

    addEventListener(type: string, listener: (event: FakeEvent) => void) {
      ;(this.listeners[type] ??= []).push(listener)
    }

    removeEventListener(type: string, listener: (event: FakeEvent) => void) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((fn) => fn !== listener)
    }

    dispatchEvent(event: FakeEvent): boolean {
      if (this.disabled && event.type === 'click') return false
      event.target = this
      const path: FakeNode[] = []
      let cursor: FakeNode | null = this
      while (cursor) {
        path.push(cursor)
        cursor = cursor.parentNode
      }
      for (const node of path) {
        event.currentTarget = node
        for (const listener of [...(node.listeners[event.type] ?? [])]) listener.call(node, event)
        if (event.propagationStopped) break
      }
      return !event.defaultPrevented
    }

    contains(other: FakeNode | null): boolean {
      let cursor: FakeNode | null = other
      while (cursor) {
        if (cursor === this) return true
        cursor = cursor.parentNode
      }
      return false
    }

    createElement(tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this)
    }

    createElementNS(_ns: string, tag: string): FakeNode {
      return new FakeNode(1, tag, this)
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text', this)
      node.nodeValue = String(text)
      return node
    }
  }

  const doc = new FakeNode(9, '#document', null as unknown as FakeNode)
  doc.ownerDocument = doc
  const html = doc.createElement('html')
  const body = doc.createElement('body')
  html.appendChild(body)
  doc.appendChild(html)
  Object.assign(doc, { documentElement: html, body, activeElement: body, visibilityState: 'visible', hasFocus: () => false })

  const storage = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(String(key), String(value)) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => { storage.clear() }
  }
  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    localStorage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true }
  }
  Object.assign(doc, { defaultView: win })
  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage,
    Event: FakeEvent,
    HTMLIFrameElement: win.HTMLIFrameElement,
    HTMLElement: FakeNode,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true
  })
})

vi.mock('@/store/botStore', () => ({
  useBotStore: <T,>(selector: (state: typeof botStoreState) => T): T => selector(botStoreState)
}))

const originalLocale = usePrefsStore.getState().locale

afterEach(() => {
  usePrefsStore.setState({ locale: originalLocale })
  botStoreState.accounts = {}
  vi.useRealTimers()
  delete (window as unknown as { electron?: unknown }).electron
})

function failedSnapshot(overrides: Partial<MuseQuotaSnapshot>): MuseQuotaSnapshot {
  return {
    fetchedAt: Date.now(),
    stale: false,
    success: false,
    subscription: null,
    ...overrides
  }
}

describe('Muse quota sidebar error surfacing (Issue #162)', () => {
  it('no longer swallows quota failures that generic sidebar compat hid as undefined', () => {
    usePrefsStore.setState({ locale: 'zh' })
    const cases: Array<[Partial<MuseQuotaSnapshot>, string]> = [
      [
        { error: 'quota: fetchSubscriptionAction unavailable (HTTP 404)', errorCode: 'action_not_found', errorStatus: 404 },
        'Muse 额度接口已更新'
      ],
      [
        { error: 'quota: not signed in (401)', errorCode: 'signed_out', errorStatus: 401 },
        'Muse 登录状态已失效'
      ],
      [
        { error: 'Sign in to muse.ai first', errorCode: 'signed_out' },
        'Muse 登录状态已失效'
      ],
      [
        { error: 'quota: blocked by Muse security check (HTTP 403)', errorCode: 'challenge', errorStatus: 403 },
        'Muse 安全验证拦截了额度请求（HTTP 403）'
      ],
      [
        { error: 'quota: request timed out', errorCode: 'timeout' },
        '获取 Muse 额度超时'
      ],
      [
        { error: 'quota: HTTP 503', errorCode: 'http', errorStatus: 503 },
        '获取 Muse 额度失败（HTTP 503）'
      ]
    ]

    for (const [patch, expected] of cases) {
      const snap = failedSnapshot(patch)
      if (patch.errorCode === 'action_not_found' || patch.errorCode === 'signed_out') {
        expect(cleanSidebarError(snap.error)).toBeUndefined()
      }
      expect(describeMuseQuotaError(snap)).toContain(expected)
    }
  })

  it('maps legacy string-only errors and raw IPC rejections without leaking internal wrappers or secrets', () => {
    usePrefsStore.setState({ locale: 'zh' })
    expect(describeMuseQuotaError('quota: fetchSubscriptionAction unavailable (HTTP 404)')).toContain('Muse 额度接口已更新')
    expect(describeMuseQuotaError('quota: not signed in (403)')).toContain('Muse 登录状态已失效')
    expect(
      describeMuseQuotaError(
        new Error("Error invoking remote method 'bothub:muse:quota:refresh': MuseGatewayError: Muse account proxy updated")
      )
    ).toBe('Muse 连接正在更新，请稍后重试')

    const dirty =
      "Error invoking remote method 'bothub:muse:quota:refresh': Error: hatch_sess=secret-cookie-value Bearer tok.secret.value eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    const sanitized = sanitizeQuotaErrorMessage(dirty)
    expect(sanitized).not.toContain('Error invoking remote method')
    expect(sanitized).not.toContain('secret-cookie-value')
    expect(sanitized).not.toContain('tok.secret.value')
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9')
  })

  it('localizes quota error states in English and Japanese', () => {
    const snap = failedSnapshot({
      error: 'quota: blocked by Muse security check (HTTP 403)',
      errorCode: 'challenge',
      errorStatus: 403
    })
    usePrefsStore.setState({ locale: 'en' })
    expect(describeMuseQuotaError(snap)).toBe(
      'Muse security check blocked the usage request (HTTP 403). Complete it in the web session and retry.'
    )
    usePrefsStore.setState({ locale: 'ja' })
    const ja = describeMuseQuotaError(snap)
    expect(ja).toContain('Muse')
    expect(ja).toContain('(HTTP 403)')
    expect(ja).not.toContain('安全验证')
  })

  it('returns undefined for healthy snapshots without errors', () => {
    expect(describeMuseQuotaError(failedSnapshot({ success: true }))).toBeUndefined()
    expect(describeMuseQuotaError(undefined)).toBeUndefined()
  })
})

describe('Muse quota per-account view isolation and refresh sequencing', () => {
  it('never exposes account A snapshot or error while rendering account B', () => {
    const view: QuotaViewState = {
      accountId: 'acc_a',
      snap: failedSnapshot({
        success: true,
        subscription: {
          tier: { tierId: 'pro', name: 'Account A Plan', tierCode: 'PRO', isPaid: true, rank: 1 },
          usage: { state: 'METERED', percentUsed: 88, resetsAt: null, quotaStatus: 'SUFFICIENT' },
          statusSubtitle: null,
          usageRowLabel: null,
          usageRowValueLabel: null,
          usageRowFooter: null,
          billingSubtitle: null,
          topupBalance: null,
          topupTotal: null,
          topupRowLabel: null,
          topupRowValueLabel: null,
          topupEligible: null,
          entryPointCtaLabel: 'Upgrade'
        }
      }),
      error: 'stale error A'
    }
    expect(resolveQuotaView(view, 'acc_a').snap?.subscription?.tier.name).toBe('Account A Plan')
    expect(resolveQuotaView(view, 'acc_b')).toEqual({ snap: null, error: undefined })
  })

  it('drops late responses from an older refresh or a previously selected account', () => {
    const gate = createQuotaRequestGate()
    const slowAccountA = gate.begin()
    gate.invalidate() // user switched to account B
    const fastAccountB = gate.begin()

    expect(gate.isCurrent(slowAccountA)).toBe(false)
    expect(gate.isCurrent(fastAccountB)).toBe(true)

    const manualRefreshB = gate.begin()
    expect(gate.isCurrent(fastAccountB)).toBe(false)
    expect(gate.isCurrent(manualRefreshB)).toBe(true)
  })

  it('renders sign-in prompt for offline accounts and unavailable state for online accounts', () => {
    usePrefsStore.setState({ locale: 'zh' })
    botStoreState.accounts = {
      acc_offline: { status: 'offline' },
      acc_online: { status: 'online' }
    }
    const offlineHtml = renderToStaticMarkup(createElement(QuotaSection, { accountId: 'acc_offline' }))
    expect(offlineHtml).toContain('额度管理')
    expect(offlineHtml).toContain('请先登录 Muse 账号')

    const onlineHtml = renderToStaticMarkup(createElement(QuotaSection, { accountId: 'acc_online' }))
    expect(onlineHtml).toContain('用量不可用')
    expect(onlineHtml).toContain('前往 Muse 查看')
  })
})

describe('Muse quota sidebar stuck-loading regressions (Issue #221)', () => {
  const actionNotFoundSnapshot = () =>
    failedSnapshot({
      error: 'quota: fetchSubscriptionAction unavailable (HTTP 404)',
      errorCode: 'action_not_found',
      errorStatus: 404
    })

  async function mountQuotaSection(accountId: string) {
    const { createRoot } = await import('react-dom/client')
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const render = async () => {
      await act(async () => {
        root.render(createElement(QuotaSection, { accountId }))
        await Promise.resolve()
      })
    }
    await render()
    return {
      container,
      render,
      unmount: async () => {
        await act(async () => { root.unmount() })
        document.body.removeChild(container)
      }
    }
  }

  it('clears "正在加载用量…" and exposes "前往 Muse 查看" when a terminal quota event arrives while refresh IPC is still pending', async () => {
    usePrefsStore.setState({ locale: 'zh' })
    botStoreState.accounts = { acc_muse: { status: 'online' } }
    const listeners = new Set<(event: MuseMainEvent) => void>()
    const openExternal = vi.fn(async () => ({ ok: true as const }))
    ;(window as unknown as { electron: unknown }).electron = {
      muse: {
        getQuota: vi.fn(async () => actionNotFoundSnapshot()),
        refreshQuota: vi.fn(() => new Promise<MuseQuotaSnapshot>(() => {})),
        onEvent: vi.fn((fn: (event: MuseMainEvent) => void) => {
          listeners.add(fn)
          return () => { listeners.delete(fn) }
        }),
        openExternal
      }
    }

    const mounted = await mountQuotaSection('acc_muse')
    try {
      expect(mounted.container.textContent).toContain('Muse 额度接口已更新')
      expect(mounted.container.textContent).toContain('正在加载用量…')

      await act(async () => {
        for (const fn of listeners) fn({ type: 'quota', accountId: 'acc_muse', snapshot: actionNotFoundSnapshot() })
      })

      expect(mounted.container.textContent).toContain('Muse 额度接口已更新')
      expect(mounted.container.textContent).not.toContain('正在加载用量…')
      expect(mounted.container.textContent).toContain('前往 Muse 查看')
    } finally {
      await mounted.unmount()
    }
  })

  it('clears the loading state when the account goes offline while a refresh is still in flight', async () => {
    usePrefsStore.setState({ locale: 'zh' })
    botStoreState.accounts = { acc_muse: { status: 'online' } }
    ;(window as unknown as { electron: unknown }).electron = {
      muse: {
        getQuota: vi.fn(async () => actionNotFoundSnapshot()),
        refreshQuota: vi.fn(() => new Promise<MuseQuotaSnapshot>(() => {})),
        onEvent: vi.fn(() => () => {})
      }
    }

    const mounted = await mountQuotaSection('acc_muse')
    try {
      expect(mounted.container.textContent).toContain('正在加载用量…')
      botStoreState.accounts = { acc_muse: { status: 'offline' } }
      await mounted.render()
      expect(mounted.container.textContent).not.toContain('正在加载用量…')
    } finally {
      await mounted.unmount()
    }
  })

  it('times out a hung refresh IPC instead of leaving "正在加载用量…" forever', async () => {
    vi.useFakeTimers()
    usePrefsStore.setState({ locale: 'zh' })
    botStoreState.accounts = { acc_muse: { status: 'online' } }
    ;(window as unknown as { electron: unknown }).electron = {
      muse: {
        getQuota: vi.fn(async () => actionNotFoundSnapshot()),
        refreshQuota: vi.fn(() => new Promise<MuseQuotaSnapshot>(() => {})),
        onEvent: vi.fn(() => () => {})
      }
    }

    const mounted = await mountQuotaSection('acc_muse')
    try {
      expect(mounted.container.textContent).toContain('正在加载用量…')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(35_000)
      })
      expect(mounted.container.textContent).not.toContain('正在加载用量…')
      expect(mounted.container.textContent).toContain('前往 Muse 查看')
    } finally {
      await mounted.unmount()
    }
  })
})
