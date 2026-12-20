import { act } from 'react'

export interface FakeEventInit {
  bubbles?: boolean
  key?: string
  keyCode?: number
  isComposing?: boolean
}

export interface TestNode {
  nodeType: number
  nodeName: string
  childNodes: TestNode[]
  parentNode: TestNode | null
  attributes: Record<string, string>
  textContent: string
  value: string
  checked: boolean
  disabled: boolean
  type: string
  click: () => void
  dispatchEvent: (event: unknown) => boolean
}

export function allNodes(root: TestNode): TestNode[] {
  return [root, ...root.childNodes.flatMap(allNodes)]
}

export function findButton(root: TestNode, label: string): TestNode | undefined {
  return allNodes(root).find((node) => node.nodeName === 'BUTTON' && node.textContent.includes(label))
}

export function findByAriaLabel(root: TestNode, label: string): TestNode | undefined {
  return allNodes(root).find((node) => node.attributes['aria-label'] === label)
}

export function findInputByPlaceholder(root: TestNode, placeholder: string): TestNode | undefined {
  return allNodes(root).find(
    (node) => (node.nodeName === 'INPUT' || node.nodeName === 'TEXTAREA') && node.attributes['placeholder'] === placeholder
  )
}

export async function clickNode(node: TestNode): Promise<void> {
  await act(async () => {
    node.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

export async function changeInput(node: TestNode, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set
  const EventCtor = globalThis.Event as unknown as new (type: string, init?: FakeEventInit) => unknown
  await act(async () => {
    setter?.call(node, value)
    node.dispatchEvent(new EventCtor('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

export async function fireEvent(node: TestNode, type: string, init: FakeEventInit = {}): Promise<void> {
  const EventCtor = globalThis.Event as unknown as new (type: string, init?: FakeEventInit) => unknown
  await act(async () => {
    node.dispatchEvent(new EventCtor(type, init))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

export async function keyDown(
  node: TestNode,
  key: string,
  init: { keyCode?: number; isComposing?: boolean } = {}
): Promise<void> {
  await fireEvent(node, 'keydown', { bubbles: true, key, ...init })
}

export function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
