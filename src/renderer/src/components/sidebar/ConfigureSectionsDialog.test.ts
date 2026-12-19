import { act, cloneElement, createContext, createElement, Fragment, useContext, useState, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushWorkspacePersistence, useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import { ConfigureSectionsDialog } from './ConfigureSectionsDialog'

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
    blurCount = 0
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
      this.blurCount++
      const doc = this.ownerDocument as unknown as { activeElement: FakeNode; body: FakeNode }
      if (doc.activeElement === this) doc.activeElement = doc.body
      this.dispatchEvent(new FakeEvent('blur', { bubbles: false }))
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
      return cloneElement(children, {
        onClick: () => ctx.onOpenChange(false)
      } as Record<string, unknown>)
    }
    return createElement('button', { type: 'button', onClick: () => ctx.onOpenChange(false) }, children)
  }
}))

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
  value: string
  blurCount: number
  dispatchEvent: (event: unknown) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function findInput(root: TestNode, label: string): (TestNode & { blurCount: number }) | undefined {
  return allNodes(root).find((node) => node.attributes?.['aria-label'] === label)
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

function Harness() {
  const [open, setOpen] = useState(false)
  return createElement(
    Fragment,
    null,
    createElement('button', { type: 'button', 'aria-label': 'Open configure', onClick: () => setOpen(true) }),
    createElement(ConfigureSectionsDialog, { open, onOpenChange: setOpen })
  )
}

describe('ConfigureSectionsDialog', () => {
  const initialBots = useBotStore.getState().bots
  const initialGroups = useBotStore.getState().groups
  const initialLocale = usePrefsStore.getState().locale
  let container: TestNode
  let root: Root

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'en' })
    useBotStore.setState({
      bots: [],
      groups: [
        { id: 'grp-a', name: 'Alpha' },
        { id: 'grp-b', name: 'Beta' }
      ],
      collapsedGroups: {}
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
    flushWorkspacePersistence()
    useBotStore.setState({ bots: initialBots, groups: initialGroups })
    usePrefsStore.setState({ locale: initialLocale })
  })

  it('reloads section names from the store on every open instead of reusing stale drafts', async () => {
    await act(async () => {
      root.render(createElement(Harness))
    })
    await fire(findButton(container, 'Open configure')!, 'click')

    const firstInput = findInput(container, 'Section name for Alpha')!
    expect(firstInput.value).toBe('Alpha')
    await typeInto(firstInput, 'Edited Alpha')
    await fire(firstInput, 'focusout')
    expect(useBotStore.getState().groups[0]!.name).toBe('Edited Alpha')

    await fire(findButton(container, 'Done')!, 'click')
    expect(findInput(container, 'Section name for Edited Alpha')).toBeUndefined()

    await act(async () => {
      useBotStore.getState().renameGroup('grp-a', 'Fresh Alpha')
    })
    await fire(findButton(container, 'Open configure')!, 'click')

    const reopened = findInput(container, 'Section name for Fresh Alpha')!
    expect(reopened).toBeDefined()
    expect(reopened.value).toBe('Fresh Alpha')
  })

  it('discards unblurred edits when dismissed and does not resurrect them on the next open', async () => {
    function DismissHarness() {
      const [open, setOpen] = useState(true)
      return createElement(
        Fragment,
        null,
        createElement('button', { type: 'button', 'aria-label': 'Dismiss', onClick: () => setOpen(false) }),
        createElement('button', { type: 'button', 'aria-label': 'Reopen', onClick: () => setOpen(true) }),
        createElement(ConfigureSectionsDialog, { open, onOpenChange: setOpen })
      )
    }
    await act(async () => {
      root.render(createElement(DismissHarness))
    })

    const input = findInput(container, 'Section name for Alpha')!
    await typeInto(input, 'Unsaved Draft')
    await fire(findButton(container, 'Dismiss')!, 'click')
    await fire(findButton(container, 'Reopen')!, 'click')

    expect(useBotStore.getState().groups[0]!.name).toBe('Alpha')
    expect(findInput(container, 'Section name for Alpha')!.value).toBe('Alpha')
  })

  it('does not blur and commit a section name when Enter is pressed during IME composition', async () => {
    await act(async () => {
      root.render(createElement(Harness))
    })
    await fire(findButton(container, 'Open configure')!, 'click')

    const input = findInput(container, 'Section name for Alpha')!
    await typeInto(input, 'nihao')
    await fire(input, 'keydown', { key: 'Enter', isComposing: true })

    expect(input.blurCount).toBe(0)
    expect(useBotStore.getState().groups[0]!.name).toBe('Alpha')
  })
})
