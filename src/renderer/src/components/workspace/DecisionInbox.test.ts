import { createElement, isValidElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePrefsStore, type Locale } from '@/store/prefsStore'
import {
  buildDecisionInboxRows,
  EMPTY_DECISION_INBOX_STATE,
  mapMuseSentinelApprovalToDecision,
  reduceDecisionInboxState,
  type DecisionItem
} from '@/workspace/decisionsModel'
import {
  DecisionInbox,
  DecisionOptionButtons,
  handleDecisionOptionListKeyDown,
  WorkspaceDecisionInbox
} from './DecisionInbox'

const originalLocale = usePrefsStore.getState().locale
const NOW = 1_800_000_060_000

afterEach(() => {
  usePrefsStore.setState({ locale: originalLocale })
})

const hermesDecision: DecisionItem = {
  id: 'hermes:acc_h1:req_1',
  source: 'hermes',
  botId: 'bot_h1',
  accountId: 'acc_h1',
  platformId: 'hermes',
  approvalId: 'req_1',
  title: 'Allow command: git push origin main',
  detail: 'Push the current branch to origin',
  createdAt: NOW - 3 * 60_000,
  status: 'pending',
  options: [
    { id: 'allow_once', label: 'Allow once', style: 'primary' },
    { id: 'allow_session', label: 'Allow for this task', style: 'default' },
    { id: 'deny', label: 'Deny', style: 'danger' }
  ],
  optionRoutes: {
    allow_once: { decision: 'allow_once' },
    allow_session: { decision: 'allow_session' },
    deny: { decision: 'deny' }
  }
}

const sentinelDecision: DecisionItem = {
  id: 'muse-sentinel:acc_m1:appr_1',
  source: 'muse-sentinel',
  botId: 'bot_m1',
  accountId: 'acc_m1',
  platformId: 'meta-muse',
  approvalId: 'appr_1',
  title: 'Allow Muse to share information with github.com?',
  createdAt: NOW - 60 * 60_000,
  status: 'pending',
  options: [
    { id: 'allow_always:destination_domain', label: 'Always allow this site', style: 'primary' },
    { id: 'deny', label: 'Deny', style: 'danger' }
  ],
  optionRoutes: {
    'allow_always:destination_domain': { decision: 'allow_always', scope: 'destination_domain' },
    deny: { decision: 'deny' }
  }
}

describe('DecisionInbox harness', () => {
  it('renders cards with source badge, bot name, elapsed time, option buttons, and jump-to-conversation', () => {
    usePrefsStore.setState({ locale: 'en' })
    const onDecide = vi.fn()
    const onOpen = vi.fn()
    const html = renderToStaticMarkup(
      createElement(DecisionInbox, {
        items: [hermesDecision, sentinelDecision],
        onDecide,
        onOpen,
        sourceName: (item) => (item.botId === 'bot_h1' ? 'Hermes Coder' : 'Muse Research'),
        now: NOW
      })
    )
    expect(html).toContain('Decision inbox')
    expect(html).toContain('Hermes')
    expect(html).toContain('Muse Sentinel')
    expect(html).toContain('Hermes Coder')
    expect(html).toContain('Allow command: git push origin main')
    expect(html).toContain('3m ago')
    expect(html).toContain('1h ago')
    expect(html).toContain('data-decision-option="allow_once"')
    expect(html).toContain('data-decision-option="deny"')
    expect(html).toContain('Open conversation')
  })

  it('localizes Decision Inbox copy in zh, ja, es, and ko', () => {
    const cases: Array<[Locale, { title: string; allow: string; deny: string; jump: string }]> = [
      ['zh', { title: '决策收件箱', allow: '允许一次', deny: '拒绝', jump: '查看对话' }],
      ['ja', { title: '決定ボックス', allow: '今回のみ許可', deny: '拒否', jump: '会話を開く' }],
      ['es', { title: 'Bandeja de decisiones', allow: 'Permitir una vez', deny: 'Denegar', jump: 'Abrir conversación' }],
      ['ko', { title: '결정 보관함', allow: '한 번 허용', deny: '거절', jump: '대화 열기' }]
    ]
    for (const [locale, expected] of cases) {
      usePrefsStore.setState({ locale })
      const html = renderToStaticMarkup(
        createElement(DecisionInbox, {
          items: [hermesDecision],
          onDecide: async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'allow_once' }),
          onOpen: () => undefined,
          now: NOW
        })
      )
      expect(html, `locale ${locale}`).toContain(expected.title)
      expect(html, `locale ${locale}`).toContain(expected.allow)
      expect(html, `locale ${locale}`).toContain(expected.deny)
      expect(html, `locale ${locale}`).toContain(expected.jump)
    }
  })

  it('renders empty state, resolved feedback, and expired states', () => {
    usePrefsStore.setState({ locale: 'en' })
    const emptyHtml = renderToStaticMarkup(
      createElement(DecisionInbox, {
        items: [],
        onDecide: async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'x' }),
        now: NOW
      })
    )
    expect(emptyHtml).toContain("You&#x27;re all caught up")

    const resolvedState = reduceDecisionInboxState(
      reduceDecisionInboxState(EMPTY_DECISION_INBOX_STATE, { type: 'begin', id: hermesDecision.id, optionId: 'allow_once', at: NOW }),
      {
        type: 'settle',
        id: hermesDecision.id,
        item: hermesDecision,
        outcome: { ok: true, status: 'resolved', optionId: 'allow_once' },
        at: NOW + 5
      }
    )
    // Simulate a harness view of resolved + expired rows.
    const rows = buildDecisionInboxRows([{ ...hermesDecision, status: 'expired' }], resolvedState, NOW + 10)
    expect(rows[0]?.effectiveStatus).toBe('resolved')
    const expiredRows = buildDecisionInboxRows([{ ...sentinelDecision, status: 'expired' }], EMPTY_DECISION_INBOX_STATE, NOW)
    expect(expiredRows[0]?.effectiveStatus).toBe('expired')
    expect(expiredRows[0]?.disabled).toBe(true)
  })

  it('supports ArrowLeft/ArrowRight/Home/End keyboard navigation across enabled option buttons', () => {
    const focused: number[] = []
    const buttons = [0, 1, 2].map((index) => ({ focus: () => focused.push(index) }))
    const group = { querySelectorAll: () => buttons }
    const preventDefault = vi.fn()

    handleDecisionOptionListKeyDown({ key: 'ArrowRight', target: buttons[0], currentTarget: group, preventDefault })
    expect(focused).toEqual([1])
    handleDecisionOptionListKeyDown({ key: 'ArrowRight', target: buttons[2], currentTarget: group, preventDefault })
    expect(focused).toEqual([1, 0])
    handleDecisionOptionListKeyDown({ key: 'ArrowLeft', target: buttons[0], currentTarget: group, preventDefault })
    expect(focused).toEqual([1, 0, 2])
    handleDecisionOptionListKeyDown({ key: 'End', target: buttons[1], currentTarget: group, preventDefault })
    expect(focused).toEqual([1, 0, 2, 2])
    handleDecisionOptionListKeyDown({ key: 'Home', target: buttons[2], currentTarget: group, preventDefault })
    expect(focused).toEqual([1, 0, 2, 2, 0])
    expect(preventDefault).toHaveBeenCalledTimes(5)

    handleDecisionOptionListKeyDown({ key: 'Tab', target: buttons[0], currentTarget: group, preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(5)
  })

  it('wires option clicks, keyboard navigation, and submitting disabled state on quick-reply buttons', () => {
    usePrefsStore.setState({ locale: 'en' })
    const chosen: string[] = []
    const tree = DecisionOptionButtons({
      title: hermesDecision.title,
      options: hermesDecision.options,
      disabled: false,
      isSubmitting: false,
      labelFor: (opt) => opt.label,
      onChoose: (id) => chosen.push(id)
    })
    expect(tree.props.role).toBe('group')
    expect(typeof tree.props.onKeyDown).toBe('function')
    const buttons = (tree.props.children as ReactElement<{ onClick: () => void; disabled: boolean }>[]).filter(isValidElement)
    expect(buttons).toHaveLength(3)
    for (const button of buttons) {
      expect(button.props.disabled).toBe(false)
      button.props.onClick()
    }
    expect(chosen).toEqual(['allow_once', 'allow_session', 'deny'])

    const submittingTree = DecisionOptionButtons({
      title: hermesDecision.title,
      options: hermesDecision.options,
      disabled: false,
      isSubmitting: true,
      pendingOptionId: 'allow_once',
      labelFor: (opt) => opt.label,
      onChoose: (id) => chosen.push(id)
    })
    const submittingButtons = (submittingTree.props.children as ReactElement<{ disabled: boolean }>[]).filter(isValidElement)
    expect(submittingButtons.every((button) => button.props.disabled)).toBe(true)
    const html = renderToStaticMarkup(submittingTree)
    expect(html).toContain('Sending…')
    expect(html.match(/disabled=""/g)?.length).toBe(3)
  })

  it('localizes upload-site, connector-service, recipient, and destination allow_always variants', () => {
    const uploadItem = mapMuseSentinelApprovalToDecision(
      { accountId: 'acc_m1', platformId: 'meta-muse' },
      {
        id: 'appr_upload',
        status: 'pending',
        title: 'Upload file?',
        approvalType: 'outgoing_media',
        host: 'github.com',
        decisionOptionDetails: [{ kind: 'allow_always', scope: 'destination_domain' }, { kind: 'deny' }]
      },
      NOW
    )!
    const serviceItem = mapMuseSentinelApprovalToDecision(
      { accountId: 'acc_m1', platformId: 'meta-muse' },
      {
        id: 'appr_connector',
        status: 'pending',
        title: 'Use GitHub?',
        approvalType: 'connector',
        decisionOptionDetails: [
          { kind: 'allow_always', scope: 'connector_all_actions' },
          { kind: 'allow_always', scope: 'recipient' },
          { kind: 'allow_always', scope: 'destination' }
        ],
        raw: { display: { display_name: 'GitHub' } }
      },
      NOW
    )!
    expect(uploadItem.options[0]?.label).toBe('Always allow uploads to this site')
    expect(serviceItem.options[0]?.label).toBe('Always allow all GitHub actions')

    usePrefsStore.setState({ locale: 'zh' })
    const zhUpload = renderToStaticMarkup(
      createElement(DecisionInbox, {
        items: [uploadItem],
        onDecide: async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'x' }),
        now: NOW
      })
    )
    expect(zhUpload).toContain('始终允许上传到此网站')
    expect(zhUpload).not.toContain('Always allow uploads to this site')

    const zhService = renderToStaticMarkup(
      createElement(DecisionInbox, {
        items: [serviceItem],
        onDecide: async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'x' }),
        now: NOW
      })
    )
    expect(zhService).toContain('始终允许所有 GitHub 操作')
    expect(zhService).toContain('始终允许此接收者')
    expect(zhService).toContain('始终允许此目标')

    usePrefsStore.setState({ locale: 'ja' })
    const jaUpload = renderToStaticMarkup(
      createElement(DecisionInbox, {
        items: [uploadItem],
        onDecide: async () => ({ ok: true as const, status: 'resolved' as const, optionId: 'x' }),
        now: NOW
      })
    )
    expect(jaUpload).toContain('このサイトへのアップロードを常に許可')
  })

  it('renders pre-loaded approvals and decisions passed to WorkspaceDecisionInbox without polling adapters', () => {
    usePrefsStore.setState({ locale: 'en' })
    const fromApprovals = renderToStaticMarkup(
      createElement(WorkspaceDecisionInbox, {
        approvals: [
          {
            accountId: 'acc_h1',
            platformId: 'hermes',
            botId: 'bot_h1',
            approval: { id: 'req_1', status: 'pending', title: 'Allow command: ls', decisionOptions: ['allow_once', 'deny'] }
          }
        ],
        hideWhenEmpty: false
      })
    )
    expect(fromApprovals).toContain('Allow command: ls')
    expect(fromApprovals).toContain('data-decision-option="allow_once"')

    const fromDecisions = renderToStaticMarkup(
      createElement(WorkspaceDecisionInbox, {
        decisions: [sentinelDecision],
        hideWhenEmpty: false
      })
    )
    expect(fromDecisions).toContain('Allow Muse to share information with github.com?')
    expect(fromDecisions).toContain('data-decision-option="allow_always:destination_domain"')
  })
})
