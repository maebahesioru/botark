import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import type { BotAccount } from '@/types'
import { WorkspaceCanvas } from '@/components/canvas/WorkspaceCanvas'
import { useQuotaSnapshotStore } from './quotaSnapshotStore'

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
    value = ''

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeNode) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.tagName = nodeName
      this.ownerDocument = ownerDocument
    }

    get options(): FakeNode[] {
      return this.childNodes.filter((child) => child.nodeName === 'OPTION')
    }

    get parentElement(): FakeNode | null {
      return this.parentNode?.nodeType === 1 ? this.parentNode : null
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

    getAttribute(name: string): string | null {
      return this.attributes[name] ?? null
    }

    hasAttribute(name: string): boolean {
      return Object.hasOwn(this.attributes, name)
    }

    addEventListener(type: string, listener: (event: FakeEvent) => void) {
      ;(this.listeners[type] ??= []).push(listener)
    }

    removeEventListener(type: string, listener: (event: FakeEvent) => void) {
      this.listeners[type] = (this.listeners[type] ?? []).filter((fn) => fn !== listener)
    }

    dispatchEvent(event: FakeEvent): boolean {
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
      let cursor = other
      while (cursor) {
        if (cursor === this) return true
        cursor = cursor.parentNode
      }
      return false
    }

    focus() {
      ;(this.ownerDocument as unknown as { activeElement: FakeNode }).activeElement = this
    }

    blur() {
      const doc = this.ownerDocument as unknown as { activeElement: FakeNode; body: FakeNode }
      if (doc.activeElement === this) doc.activeElement = doc.body
    }

    createElement(tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createElementNS(_ns: string, tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, '#text', this.ownerDocument)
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
  Object.assign(doc, { documentElement: html, body, activeElement: body, visibilityState: 'visible' })

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true
    }
  }
  Object.assign(doc, { defaultView: win })
  const storage = new Map<string, string>()
  const localStorage = {
    get length() {
      return storage.size
    },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(String(key), String(value))
    },
    removeItem: (key: string) => {
      storage.delete(key)
    },
    clear: () => {
      storage.clear()
    }
  }
  win.localStorage = localStorage
  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage,
    Event: FakeEvent,
    HTMLElement: FakeNode,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true
  })
})

vi.mock('@/components/ui/Avatar', () => ({
  BotAvatar: () => createElement('span'),
  AccountAvatar: () => createElement('span')
}))
vi.mock('@/rooms/RoomAvatarCluster', () => ({
  RoomAvatarCluster: () => createElement('span')
}))
vi.mock('@/components/ui/SegmentedControl', () => ({
  SegmentedControl: () => createElement('div')
}))
vi.mock('@/components/canvas/useWorkspaceApprovals', () => ({
  useWorkspaceApprovals: () => ({ approvals: [], decide: vi.fn() })
}))
vi.mock('@/components/canvas/NeedsYouCard', () => ({
  NeedsYouCard: () => createElement('div')
}))
vi.mock('@/components/canvas/WorkingNowCard', () => ({
  WorkingNowCard: () => createElement('div')
}))
vi.mock('@/components/canvas/ArtifactsGallery', () => ({
  ArtifactsGallery: () => createElement('div')
}))

function acct(id: string, platformId: BotAccount['platformId'], overrides: Partial<BotAccount> = {}): BotAccount {
  return { id, platformId, displayName: id, handle: `@${id}`, status: 'online', ...overrides }
}

const NOW = 1_800_000_000_000
const originalLocale = usePrefsStore.getState().locale

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  usePrefsStore.setState({ locale: 'en' })
  useQuotaSnapshotStore.getState().reset()
  useBotStore.setState({ bots: [], accounts: {}, messages: {}, typing: {}, activity: {}, canvasOpen: true })
})

afterEach(() => {
  flushWorkspacePersistence()
  usePrefsStore.setState({ locale: originalLocale })
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (window as unknown as { electron?: unknown }).electron
})

describe('quotaSnapshotStore auto-load gating and WorkspaceCanvas subscription (#6)', () => {
  it('records attemptedAt before fetch and backs off failing Antigravity/Dot RPCs across status flips', async () => {
    let observedAttemptedAtDuringFetch: number | undefined
    const agyRpc = vi.fn(async () => {
      observedAttemptedAtDuringFetch = useQuotaSnapshotStore.getState().attemptedAt?.['agy-1']
      throw new Error('HTTP 503 unavailable')
    })
    const dotRpc = vi.fn(async () => ({ ok: false as const, status: 500, message: 'boom' }))
    ;(window as unknown as { electron: unknown }).electron = {
      antigravity: { rpc: agyRpc },
      dot: { rpc: dotRpc }
    }

    const agy = acct('agy-1', 'antigravity')
    await useQuotaSnapshotStore.getState().loadAccount(agy)
    expect(agyRpc).toHaveBeenCalledTimes(1)
    expect(observedAttemptedAtDuringFetch).toBe(NOW)

    vi.setSystemTime(NOW + 5_000)
    await useQuotaSnapshotStore.getState().loadAccount({ ...agy, status: 'busy' })
    vi.setSystemTime(NOW + 10_000)
    await useQuotaSnapshotStore.getState().loadAccount({ ...agy, status: 'online' })
    expect(agyRpc).toHaveBeenCalledTimes(1)

    const dot = acct('dot-1', 'dot')
    await useQuotaSnapshotStore.getState().loadAccount(dot)
    expect(dotRpc).toHaveBeenCalledTimes(1)
    vi.setSystemTime(NOW + 15_000)
    await useQuotaSnapshotStore.getState().loadAccount({ ...dot, status: 'busy' })
    expect(dotRpc).toHaveBeenCalledTimes(1)

    // After the 60s failure backoff expires, auto-load retries; manual refresh bypasses backoff immediately.
    vi.setSystemTime(NOW + 61_000)
    await useQuotaSnapshotStore.getState().loadAccount(agy)
    expect(agyRpc).toHaveBeenCalledTimes(2)
    vi.setSystemTime(NOW + 62_000)
    await useQuotaSnapshotStore.getState().refreshAccounts([dot])
    expect(dotRpc).toHaveBeenCalledTimes(2)
  })

  it('skips pending accounts during auto-load', async () => {
    const agyRpc = vi.fn(async () => ({ ok: true as const, status: 200, data: { models: [] } }))
    ;(window as unknown as { electron: unknown }).electron = { antigravity: { rpc: agyRpc } }
    await useQuotaSnapshotStore.getState().loadAccount(acct('agy-pending', 'antigravity', { pending: true }))
    expect(agyRpc).not.toHaveBeenCalled()
  })

  it('registers only one muse.onEvent subscription when WorkspaceCanvas mounts both panels', async () => {
    const onEvent = vi.fn(() => () => {})
    ;(window as unknown as { electron: unknown }).electron = {
      muse: { getQuota: vi.fn(async () => null), refreshQuota: vi.fn(), onEvent }
    }
    useBotStore.setState({
      bots: [
        {
          id: 'muse-1', name: 'Muse', emoji: '', description: '', platformId: 'meta-muse', groupId: 'g1',
          accountIds: ['m1'], activeAccountId: 'm1', memory: [], notes: '', createdAt: 1, unread: 0
        }
      ],
      accounts: { m1: acct('m1', 'meta-muse') }
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(createElement(WorkspaceCanvas))
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Live runs')
    expect(container.textContent).toContain('Quota')
    expect(onEvent).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
    })
    document.body.removeChild(container)
  })
})
