import type { AdapterEvent } from '@adapters/types'
import type { Bot } from '@/types'

let indexedBots: readonly Bot[] | undefined
let botsById = new Map<string, Bot>()

function botById(bots: readonly Bot[], id: string): Bot | undefined {
  if (indexedBots !== bots) {
    indexedBots = bots
    botsById = new Map(bots.map((bot) => [bot.id, bot]))
  }
  return botsById.get(id)
}

export function getEventBot(
  bots: readonly Bot[],
  accountId: string,
  conversationId?: string,
  sessionId?: string
): Bot | undefined {
  if (conversationId?.startsWith('room-turn-')) return
  const matches = (bot: Bot) =>
    bot.activeAccountId === accountId &&
    (bot.platformId === 'today' || !sessionId || !bot.activeSessionId || bot.activeSessionId === sessionId)
  // Adapters use accountId only when there is no explicit bot ID.
  if (conversationId && conversationId !== accountId) {
    const bot = botById(bots, conversationId)
    return bot && matches(bot) ? bot : undefined
  }
  if (sessionId) {
    const exact = bots.find((bot) => bot.activeAccountId === accountId && bot.activeSessionId === sessionId)
    if (exact) return exact
  }
  return bots.find(matches)
}

export function belongsToSelectedSession(event: AdapterEvent, bots: Bot[]): boolean {
  switch (event.type) {
    case 'message': {
      const message = event.message
      return Boolean(getEventBot(bots, message.accountId, message.conversationId, message.sessionId))
    }
    case 'typing':
    case 'message_delta':
      return Boolean(getEventBot(bots, event.accountId, event.conversationId, event.sessionId))
    case 'activity':
      return Boolean(getEventBot(bots, event.accountId, undefined, event.sessionId))
    default:
      return true
  }
}
