import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MuseProxyPoolItemView } from '@shared/ipc'
import {
  allNodes,
  clickNode,
  deferred,
  findButton,
  type TestNode
} from '@/components/info/fakeDom'
import { usePrefsStore } from '@/store/prefsStore'
import { indexBotsByAccount } from './PlatformAccountsSection'
import { ProxyPoolSection } from './ProxyPoolSection'

vi.hoisted(() => {
  class FakeEvent {
    type: string
    bubbles: boolean
    key: string
    keyCode: number
    isComposing: boolean
    defaultPrevented = false
    propagationStopped = false
    target: unknown = null
    currentTarget: unknown = null

    constructor(type: string, init: { bubbles?: boolean; key?: string; keyCode?: number; isComposing?: boolean } = {}) {
      this.type = type
      this.bubbles = init.bubbles ?? true
      this.key = init.key ?? ""
      this.keyCode = init.keyCode ?? 0
      this.isComposing = init.isComposing ?? false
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
    namespaceURI = "http://www.w3.org/1999/xhtml"
    ownerDocument: FakeNode
    parentNode: FakeNode | null = null
    childNodes: FakeNode[] = []
    nodeValue = ""
    attributes: Record<string, string> = {}
    dataset: Record<string, string> = {}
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
    checked = false
    type = "text"
    files: Array<{ text: () => Promise<string> }> = []
    private currentValue = ""

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeNode) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.tagName = nodeName
      this.ownerDocument = ownerDocument
    }

    get value(): string {
      return this.currentValue
    }

    set value(next: string) {
      this.currentValue = String(next)
    }

    get children(): FakeNode[] {
      return this.childNodes.filter((child) => child.nodeType === 1)
    }

    get firstChild(): FakeNode | null {
      return this.childNodes[0] ?? null
    }

    querySelector(_selector: string): FakeNode | null {
      return null
    }

    querySelectorAll(_selector: string): FakeNode[] {
      return []
    }

    getBoundingClientRect() {
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }
    }

    get nextSibling(): FakeNode | null {
      if (!this.parentNode) return null
      const index = this.parentNode.childNodes.indexOf(this)
      return this.parentNode.childNodes[index + 1] ?? null
    }

    get textContent(): string {
      return this.childNodes.map((child) => (child.nodeType === 3 ? child.nodeValue : child.textContent)).join("")
    }

    set textContent(next: string) {
      for (const child of this.childNodes) child.parentNode = null
      this.childNodes = []
      if (next !== "") this.appendChild(this.ownerDocument.createTextNode(next))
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
      if (name === "disabled") this.disabled = true
      if (name === "checked") this.checked = true
      if (name === "type") this.type = String(value)
    }

    removeAttribute(name: string) {
      delete this.attributes[name]
      if (name === "disabled") this.disabled = false
      if (name === "checked") this.checked = false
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
      let cursor: FakeNode | null = other
      while (cursor) {
        if (cursor === this) return true
        cursor = cursor.parentNode
      }
      return false
    }

    focus() {}
    blur() {}

    click() {
      if (!this.disabled) this.dispatchEvent(new FakeEvent("click"))
    }

    createElement(tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createElementNS(_ns: string, tag: string): FakeNode {
      return new FakeNode(1, tag.toUpperCase(), this.ownerDocument)
    }

    createTextNode(text: string): FakeNode {
      const node = new FakeNode(3, "#text", this.ownerDocument)
      node.nodeValue = String(text)
      return node
    }
  }

  const doc = new FakeNode(9, "#document", null as unknown as FakeNode)
  doc.ownerDocument = doc
  const html = doc.createElement("html")
  const body = doc.createElement("body")
  html.appendChild(body)
  doc.appendChild(html)
  Object.assign(doc, { documentElement: html, body, activeElement: body, oninput: undefined })

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    CompositionEvent: FakeEvent,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis)
  }
  Object.assign(doc, { defaultView: win })
  const storage = new Map<string, string>()
  const localStorage = {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(String(key), String(value)) },
    removeItem: (key: string) => { storage.delete(key) },
    clear: () => { storage.clear() }
  }
  win.localStorage = localStorage
  Object.assign(globalThis, {
    window: win,
    document: doc,
    localStorage,
    Event: FakeEvent,
    HTMLElement: FakeNode,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  })
})

function poolItem(id: string): MuseProxyPoolItemView {
  return { id, mode: 'socks5', host: '127.0.0.1', port: 1080, hasPassword: false }
}

describe('ProxyPoolSection destructive actions', () => {
  const originalLocale = usePrefsStore.getState().locale
  let container: TestNode
  let root: Root
  let setError: ReturnType<typeof vi.fn<(err: string | undefined) => void>>
  let setHint: ReturnType<typeof vi.fn<(hint: string | undefined) => void>>
  let setBusy: ReturnType<typeof vi.fn<(busy: boolean) => void>>

  function renderSection(pool: MuseProxyPoolItemView[], busy = false) {
    const setPool = vi.fn()
    const refresh = vi.fn(async () => {})
    const assignMuseProxies = vi.fn(async () => {})
    const activity = { busy, setBusy, setHint, setError }
    return createElement(ProxyPoolSection, {
      active: true,
      credentialRevision: 0,
      museAccountCount: 0,
      botsByAccountId: indexBotsByAccount([]),
      activity,
      proxyPool: {
        pool,
        accountProxies: {},
        setPool,
        refresh,
        invalidate: vi.fn(),
        clear: vi.fn(),
        assignMuseProxies
      }
    })
  }

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'en' })
    setError = vi.fn()
    setHint = vi.fn()
    setBusy = vi.fn()
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    root = createRoot(container as unknown as Element)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
    Reflect.deleteProperty(window, 'electron')
    usePrefsStore.setState({ locale: originalLocale })
  })

  it('surfaces removeProxyPoolItem IPC failures instead of throwing an unhandled rejection', async () => {
    const removeProxyPoolItem = vi.fn(async () => {
      throw new Error('EACCES: proxy pool store is read-only')
    })
    Object.assign(window, { electron: { muse: { removeProxyPoolItem } } })

    await act(async () => {
      root.render(renderSection([poolItem('p1')]))
      await Promise.resolve()
    })

    const removeBtn = allNodes(container).find((n) => n.nodeName === 'BUTTON' && n.attributes['title'] === 'Remove Proxy')!
    expect(removeBtn).toBeDefined()
    await clickNode(removeBtn)

    expect(removeProxyPoolItem).toHaveBeenCalledWith('p1')
    expect(setError).toHaveBeenCalledWith('EACCES: proxy pool store is read-only')
  })

  it('serializes Clear proxy pool clicks while busy and surfaces clearProxyPool failures', async () => {
    const slowClear = deferred<MuseProxyPoolItemView[]>()
    const clearProxyPool = vi.fn(() => slowClear.promise)
    Object.assign(window, { electron: { muse: { clearProxyPool } } })

    await act(async () => {
      root.render(renderSection([poolItem('p1')]))
      await Promise.resolve()
    })

    const clearBtn = findButton(container, 'Clear proxy pool')!
    expect(clearBtn).toBeDefined()
    await act(async () => {
      clearBtn.click()
    })
    expect(clearProxyPool).toHaveBeenCalledTimes(1)

    // Clicking again while the first clear is still in flight must not issue a duplicate IPC call.
    await act(async () => {
      clearBtn.click()
    })
    expect(clearProxyPool).toHaveBeenCalledTimes(1)

    await act(async () => {
      slowClear.reject(new Error('disk full'))
      try { await slowClear.promise } catch { /* expected */ }
    })
    expect(setError).toHaveBeenCalledWith('disk full')
  })
})
