import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchMcpBridge, DispatchMcpStateView } from '@shared/dispatchMcp'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import type { Bot, BotAccount } from '@/types'
import { DispatchMcpSettingsPanel } from './DispatchMcpSettingsPanel'

// react-dom/client caches DOM availability at import time, so install the
// minimal Node host before static imports evaluate.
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
    checked = false
    type = ''
    private currentValue = ''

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
    }

    removeAttribute(name: string) {
      delete this.attributes[name]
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
      this.dispatchEvent(new FakeEvent('click'))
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
  Object.assign(doc, { documentElement: html, body, activeElement: body })

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    addEventListener() {},
    removeEventListener() {}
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
    IS_REACT_ACT_ENVIRONMENT: true
  })
})

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
  disabled: boolean
  dispatchEvent: (event: unknown) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function findAlert(root: TestNode): TestNode | undefined {
  return allNodes(root).find((node) => node.attributes['role'] === 'alert')
}

function findButton(root: TestNode, label: string): TestNode | undefined {
  return allNodes(root).find((node) => node.nodeName === 'BUTTON' && node.textContent.includes(label))
}

function makeGrokBot(): Bot {
  return {
    id: 'bot_grok_1',
    name: 'Research Grok',
    emoji: '',
    description: '',
    platformId: 'grok',
    groupId: 'g1',
    accountIds: ['acc_grok_1'],
    activeAccountId: 'acc_grok_1',
    selectedAgentId: 'agent_cached',
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
}

function makeGrokAccount(): BotAccount {
  return { id: 'acc_grok_1', platformId: 'grok', status: 'online', handle: '@grok_team', displayName: 'Grok User' }
}

function baseState(runtime: DispatchMcpStateView['runtime']): DispatchMcpStateView {
  return {
    config: {
      allowedTargets: [{ accountId: 'acc_grok_1', agentId: 'agent_cached' }],
      confirmEachTask: false,
      hasToken: true
    },
    runtime
  }
}

describe('DispatchMcpSettingsPanel runtime error surfacing', () => {
  const originalLocale = usePrefsStore.getState().locale
  const originalBots = useBotStore.getState().bots
  const originalAccounts = useBotStore.getState().accounts
  const originalSettingsOpen = useBotStore.getState().settingsOpen
  const originalSettingsTab = useBotStore.getState().settingsTab
  let container: TestNode
  let root: Root

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'en' })
    useBotStore.setState({
      bots: [makeGrokBot()],
      accounts: { acc_grok_1: makeGrokAccount() },
      settingsOpen: true,
      settingsTab: 'dispatch-mcp'
    })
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
    flushWorkspacePersistence()
    usePrefsStore.setState({ locale: originalLocale })
    useBotStore.setState({
      bots: originalBots,
      accounts: originalAccounts,
      settingsOpen: originalSettingsOpen,
      settingsTab: originalSettingsTab
    })
  })

  async function mountPanel(request: DispatchMcpBridge['request']) {
    Object.assign(window, { electron: { dispatchMcp: { request } } })
    await act(async () => {
      root.render(createElement(DispatchMcpSettingsPanel))
      await Promise.resolve()
    })
  }

  async function clickButton(label: string) {
    const button = findButton(container, label)
    expect(button, `expected button "${label}"`).toBeDefined()
    expect(button!.disabled).toBe(false)
    await act(async () => {
      button!.dispatchEvent(new Event('click', { bubbles: true }))
      await Promise.resolve()
    })
  }

  it('surfaces runtime.error from getState on mount and clears it after a successful start', async () => {
    const autostartError = 'listen EADDRINUSE: address already in use 127.0.0.1:18765'
    const request = vi.fn<DispatchMcpBridge['request']>(async (req) => {
      if (req.op === 'start') {
        return { ...baseState({ running: true, mcpUrl: 'http://127.0.0.1:18765/mcp' }), token: 'ui-session-token' }
      }
      return baseState({ running: false, error: autostartError })
    })

    await mountPanel(request)

    expect(request).toHaveBeenCalledWith({ op: 'getState' })
    expect(findAlert(container)?.textContent).toContain(autostartError)

    await clickButton('Enable connector')

    expect(request).toHaveBeenCalledWith({ op: 'start' })
    expect(findAlert(container)).toBeUndefined()
    expect(container.textContent).not.toContain(autostartError)
  })

  it('surfaces runtime.error from getState while running and clears it after a successful stop', async () => {
    const runtimeError = 'cloudflared tunnel exited unexpectedly'
    const request = vi.fn<DispatchMcpBridge['request']>(async (req) => {
      if (req.op === 'stop') return baseState({ running: false })
      return baseState({ running: true, mcpUrl: 'http://127.0.0.1:18765/mcp', error: runtimeError })
    })

    await mountPanel(request)

    expect(findAlert(container)?.textContent).toContain(runtimeError)

    await clickButton('Stop connector')

    expect(request).toHaveBeenCalledWith({ op: 'stop' })
    expect(findAlert(container)).toBeUndefined()
    expect(container.textContent).not.toContain(runtimeError)
  })

  it('omits the alert when getState has no runtime.error and surfaces then clears a failed start retry', async () => {
    const startError = 'listen EADDRINUSE: address already in use 127.0.0.1:18766'
    let startAttempts = 0
    const request = vi.fn<DispatchMcpBridge['request']>(async (req) => {
      if (req.op === 'start') {
        startAttempts += 1
        if (startAttempts === 1) return baseState({ running: false, error: startError })
        return { ...baseState({ running: true, mcpUrl: 'http://127.0.0.1:18766/mcp' }), token: 'retried-token' }
      }
      return baseState({ running: false })
    })

    await mountPanel(request)
    expect(findAlert(container)).toBeUndefined()

    await clickButton('Enable connector')
    expect(findAlert(container)?.textContent).toContain(startError)

    await clickButton('Enable connector')
    expect(findAlert(container)).toBeUndefined()
  })
})
