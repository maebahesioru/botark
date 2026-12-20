import { act, cloneElement, createContext, createElement, Fragment, useContext, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandPalette } from '@/components/palette/CommandPalette'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore, type Locale } from '@/store/prefsStore'
import type { Bot } from '@/types'
import type { CollabRoom } from './model'
import { flushRoomPersistence, renameRoom, setRoomAdministrator, stopRoom, useRooms } from './roomStore'
import { roomDisplayTitle } from './roomTitle'
import { RoomList } from './RoomSidebarList'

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
      if (child.parentNode) child.parentNode.removeChild(child)
      this.childNodes.push(child)
      child.parentNode = this
      return child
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

    focus() {
      ;(this.ownerDocument as unknown as { activeElement: FakeNode }).activeElement = this
    }

    blur() {
      const doc = this.ownerDocument as unknown as { activeElement: FakeNode; body: FakeNode }
      if (doc.activeElement === this) doc.activeElement = doc.body
    }

    select() {}

    querySelector(): FakeNode | null {
      return null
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

  const storage = new Map<string, string>()
  const localStorage = {
    get length() { return storage.size },
    key: (index: number) => [...storage.keys()][index] ?? null,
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
    removeEventListener() {}
  }
  Object.assign(doc, { defaultView: win })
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
    if (asChild && children) {
      return cloneElement(children, { onClick: () => ctx.onOpenChange(false) } as Record<string, unknown>)
    }
    return createElement('button', { type: 'button', onClick: () => ctx.onOpenChange(false) }, children)
  }
}))

const MenuContext = createContext<{ open: boolean; onOpenChange: (open: boolean) => void }>({
  open: false,
  onOpenChange: () => {}
})

vi.mock('@radix-ui/react-dropdown-menu', () => ({
  Root: ({ open = false, onOpenChange = () => {}, children }: { open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }) =>
    createElement(MenuContext.Provider, { value: { open, onOpenChange } }, children),
  Trigger: ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => {
    const ctx = useContext(MenuContext)
    return createElement('button', { type: 'button', ...props, onClick: () => ctx.onOpenChange(!ctx.open) }, children)
  },
  Portal: ({ children }: { children?: ReactNode }) => {
    const ctx = useContext(MenuContext)
    return ctx.open ? createElement(Fragment, null, children) : null
  },
  Content: ({ children, sideOffset: _so, side: _s, align: _a, ...props }: Record<string, unknown> & { children?: ReactNode }) => createElement('div', props, children),
  Item: ({ children, onSelect, disabled, ...props }: Record<string, unknown> & { children?: ReactNode; onSelect?: () => void; disabled?: boolean }) => {
    const ctx = useContext(MenuContext)
    return createElement('button', {
      type: 'button',
      ...props,
      onClick: () => {
        if (disabled) return
        onSelect?.()
        ctx.onOpenChange(false)
      }
    }, children)
  },
  Separator: (props: Record<string, unknown>) => createElement('hr', props)
}))

vi.mock('@/components/ui/Avatar', () => ({
  BotAvatar: ({ seed }: { seed: string }) => createElement('span', { 'data-bot-avatar': seed })
}))

type TestNode = {
  nodeName: string
  name?: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
  value: string
  dispatchEvent: (event: unknown) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function findInput(root: TestNode, label: string): TestNode | undefined {
  return allNodes(root).find((node) => node.nodeName === 'INPUT' && node.attributes?.['aria-label'] === label)
}

function findButton(root: TestNode, label: string): TestNode | undefined {
  return allNodes(root).find((node) => node.nodeName === 'BUTTON' && (
    node.attributes?.['aria-label'] === label || node.textContent.trim() === label
  ))
}

async function fire(node: TestNode, type: string, init: { key?: string; isComposing?: boolean } = {}) {
  await act(async () => {
    const EventCtor = globalThis.Event as unknown as new (type: string, init?: { key?: string; isComposing?: boolean }) => unknown
    node.dispatchEvent(new EventCtor(type, init))
    await Promise.resolve()
  })
}

async function typeInto(input: TestNode, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
  setter?.call(input, text)
  await fire(input, 'input')
}

async function submitForm(root: TestNode) {
  const form = allNodes(root).find((node) => node.nodeName === 'FORM')!
  await fire(form, 'submit')
}

const museBot: Bot = {
  id: 'Muse',
  name: 'Muse',
  description: '',
  platformId: 'dot',
  accountIds: ['acc_muse'],
  activeAccountId: 'acc_muse'
} as Bot

function seedBots() {
  useBotStore.setState({ bots: [museBot], accounts: {}, selectedBotId: undefined, settingsOpen: false })
  useRooms.setState({ rooms: [], speakers: {}, errors: {}, slackDestinations: {} })
}

describe('coordinator room title localization', () => {
  const initialLocale = usePrefsStore.getState().locale
  let container: TestNode
  let root: Root | undefined

  beforeEach(() => {
    seedBots()
    usePrefsStore.setState({ locale: 'en' })
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    vi.stubGlobal('FormData', class {
      private readonly form: TestNode
      constructor(form: TestNode) {
        this.form = form
      }
      get(name: string): string | null {
        const field = allNodes(this.form).find((node) => node.nodeName === 'INPUT' && (node.name ?? node.attributes?.['name']) === name)
        return field ? field.value : null
      }
    })
  })

  afterEach(async () => {
    if (root) {
      await act(async () => { root!.unmount() })
      root = undefined
    }
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
    for (const room of useRooms.getState().rooms) stopRoom(room.id)
    flushRoomPersistence()
    flushWorkspacePersistence()
    usePrefsStore.setState({ locale: initialLocale })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['en', 'ja'] as const)('stores the canonical suffix when created under %s and re-localizes on locale switches', (createdLocale: Locale) => {
    usePrefsStore.setState({ locale: createdLocale })
    const id = setRoomAdministrator('Muse', true)!
    const stored = () => useRooms.getState().rooms.find((r) => r.id === id)!

    expect(stored().title).toBe('Muse · 管理员调度')
    const expected: Array<[Locale, string]> = [
      ['en', 'Muse · Admin-managed'],
      ['ja', 'Muse · 管理者管理'],
      ['ko', 'Muse · 관리자 관리'],
      ['es', 'Muse · Gestionado por el administrador'],
      ['zh', 'Muse · 管理员调度']
    ]
    for (const [locale, title] of expected) {
      usePrefsStore.setState({ locale })
      expect(stored().title).toBe('Muse · 管理员调度')
      expect(roomDisplayTitle(stored())).toBe(title)
    }
  })

  it('leaves manual rooms with the same suffix and custom coordinator titles untouched', () => {
    const manual: CollabRoom = { id: 'manual', title: 'Manual · 管理员调度', members: [], messages: [], brief: '', mode: 'auto', limit: 6 }
    const id = setRoomAdministrator('Muse', true)!
    renameRoom(id, 'My Dispatch')
    useRooms.setState((s) => ({ rooms: [...s.rooms, manual] }))

    for (const locale of ['en', 'ja', 'zh'] as const) {
      usePrefsStore.setState({ locale })
      expect(roomDisplayTitle(manual)).toBe('Manual · 管理员调度')
      expect(roomDisplayTitle(useRooms.getState().rooms.find((r) => r.id === id)!)).toBe('My Dispatch')
    }
  })

  it('renders localized coordinator titles in CommandPalette room rows and message hits', async () => {
    const id = setRoomAdministrator('Muse', true)!
    useRooms.setState((s) => ({
      rooms: s.rooms.map((r) => (r.id === id
        ? { ...r, title: 'Muse · 管理员调度', messages: [{ id: 'm1', author: 'Muse', text: 'quarterly roadmap ready', createdAt: 1 }] }
        : r))
    }))
    usePrefsStore.setState({ locale: 'ja' })
    useBotStore.setState({ paletteOpen: true, paletteKey: 1, paletteQuery: '' })
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root!.render(createElement(CommandPalette))
    })
    expect(container.textContent).toContain('Muse · 管理者管理')
    expect(container.textContent).not.toContain('Muse · 管理员调度')

    await act(async () => {
      useBotStore.setState({ paletteKey: 2, paletteQuery: 'roadmap' })
    })
    expect(container.textContent).toContain('Muse · 管理者管理')
    expect(container.textContent).not.toContain('Muse · 管理员调度')
  })

  it('seeds the compact rename dialog with the canonical title and skips no-op submits', async () => {
    const id = setRoomAdministrator('Muse', true)!
    // Simulate a canonical title already in storage from an older version.
    useRooms.setState((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? { ...r, title: 'Muse · 管理员调度' } : r)) }))
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root!.render(createElement(RoomList, { compact: true }))
    })

    expect(findButton(container, 'Muse · Admin-managed')).toBeDefined()
    await fire(findButton(container, 'Actions for Muse · Admin-managed')!, 'click')
    await fire(findButton(container, 'Rename')!, 'click')

    const input = findInput(container, 'Group chat name')!
    expect(input.value).toBe('Muse · 管理员调度')

    const roomsBefore = useRooms.getState().rooms
    await submitForm(container)
    expect(useRooms.getState().rooms).toBe(roomsBefore)
    expect(useRooms.getState().rooms.find((r) => r.id === id)?.title).toBe('Muse · 管理员调度')

    await fire(findButton(container, 'Actions for Muse · Admin-managed')!, 'click')
    await fire(findButton(container, 'Rename')!, 'click')
    await typeInto(findInput(container, 'Group chat name')!, 'Muse Desk · 管理员调度')
    await submitForm(container)
    expect(useRooms.getState().rooms.find((r) => r.id === id)?.title).toBe('Muse Desk · 管理员调度')

    await act(async () => {
      usePrefsStore.setState({ locale: 'ja' })
    })
    expect(roomDisplayTitle(useRooms.getState().rooms.find((r) => r.id === id)!)).toBe('Muse Desk · 管理者管理')
  })

  it('keeps the canonical suffix when editing the prefix from inline rename in a non-zh locale', async () => {
    const id = setRoomAdministrator('Muse', true)!
    useRooms.setState((s) => ({ rooms: s.rooms.map((r) => (r.id === id ? { ...r, title: 'Muse · 管理员调度' } : r)) }))
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root!.render(createElement(RoomList))
    })

    await fire(findButton(container, 'Actions for Muse · Admin-managed')!, 'click')
    await fire(findButton(container, 'Rename')!, 'click')

    const input = findInput(container, 'Group chat name')!
    expect(input.value).toBe('Muse · 管理员调度')
    await typeInto(input, 'Muse 2 · 管理员调度')
    await fire(input, 'keydown', { key: 'Enter' })

    const renamed = useRooms.getState().rooms.find((r) => r.id === id)!
    expect(renamed.title).toBe('Muse 2 · 管理员调度')
    await act(async () => {
      usePrefsStore.setState({ locale: 'ja' })
    })
    expect(roomDisplayTitle(renamed)).toBe('Muse 2 · 管理者管理')
  })
})
