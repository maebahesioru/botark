import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './SegmentedControl'

// react-dom/client caches DOM availability at import time, so install the
// minimal Node host before static imports evaluate.
const { fakeLayout, FakeResizeObserver } = vi.hoisted(() => {
  const fakeLayout = { charWidth: 7, itemPadding: 24 }

  class FakeEvent {
    type: string
    bubbles: boolean
    defaultPrevented = false
    propagationStopped = false
    target: unknown = null
    currentTarget: unknown = null
    key: string

    constructor(type: string, init: { key?: string; bubbles?: boolean } = {}) {
      this.type = type
      this.bubbles = init.bubbles ?? true
      this.key = init.key ?? ''
    }

    preventDefault() {
      this.defaultPrevented = true
    }

    stopPropagation() {
      this.propagationStopped = true
    }
  }

  function isItem(node: FakeNode): boolean {
    return node.attributes['data-tab'] !== undefined
  }

  function itemWidth(node: FakeNode): number {
    return node.textContent.length * fakeLayout.charWidth + fakeLayout.itemPadding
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

    get children(): FakeNode[] {
      return this.childNodes.filter((child) => child.nodeType === 1)
    }

    get offsetWidth(): number {
      return isItem(this) ? itemWidth(this) : 0
    }

    get offsetHeight(): number {
      return isItem(this) ? 30 : 0
    }

    get offsetLeft(): number {
      if (!isItem(this) || !this.parentNode) return 0
      let left = 0
      for (const child of this.parentNode.children) {
        if (child === this) break
        if (isItem(child)) left += itemWidth(child)
      }
      return left
    }

    get offsetTop(): number {
      return 0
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

    querySelector(selector: string): FakeNode | null {
      const match = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector)
      if (!match) return null
      const [, attr, expected] = match
      const find = (node: FakeNode): FakeNode | null => {
        for (const child of node.children) {
          if (child.attributes[attr!] === expected) return child
          const nested = find(child)
          if (nested) return nested
        }
        return null
      }
      return find(this)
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

  class FakeResizeObserver {
    static instances: FakeResizeObserver[] = []
    observed = new Set<FakeNode>()
    private readonly callback: () => void

    constructor(callback: () => void) {
      this.callback = callback
      FakeResizeObserver.instances.push(this)
    }

    observe(target: FakeNode) {
      this.observed.add(target)
    }

    unobserve(target: FakeNode) {
      this.observed.delete(target)
    }

    disconnect() {
      this.observed.clear()
    }

    trigger() {
      this.callback()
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
    ResizeObserver: FakeResizeObserver,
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
    ResizeObserver: FakeResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true
  })

  return { fakeLayout, FakeResizeObserver }
})

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  style: Record<string, unknown>
  textContent: string
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function thumbStyle(container: TestNode): Record<string, unknown> {
  const thumb = allNodes(container).find((node) => node.attributes['aria-hidden'] !== undefined)
  if (!thumb) throw new Error('glide thumb was not rendered')
  return thumb.style
}

const LABELS = {
  en: { system: 'Match system', light: 'Light', dark: 'Dark' },
  zh: { system: '跟随系统', light: '浅色', dark: '深色' }
} as const

describe('SegmentedControl glide thumb', () => {
  let container: TestNode
  let root: Root

  beforeEach(() => {
    fakeLayout.charWidth = 7
    FakeResizeObserver.instances.length = 0
    container = document.createElement('div') as unknown as TestNode
    document.body.appendChild(container as unknown as Node)
    root = createRoot(container as unknown as Element)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    ;(container as unknown as Node).parentNode?.removeChild(container as unknown as Node)
  })

  async function renderControl(value: 'system' | 'light' | 'dark', labels: Record<keyof typeof LABELS.en, string>) {
    await act(async () => {
      root.render(
        createElement(SegmentedControl, {
          value,
          onValueChange: () => {},
          'aria-label': 'Appearance',
          options: [
            { value: 'system', label: labels.system },
            { value: 'light', label: labels.light },
            { value: 'dark', label: labels.dark }
          ]
        })
      )
    })
  }

  it('re-measures the thumb when option labels change width (language switch)', async () => {
    await renderControl('light', LABELS.en)
    // "Match system" = 12 chars → 12 * 7 + 24 = 108px; "Light" = 5 chars → 59px.
    expect(thumbStyle(container)).toMatchObject({ width: '59px', translate: '108px 0' })

    // Same value and option count, so the glide dependency does not change.
    await renderControl('light', LABELS.zh)
    // "跟随系统" = 4 chars → 52px; "浅色" = 2 chars → 38px.
    expect(thumbStyle(container)).toMatchObject({ width: '38px', translate: '52px 0' })
  })

  it('still glides with the spring transition when the selection changes', async () => {
    await renderControl('system', LABELS.en)
    expect(thumbStyle(container)).toMatchObject({ width: '108px', translate: '0px 0', transition: 'none' })

    await renderControl('dark', LABELS.en)
    const style = thumbStyle(container)
    // "Match system" (108px) + "Light" (59px) = 167px; "Dark" = 4 chars → 52px.
    expect(style).toMatchObject({ width: '52px', translate: '167px 0' })
    expect(String(style.transition)).toContain('translate 300ms')
  })

  it('tracks layout changes that happen without a re-render', async () => {
    await renderControl('light', LABELS.en)
    expect(thumbStyle(container)).toMatchObject({ width: '59px', translate: '108px 0' })

    const observer = FakeResizeObserver.instances.at(-1)
    expect(observer).toBeDefined()
    expect(observer!.observed.size).toBeGreaterThanOrEqual(4) // container + 3 options

    // Simulate a webfont finishing loading: every label gets wider with no React render.
    fakeLayout.charWidth = 8
    await act(async () => {
      observer!.trigger()
    })
    // "Match system" = 12 * 8 + 24 = 120px; "Light" = 5 * 8 + 24 = 64px.
    expect(thumbStyle(container)).toMatchObject({ width: '64px', translate: '120px 0' })
  })
})
