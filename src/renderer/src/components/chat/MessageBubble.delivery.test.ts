import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { deliveryAfterError } from '@/store/delivery'
import type { ChatMessage } from '@/types'
import { MessageBubble } from './MessageBubble'

function userMessage(patch: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    botId: 'bot_muse',
    accountId: 'acc_muse',
    role: 'user',
    text: '即时账户那个选项',
    createdAt: 1,
    ...patch
  }
}

describe('MessageBubble delivery states (#223)', () => {
  it.each([false, true])('renders a superseded user message neutrally without a red error or Retry action (accepted: %s)', (accepted) => {
    const state = deliveryAfterError(accepted, 'other', "Error invoking remote method 'bothub:muse:rpc': Error: Muse turn superseded")
    const html = renderToStaticMarkup(createElement(MessageBubble, {
      message: userMessage({ delivery: state.delivery, error: state.error }),
      isFirstInRun: true,
      isLastInRun: false,
      onRetry: vi.fn()
    }))
    expect(html).toContain('即时账户那个选项')
    expect(html).not.toContain('已被后续新消息替代')
    expect(html).not.toContain('已送达，后续新消息已接替等待')
    expect(html).not.toContain('text-status-error-ink')
    expect(html).not.toContain('text-status-attention-ink')
    expect(html).not.toContain('bg-status-error/10')
    expect(html).not.toContain('Retry')
    expect(html).not.toContain('Send again')
  })

  it('keeps genuine send failures red with Retry', () => {
    const html = renderToStaticMarkup(createElement(MessageBubble, {
      message: userMessage({ delivery: 'failed', error: 'Network offline' }),
      isFirstInRun: true,
      isLastInRun: true,
      onRetry: vi.fn()
    }))
    expect(html).toContain('Network offline')
    expect(html).toContain('text-status-error-ink')
    expect(html).toContain('bg-status-error/10')
    expect(html).toContain('Retry')
  })
})
