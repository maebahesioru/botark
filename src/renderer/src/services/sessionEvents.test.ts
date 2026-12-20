import { describe, expect, it } from 'vitest'
import type { Bot } from '@/types'
import { getEventBot } from './sessionEvents'

function bot(patch: Partial<Bot>): Bot {
  return {
    id: 'bot_1',
    name: 'Today',
    emoji: '🤖',
    description: '',
    platformId: 'today',
    groupId: 'grp_1',
    accountIds: ['acc_today'],
    activeAccountId: 'acc_today',
    activeSessionId: 'thread-a',
    memory: [],
    notes: '',
    createdAt: 1,
    unread: 0,
    ...patch
  } as Bot
}

describe('getEventBot', () => {
  it('routes Today proactive-thread events to the account bot even when activeSessionId differs', () => {
    const target = bot({})
    expect(getEventBot([target], 'acc_today', 'acc_today', 'thread-proactive')).toBe(target)
  })

  it('keeps strict session matching for other platforms', () => {
    const other = bot({ id: 'bot_2', platformId: 'orca' as Bot['platformId'], activeSessionId: 'thread-a' })
    expect(getEventBot([other], 'acc_today', 'acc_today', 'thread-b')).toBeUndefined()
    expect(getEventBot([other], 'acc_today', 'acc_today', 'thread-a')).toBe(other)
  })
})
