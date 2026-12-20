import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adapterRegistry } from '@adapters/registry'
import type { AdapterListener, MuseApproval, PlatformAdapter, PlatformId } from '@adapters/types'
import { useRooms } from '@/rooms/roomStore'
import { useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import type { Bot, BotAccount } from '@/types'
import { WorkspaceCanvas } from './WorkspaceCanvas'

vi.hoisted(() => {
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
    selected = false
    multiple = false
    type = 'button'
    value = ''
    offsetTop = 0
    offsetLeft = 0
    offsetWidth = 0
    offsetHeight = 0

    constructor(nodeType: number, nodeName: string, ownerDocument: FakeNode) {
      this.nodeType = nodeType
      this.nodeName = nodeName
      this.tagName = nodeName
      this.ownerDocument = ownerDocument
    }

    get options(): FakeNode[] {
      const out: FakeNode[] = []
      const visit = (node: FakeNode) => {
        for (const child of node.childNodes) {
          if (child.nodeName === 'OPTION') out.push(child)
          else visit(child)
        }
      }
      visit(this)
      return out
    }

    get children(): FakeNode[] {
      return this.childNodes.filter((child) => child.nodeType === 1)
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
      if (name === 'value') this.value = String(value)
    }

    removeAttribute(name: string) {
      delete this.attributes[name]
      if (name === 'disabled') this.disabled = false
    }

    getAttribute(name: string): string | null {
      return this.attributes[name] ?? null
    }

    querySelector(): FakeNode | null {
      return null
    }

    querySelectorAll(): FakeNode[] {
      return []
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
    HTMLButtonElement: FakeNode,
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
    HTMLButtonElement: FakeNode,
    Node: FakeNode,
    IS_REACT_ACT_ENVIRONMENT: true
  })
})

vi.mock('@/components/ui/Avatar', () => ({
  BotAvatar: ({ seed }: { seed: string }) => createElement('span', { 'data-bot-avatar': seed }),
  AccountAvatar: ({ name }: { name: string }) => createElement('span', { 'data-account-avatar': name })
}))

vi.mock('@/rooms/RoomAvatarCluster', () => ({
  RoomAvatarCluster: () => createElement('span')
}))

type TestNode = {
  nodeName: string
  childNodes: TestNode[]
  attributes: Record<string, string>
  textContent: string
  disabled: boolean
  dispatchEvent: (event: Event) => boolean
}

function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

function findSection(root: TestNode, heading: string): TestNode {
  const match = allNodes(root).find(
    (node) =>
      node.nodeName === 'SECTION' &&
      node.childNodes.some((child) => child.nodeName === 'DIV' && child.childNodes.some((h) => h.nodeName === 'H3' && h.textContent === heading))
  )
  if (!match) throw new Error(`Expected section "${heading}" was not rendered`)
  return match
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

function makeBot(id: string, platformId: PlatformId): Bot {
  return {
    id,
    name: id,
    emoji: '',
    description: '',
    platformId,
    groupId: 'g1',
    accountIds: [`acct-${id}`],
    activeAccountId: `acct-${id}`,
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0
  }
}

function makeAccount(id: string, platformId: PlatformId): BotAccount {
  return { id, platformId, displayName: id, handle: `@${id}`, status: 'online' }
}

function controllableAdapter(id: PlatformId, initial: MuseApproval[]) {
  let pending = [...initial]
  const listeners = new Set<AdapterListener>()
  const decideApproval = vi.fn(
    async (_accountId: string, approvalId: string, _decision: string, _opts?: { scope?: string; opensUrl?: string }) => {
      pending = pending.filter((a) => a.id !== approvalId)
      for (const listener of listeners) listener({ type: 'approvals', accountId: _accountId, pending: [...pending] })
    }
  )
  const adapter: PlatformAdapter = {
    id,
    name: id,
    listAccounts: async () => [],
    connect: async () => 'online',
    disconnect: async () => {},
    sendMessage: async (m) => ({ messageId: `ack-${m.conversationId}`, acceptedAt: 1 }),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onMessage: () => () => {},
    getStatus: () => 'online',
    listApprovals: vi.fn(async () => [...pending]),
    decideApproval
  }
  return { adapter, decideApproval }
}

describe('WorkspaceCanvas Decision Inbox integration', () => {
  const hermesApproval: MuseApproval = {
    id: 'req_h1',
    status: 'pending',
    title: 'Allow command: git push',
    decisionOptions: ['allow_once', 'deny']
  }
  const museApproval: MuseApproval = {
    id: 'appr_m1',
    status: 'pending',
    title: 'Share with github.com?',
    hasExplicitTitle: true,
    host: 'github.com',
    decisionOptionDetails: [
      { kind: 'allow_always', scope: 'destination_domain' },
      { kind: 'deny' }
    ]
  }

  let hermes: ReturnType<typeof controllableAdapter>
  let muse: ReturnType<typeof controllableAdapter>
  let host: TestNode
  let root: Root | undefined
  const originalLocale = usePrefsStore.getState().locale

  beforeEach(() => {
    usePrefsStore.setState({ locale: 'en' })
    hermes = controllableAdapter('hermes', [hermesApproval])
    muse = controllableAdapter('meta-muse', [museApproval])
    vi.spyOn(adapterRegistry, 'has').mockImplementation((id) => id === 'hermes' || id === 'meta-muse')
    vi.spyOn(adapterRegistry, 'list').mockImplementation(() => [hermes.adapter, muse.adapter])
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) =>
      id === 'hermes' ? hermes.adapter : id === 'meta-muse' ? muse.adapter : undefined
    )
    vi.spyOn(adapterRegistry, 'require').mockImplementation((id) => {
      const found = id === 'hermes' ? hermes.adapter : muse.adapter
      if (!found) throw new Error(`Missing adapter ${id}`)
      return found
    })

    useBotStore.setState({
      bots: [makeBot('bot_hermes', 'hermes'), makeBot('bot_muse', 'meta-muse')],
      accounts: {
        'acct-bot_hermes': makeAccount('acct-bot_hermes', 'hermes'),
        'acct-bot_muse': makeAccount('acct-bot_muse', 'meta-muse')
      },
      messages: { bot_hermes: [], bot_muse: [] },
      typing: {},
      activity: {},
      selectedBotId: null,
      canvasOpen: true,
      webSessionOpen: false,
      webSessionByBot: {},
      activeDocument: null
    })
    useRooms.setState({
      rooms: [],
      speakers: {},
      liveReplies: {},
      turnProgress: {},
      errors: {},
      slackDestinations: {},
      externalAudiences: {}
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    host = container as unknown as TestNode
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount())
      root = undefined
    }
    if (host) host.childNodes = []
    usePrefsStore.setState({ locale: originalLocale })
    vi.restoreAllMocks()
  })

  async function mountCanvas(): Promise<void> {
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement)
      root.render(createElement(WorkspaceCanvas))
      await Promise.resolve()
    })
  }

  it('renders pending Hermes and Muse decisions in Needs you without legacy duplicates or a false empty state, and decides once per click', async () => {
    await mountCanvas()

    // Passing approvals={approvals} shares WorkspaceCanvas's single useWorkspaceApprovals(true) source.
    expect(muse.adapter.listApprovals).toHaveBeenCalledTimes(1)
    expect(hermes.adapter.listApprovals).toHaveBeenCalledTimes(1)

    const needsYouSection = findSection(host, 'Needs you')
    const decisionCards = allNodes(needsYouSection).filter((node) => node.attributes?.['data-decision-id'])
    expect(decisionCards.map((node) => node.attributes['data-decision-id'])).toEqual([
      'hermes:acct-bot_hermes:req_h1',
      'muse-sentinel:acct-bot_muse:appr_m1'
    ])

    // No other NeedsYou items exist, yet decision cards render above the empty-state conditional.
    expect(needsYouSection.textContent).not.toContain("You're all caught up")
    // Legacy approval NeedsYouCard would render each title a second time.
    expect(countOccurrences(needsYouSection.textContent, 'Allow command: git push')).toBe(1)
    expect(countOccurrences(needsYouSection.textContent, 'Share with github.com?')).toBe(1)

    // Rapid double-click on the Hermes primary option submits exactly once.
    const hermesCard = decisionCards[0]!
    const allowOnceBtn = allNodes(hermesCard).find(
      (node) => node.nodeName === 'BUTTON' && node.attributes?.['data-decision-option'] === 'allow_once'
    )!
    expect(allowOnceBtn).toBeDefined()
    await act(async () => {
      allowOnceBtn.dispatchEvent(new Event('click', { bubbles: true }))
      allowOnceBtn.dispatchEvent(new Event('click', { bubbles: true }))
      await Promise.resolve()
    })
    expect(hermes.decideApproval).toHaveBeenCalledTimes(1)
    expect(hermes.decideApproval).toHaveBeenCalledWith('acct-bot_hermes', 'req_h1', 'allow_once', {})

    // Scoped Muse Sentinel option forwards its scope and resolves the card.
    const museCard = decisionCards[1]!
    const alwaysSiteBtn = allNodes(museCard).find(
      (node) => node.nodeName === 'BUTTON' && node.attributes?.['data-decision-option'] === 'allow_always:destination_domain'
    )!
    await act(async () => {
      alwaysSiteBtn.dispatchEvent(new Event('click', { bubbles: true }))
      await Promise.resolve()
    })
    expect(muse.decideApproval).toHaveBeenCalledTimes(1)
    expect(muse.decideApproval).toHaveBeenCalledWith('acct-bot_muse', 'appr_m1', 'allow_always', {
      scope: 'destination_domain'
    })
  })

  it('keeps non-MVP Grok and Cue approvals visible via legacy NeedsYouCard without duplicating Hermes/Muse decision cards', async () => {
    const grok = controllableAdapter('grok', [{ id: 'req_grok', status: 'pending', title: 'Grok tool confirmation' }])
    const cue = controllableAdapter('cue', [{ id: 'req_cue', status: 'pending', title: 'Cue action confirmation' }])
    const adapters: Record<string, PlatformAdapter> = {
      hermes: hermes.adapter,
      'meta-muse': muse.adapter,
      grok: grok.adapter,
      cue: cue.adapter
    }
    vi.spyOn(adapterRegistry, 'has').mockImplementation((id) => id in adapters)
    vi.spyOn(adapterRegistry, 'list').mockImplementation(() => Object.values(adapters))
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) => adapters[id])
    vi.spyOn(adapterRegistry, 'require').mockImplementation((id) => {
      const found = adapters[id]
      if (!found) throw new Error(`Missing adapter ${id}`)
      return found
    })
    useBotStore.setState((s) => ({
      bots: [...s.bots, makeBot('bot_grok', 'grok'), makeBot('bot_cue', 'cue')],
      accounts: {
        ...s.accounts,
        'acct-bot_grok': makeAccount('acct-bot_grok', 'grok'),
        'acct-bot_cue': makeAccount('acct-bot_cue', 'cue')
      },
      messages: { ...s.messages, bot_grok: [], bot_cue: [] }
    }))

    await mountCanvas()

    const needsYouSection = findSection(host, 'Needs you')
    const decisionCards = allNodes(needsYouSection).filter((node) => node.attributes?.['data-decision-id'])
    expect(decisionCards.map((node) => node.attributes['data-decision-id'])).toEqual([
      'hermes:acct-bot_hermes:req_h1',
      'muse-sentinel:acct-bot_muse:appr_m1'
    ])
    expect(needsYouSection.textContent).not.toContain("You're all caught up")
    expect(countOccurrences(needsYouSection.textContent, 'Allow command: git push')).toBe(1)
    expect(countOccurrences(needsYouSection.textContent, 'Share with github.com?')).toBe(1)
    expect(countOccurrences(needsYouSection.textContent, 'Grok tool confirmation')).toBe(1)
    expect(countOccurrences(needsYouSection.textContent, 'Cue action confirmation')).toBe(1)

    // When only non-MVP approvals remain, they still suppress the false caught-up empty state.
    vi.spyOn(hermes.adapter, 'listApprovals').mockResolvedValue([])
    vi.spyOn(muse.adapter, 'listApprovals').mockResolvedValue([])
    await act(async () => root!.unmount())
    await mountCanvas()

    const grokOnlySection = findSection(host, 'Needs you')
    expect(grokOnlySection.textContent).not.toContain("You're all caught up")
    expect(countOccurrences(grokOnlySection.textContent, 'Grok tool confirmation')).toBe(1)
    expect(countOccurrences(grokOnlySection.textContent, 'Cue action confirmation')).toBe(1)
  })

  it('shows the caught-up empty state only when neither decisions nor other NeedsYou items remain', async () => {
    hermes = controllableAdapter('hermes', [])
    muse = controllableAdapter('meta-muse', [])
    vi.spyOn(adapterRegistry, 'get').mockImplementation((id) =>
      id === 'hermes' ? hermes.adapter : id === 'meta-muse' ? muse.adapter : undefined
    )
    await mountCanvas()

    const needsYouSection = findSection(host, 'Needs you')
    expect(needsYouSection.textContent).toContain("You're all caught up")
    expect(allNodes(needsYouSection).some((node) => node.attributes?.['data-decision-id'])).toBe(false)
  })

  it('Jump closes Canvas, opens the native conversation, preserves previous webSessionByBot, and avoids double history refresh', async () => {
    const prevBot = makeBot('prev_bot', 'meta-muse')
    useBotStore.setState((s) => ({
      bots: [prevBot, ...s.bots],
      accounts: { ...s.accounts, 'acct-prev_bot': makeAccount('acct-prev_bot', 'meta-muse') },
      selectedBotId: 'prev_bot',
      webSessionOpen: true,
      webSessionByBot: { prev_bot: true, bot_hermes: true },
      canvasOpen: true
    }))
    const refreshSpy = vi.spyOn(useBotStore.getState(), 'refreshBotHistory').mockResolvedValue(undefined)
    await mountCanvas()

    const needsYouSection = findSection(host, 'Needs you')
    const hermesCard = allNodes(needsYouSection).find(
      (node) => node.attributes?.['data-decision-id'] === 'hermes:acct-bot_hermes:req_h1'
    )!
    const jumpBtn = allNodes(hermesCard).find(
      (node) => node.nodeName === 'BUTTON' && node.attributes?.['aria-label']?.startsWith('Open conversation:')
    )!
    expect(jumpBtn).toBeDefined()

    await act(async () => {
      jumpBtn.dispatchEvent(new Event('click', { bubbles: true }))
      await Promise.resolve()
    })

    const state = useBotStore.getState()
    expect(state.canvasOpen).toBe(false)
    expect(state.selectedBotId).toBe('bot_hermes')
    expect(state.webSessionOpen).toBe(false)
    expect(state.webSessionByBot.prev_bot).toBe(true)
    expect(refreshSpy.mock.calls.filter(([id]) => id === 'bot_hermes').length).toBeLessThanOrEqual(1)
  })
})
