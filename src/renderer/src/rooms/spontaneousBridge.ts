/**
 * Decouples botStore (history hydration) from roomStore (which imports botStore).
 * roomStore registers the real forwarder on module init.
 */
type Forwarder = (botId: string, text: string, refId?: string) => void

let forwarder: Forwarder | undefined

export function setSpontaneousForwarder(fn: Forwarder): void {
  forwarder = fn
}

export function forwardSpontaneousMessage(botId: string, text: string, refId?: string): void {
  forwarder?.(botId, text, refId)
}
