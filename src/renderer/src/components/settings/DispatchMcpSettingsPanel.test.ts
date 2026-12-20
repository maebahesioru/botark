import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchMcpBridge, DispatchMcpStateView } from '@shared/dispatchMcp'
import { ErrorBoundary } from '@/components/ui/ErrorBoundary'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import type { Bot, BotAccount } from '@/types'
import { DispatchMcpSettingsPanel } from './DispatchMcpSettingsPanel'
import { SettingsView } from './SettingsView'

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
  checked: boolean
  type: string
  dispatchEvent: (event: unknown) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function makeBot(id: string, platformId: Bot['platformId'], accountId: string, selectedAgentId?: string): Bot {
  return {
    id,
    name: platformId === 'grok' ? 'Research Grok' : 'My Dot',
    emoji: '',
    description: '',
    platformId,
    groupId: 'g1',
    accountIds: [accountId],
    activeAccountId: accountId,
    ...(selectedAgentId ? { selectedAgentId } : {}),
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
}

function makeAccount(id: string, platformId: BotAccount['platformId'], displayName: string): BotAccount {
  return { id, platformId, status: 'online', handle: `@${id}`, displayName }
}

function baseState(): DispatchMcpStateView {
  return {
    config: {
      allowedTargets: [{ accountId: 'acc_grok_1', agentId: 'agent_cached' }],
      confirmEachTask: true,
      hasToken: false
    },
    runtime: { running: false }
  }
}

describe('DispatchMcpSettingsPanel render stability (#218)', () => {
  const originalLocale = usePrefsStore.getState().locale
  let container: TestNode
  let root: Root
  let renderCount = 0
  let consoleError: ReturnType<typeof vi.spyOn>

  function renderPanel() {
    renderCount = 0
    function CountedPanel() {
      renderCount += 1
      return createElement(DispatchMcpSettingsPanel)
    }
    return createElement(
      ErrorBoundary,
      { surface: '管理控制台', resetKey: 'settings', children: createElement(CountedPanel) }
    )
  }

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'zh' })
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    root = createRoot(container as unknown as Element)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
    consoleError.mockRestore()
    Reflect.deleteProperty(window, 'electron')
    flushWorkspacePersistence()
    usePrefsStore.setState({ locale: originalLocale })
  })

  it('opens for a Dot-only user (no Grok bots) without React #185 maximum update depth loop', async () => {
    const state = baseState()
    const request = vi.fn<DispatchMcpBridge['request']>(async () => ({ ...state, agents: [] }))
    Object.assign(window, { electron: { dispatchMcp: { request } } })
    useBotStore.setState({
      bots: [makeBot('bot_dot_1', 'dot', 'acc_dot_1')],
      accounts: { acc_dot_1: makeAccount('acc_dot_1', 'dot', 'Dot User') },
      settingsOpen: true,
      settingsTab: 'dispatch-mcp'
    })

    await act(async () => {
      root.render(renderPanel())
      await Promise.resolve()
    })

    expect(request).toHaveBeenCalledWith({ op: 'getState' })
    expect(request).toHaveBeenCalledWith({ op: 'listAgents' })
    expect(container.textContent).toContain('跨平台调度 / MCP 连接器')
    expect(container.textContent).toContain('暂未发现 Grok Bot 智能体')
    expect(container.textContent).not.toContain('管理控制台渲染异常')
    expect(renderCount).toBeLessThan(10)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('renders cached Grok bots and catalog agents and survives unrelated store updates without re-render loops', async () => {
    const state = baseState()
    const request = vi.fn<DispatchMcpBridge['request']>(async (req) => {
      if (req.op === 'listAgents') {
        return {
          ...state,
          agents: [
            {
              accountId: 'acc_grok_1',
              agentId: 'agent_remote',
              id: 'acc_grok_1:agent_remote',
              name: 'Remote Coder',
              description: 'Codes things',
              accountLabel: '@grok_team'
            }
          ]
        }
      }
      return state
    })
    Object.assign(window, { electron: { dispatchMcp: { request } } })
    useBotStore.setState({
      bots: [
        makeBot('bot_dot_1', 'dot', 'acc_dot_1'),
        makeBot('bot_grok_1', 'grok', 'acc_grok_1', 'agent_cached')
      ],
      accounts: {
        acc_dot_1: makeAccount('acc_dot_1', 'dot', 'Dot User'),
        acc_grok_1: makeAccount('acc_grok_1', 'grok', 'Grok User')
      },
      settingsOpen: true,
      settingsTab: 'dispatch-mcp'
    })

    await act(async () => {
      root.render(renderPanel())
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Remote Coder')
    expect(container.textContent).toContain('Research Grok')
    const checkboxes = allNodes(container).filter(
      (node) => node.nodeName === 'INPUT' && node.type === 'checkbox'
    )
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes.filter((node) => node.checked)).toHaveLength(1)

    const settledRenders = renderCount
    await act(async () => {
      useBotStore.setState((s) => ({ typing: { ...s.typing, bot_dot_1: true } }))
      usePrefsStore.setState({ locale: 'en' })
    })

    expect(container.textContent).toContain('Cross-platform dispatch (MCP connector)')
    expect(container.textContent).not.toContain('管理控制台渲染异常')
    expect(renderCount - settledRenders).toBeLessThan(5)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('navigates from General settings to 「跨平台调度 / MCP 连接器」 via SettingsView without ErrorBoundary fallback', async () => {
    const state = baseState()
    const request = vi.fn<DispatchMcpBridge['request']>(async () => ({ ...state, agents: [] }))
    Object.assign(window, {
      electron: {
        dispatchMcp: { request },
        updates: { version: async () => '0.22.1' }
      }
    })
    useBotStore.setState({
      bots: [makeBot('bot_dot_1', 'dot', 'acc_dot_1')],
      accounts: { acc_dot_1: makeAccount('acc_dot_1', 'dot', 'Dot User') },
      settingsOpen: true,
      settingsTab: 'general'
    })

    await act(async () => {
      root.render(
        createElement(
          ErrorBoundary,
          { surface: '管理控制台', resetKey: 'settings', children: createElement(SettingsView) }
        )
      )
      await Promise.resolve()
    })

    const navButton = allNodes(container).find(
      (node) => node.nodeName === 'BUTTON' && node.textContent.includes('跨平台调度 / MCP 连接器')
    )
    expect(navButton).toBeDefined()

    await act(async () => {
      navButton!.dispatchEvent(new Event('click', { bubbles: true }))
      await Promise.resolve()
    })

    expect(useBotStore.getState().settingsTab).toBe('dispatch-mcp')
    expect(container.textContent).toContain('允许委派的 Grok Bot 智能体')
    expect(container.textContent).toContain('连接器地址与访问令牌')
    expect(container.textContent).not.toContain('管理控制台渲染异常')
    expect(consoleError).not.toHaveBeenCalled()
  })
})
