import { act, cloneElement, createContext, createElement, Fragment, useContext, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import type { PlatformAdapter, PlatformId } from '@adapters/types'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import { AddBotDialog } from './AddBotDialog'

vi.hoisted(() => {
  class FakeEvent {
    type: string
    bubbles: boolean
    defaultPrevented = false
    propagationStopped = false
    target: unknown = null
    currentTarget: unknown = null
    relatedTarget: unknown = null
    key: string
    keyCode: number
    isComposing: boolean

    constructor(type: string, init: { key?: string; keyCode?: number; isComposing?: boolean; bubbles?: boolean } = {}) {
      this.type = type
      this.bubbles = init.bubbles ?? true
      this.key = init.key ?? ''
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
    type = 'text'
    maxLength = -1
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

    querySelector(): FakeNode | null {
      return null
    }

    querySelectorAll(): FakeNode[] {
      return []
    }

    closest(): FakeNode | null {
      return null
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
  Object.assign(doc, { documentElement: html, body, activeElement: body, oninput: undefined })

  const win: Record<string, unknown> = {
    document: doc,
    HTMLIFrameElement: class {},
    HTMLElement: FakeNode,
    Node: FakeNode,
    Event: FakeEvent,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true }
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

const DialogContext = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({
  open: false,
  onOpenChange: () => {}
})

vi.mock('@radix-ui/react-dialog', () => ({
  Root: ({ open = false, onOpenChange = () => {}, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }) =>
    createElement(DialogContext.Provider, { value: { open, onOpenChange } }, children),
  Portal: ({ children }: { children?: ReactNode }) => {
    const ctx = useContext(DialogContext)
    return ctx.open ? createElement(Fragment, null, children) : null
  },
  Overlay: (props: Record<string, unknown>) => createElement('div', props),
  Content: ({ children, onOpenAutoFocus: _oa, onCloseAutoFocus: _oc, ...props }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement('div', { role: 'dialog', 'data-state': 'open', ...props }, children),
  Title: ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => createElement('h2', props, children),
  Description: ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => createElement('p', props, children),
  Close: ({ asChild, children }: { asChild?: boolean; children?: ReactElement }) => {
    const ctx = useContext(DialogContext)
    if (asChild && children) return cloneElement(children, { onClick: () => ctx.onOpenChange(false) } as Record<string, unknown>)
    return createElement('button', { type: 'button', onClick: () => ctx.onOpenChange(false) }, children)
  }
}))

vi.mock('@/hooks/useMorphHeight', () => ({
  useMorphHeight: () => ({ ref: () => undefined, height: undefined })
}))
vi.mock('@/components/gemini/GeminiConnectForm', () => ({ GeminiConnectForm: () => null }))
vi.mock('@/components/dsbot/DsBotConnectForm', () => ({ DsBotConnectForm: () => null }))
vi.mock('@/components/orca/OrcaConnectForm', () => ({ OrcaConnectForm: () => null }))
vi.mock('./MuseBatchImport', () => ({ MuseBatchImport: () => null }))
vi.mock('@/lib/avatarImage', () => ({ avatarFromFile: vi.fn() }))

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
  dispatchEvent: (event: unknown) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function findByRole(root: TestNode, role: string): TestNode | undefined {
  return allNodes(root).find((node) => node.attributes?.role === role)
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const TARGET_PLATFORMS = ['meta-muse', 'hark', 'dot'] as const

describe('AddBotDialog onboarding initialPlatform auto-start', () => {
  const initialBots = useBotStore.getState().bots
  const initialGroups = useBotStore.getState().groups
  const initialLocale = usePrefsStore.getState().locale
  const stubs = new Map<PlatformId, { adapter: PlatformAdapter; openLogin: ReturnType<typeof vi.fn> }>()
  let container: TestNode
  let root: Root

  beforeEach(async () => {
    usePrefsStore.setState({ locale: 'en' })
    useBotStore.setState({
      bots: [],
      accounts: {},
      messages: {},
      groups: [{ id: 'grp-a', name: 'Workspace' }],
      selectedBotId: null,
      addBotOpen: false,
      addBotKey: 0,
      addBotInitialPlatform: null
    })
    stubs.clear()
    const adapters = new Map<PlatformId, PlatformAdapter>()
    for (const id of TARGET_PLATFORMS) {
      const openLogin = vi.fn(async () => 'offline' as const)
      const adapter = {
        id,
        name: id,
        listAccounts: async () => [],
        connect: async () => 'offline' as const,
        disconnect: async () => undefined,
        getStatus: () => 'offline' as const,
        openLogin,
        cancelLogin: vi.fn(async () => undefined),
        subscribe: () => () => undefined,
        onMessage: () => () => undefined,
        sendMessage: async () => ({ messageId: 'm', acceptedAt: 1 })
      } satisfies PlatformAdapter
      adapters.set(id, adapter)
      stubs.set(id, { adapter, openLogin })
    }
    vi.spyOn(adapterRegistry, 'get').mockImplementation((key) => adapters.get(key))
    vi.spyOn(adapterRegistry, 'listPlatforms').mockReturnValue(
      adapterRegistry.listPlatforms().map((p) => ({ ...p, usable: adapters.has(p.id) }))
    )
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root.render(createElement(AddBotDialog))
    })
  })

  afterEach(async () => {
    await act(async () => {
      useBotStore.getState().setAddBotOpen(false)
      root.unmount()
    })
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
    flushWorkspacePersistence()
    vi.restoreAllMocks()
    useBotStore.setState({ bots: initialBots, groups: initialGroups, addBotKey: 0, addBotInitialPlatform: null })
    usePrefsStore.setState({ locale: initialLocale })
  })

  it.each(TARGET_PLATFORMS)('starts %s sign-in immediately when opened from onboarding Add now', async (platformId) => {
    await act(async () => {
      useBotStore.getState().setAddBotOpen(true, platformId)
    })
    await flush()

    const stub = stubs.get(platformId)!
    expect(stub.openLogin).toHaveBeenCalledTimes(1)
    expect(findByRole(container, 'status')).toBeDefined()
    expect(container.textContent).toContain('Waiting for you to sign in')
  })
})
