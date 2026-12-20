import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { ArrowRight, Check, Clock3, Inbox, Loader2 } from 'lucide-react'
import type { MuseApproval } from '@adapters/types'
import { adapterRegistry } from '@adapters/registry'
import { formatRelativeTime, type WorkspaceApprovalEntry } from '@/components/canvas/canvasView'
import { useWorkspaceApprovals } from '@/components/canvas/useWorkspaceApprovals'
import { ArkRelayOrbSvg, ArkShieldVaultSvg } from '@/components/ui/ArkGlyphs'
import { Button } from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { decisionCopy, desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useBotStore } from '@/store/botStore'
import { usePrefsStore } from '@/store/prefsStore'
import { useRooms } from '@/rooms/roomStore'
import {
  buildDecisionInboxRows,
  canBeginDecision,
  collectApprovalDecisions,
  createAdapterApprovalDecisionSource,
  createDecisionSourceRegistry,
  createDecisionTimestampTracker,
  defaultDecisionOptionLabel,
  EMPTY_DECISION_INBOX_STATE,
  reduceDecisionInboxState,
  type DecisionDecideOutcome,
  type DecisionItem,
  type DecisionOption,
  type DecisionSource,
  type DecisionSourceKind
} from '@/workspace/decisionsModel'

export interface DecisionInboxProps {
  items: readonly DecisionItem[]
  onDecide: (item: DecisionItem, optionId: string) => Promise<DecisionDecideOutcome>
  onOpen?: (item: DecisionItem) => void
  sourceName?: (item: DecisionItem) => string | undefined
  /** Hide the section header when embedding inside an existing "Needs you" column. */
  showHeader?: boolean
  hideWhenEmpty?: boolean
  emptyState?: ReactNode
  now?: number
}

function localizeOptionLabel(item: DecisionItem, option: DecisionOption): string {
  const route = item.optionRoutes?.[option.id]
  if (route?.labelVariant) {
    switch (route.labelVariant) {
      case 'uploads':
        return decisionCopy('decisions.option.allowAlwaysUploads')
      case 'site':
        return decisionCopy('decisions.option.allowAlwaysSite')
      case 'item':
        return decisionCopy('decisions.option.allowAlwaysItem')
      case 'recipient':
        return decisionCopy('decisions.option.allowAlwaysRecipient')
      case 'destination':
        return decisionCopy('decisions.option.allowAlwaysDestination')
      case 'connector_service':
        return route.serviceName
          ? decisionCopy('decisions.option.allowAlwaysService {0}', [route.serviceName])
          : decisionCopy('decisions.option.allowAlwaysConnector')
      case 'connector_all':
        return decisionCopy('decisions.option.allowAlwaysConnector')
      case 'always':
        return decisionCopy('decisions.option.allowAlways')
    }
  }
  const kind = route?.decision ?? option.id
  const scope = route?.scope
  const englishDefault = defaultDecisionOptionLabel(kind, { scope })
  // Server-supplied custom labels (e.g. "Open checkout") are shown verbatim.
  if (option.label && option.label !== englishDefault) return option.label
  switch (kind) {
    case 'allow_once':
    case 'approve':
      return decisionCopy('decisions.option.allowOnce')
    case 'allow_session':
      return decisionCopy('decisions.option.allowSession')
    case 'allow_always':
      if (scope === 'entity') return decisionCopy('decisions.option.allowAlwaysItem')
      if (scope === 'recipient') return decisionCopy('decisions.option.allowAlwaysRecipient')
      if (scope === 'destination') return decisionCopy('decisions.option.allowAlwaysDestination')
      if (scope === 'connector_all_actions') return decisionCopy('decisions.option.allowAlwaysConnector')
      if (scope === 'destination_domain') return decisionCopy('decisions.option.allowAlwaysSite')
      return decisionCopy('decisions.option.allowAlways')
    case 'deny':
    case 'reject':
      return decisionCopy('decisions.option.deny')
    case 'deny_always':
      return decisionCopy('decisions.option.denyAlways')
    case 'confirm':
      return decisionCopy('decisions.option.confirm')
    case 'cancel':
      return decisionCopy('decisions.option.cancel')
    default:
      return option.label
  }
}

function localizeDecisionTitle(item: DecisionItem): string {
  const match = /^Allow Muse to share information with (.+)\?$/.exec(item.title)
  if (item.source === 'muse-sentinel' && match?.[1]) {
    return decisionCopy('decisions.museShareTitle {0}', [match[1]])
  }
  return item.title
}

function sourceBadgeLabel(source: DecisionSourceKind): string {
  switch (source) {
    case 'hermes':
      return decisionCopy('decisions.badge.hermes')
    case 'muse-sentinel':
      return decisionCopy('decisions.badge.museSentinel')
    case 'internal':
      return decisionCopy('decisions.badge.internal')
  }
}

interface FocusableOptionList {
  querySelectorAll(selectors: string): ArrayLike<{ focus(): void }>
}

export function handleDecisionOptionListKeyDown(event: {
  key: string
  target: unknown
  currentTarget: FocusableOptionList
  preventDefault(): void
}): void {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return
  const target = event.target
  const isButton =
    (typeof HTMLButtonElement !== 'undefined' && target instanceof HTMLButtonElement) ||
    Boolean(target && typeof target === 'object' && 'focus' in target)
  if (!isButton) return
  const buttons = Array.from(
    event.currentTarget.querySelectorAll('button[data-decision-option]:not(:disabled)')
  )
  const index = buttons.indexOf(target as { focus(): void })
  if (index < 0 || buttons.length === 0) return
  event.preventDefault()
  const nextIndex =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowRight'
          ? (index + 1) % buttons.length
          : (index - 1 + buttons.length) % buttons.length
  buttons[nextIndex]?.focus()
}

export interface DecisionOptionButtonsProps {
  title: string
  options: readonly DecisionOption[]
  disabled: boolean
  isSubmitting: boolean
  pendingOptionId?: string
  labelFor: (option: DecisionOption) => string
  onChoose: (optionId: string) => void
}

/** Hook-free quick-reply button row (directly testable in Node without a DOM). */
export function DecisionOptionButtons({
  title,
  options,
  disabled,
  isSubmitting,
  pendingOptionId,
  labelFor,
  onChoose
}: DecisionOptionButtonsProps) {
  return (
    <div
      role="group"
      aria-label={title}
      onKeyDown={handleDecisionOptionListKeyDown}
      className="flex flex-wrap items-center justify-end gap-1.5"
    >
      {options.map((option) => {
        const pendingThis = isSubmitting && pendingOptionId === option.id
        const label = labelFor(option)
        const variant = option.style === 'primary' ? 'primary' : option.style === 'danger' ? 'danger' : 'secondary'
        return (
          <Button
            key={option.id}
            size="sm"
            variant={variant}
            data-decision-option={option.id}
            disabled={disabled || isSubmitting}
            onClick={() => onChoose(option.id)}
          >
            {pendingThis && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {pendingThis ? decisionCopy('decisions.submitting') : label}
          </Button>
        )
      })}
    </div>
  )
}

export const DecisionCard = memo(function DecisionCard({
  row,
  now,
  sourceLabel,
  onChoose,
  onOpen
}: {
  row: ReturnType<typeof buildDecisionInboxRows>[number]
  now: number
  sourceLabel?: string
  onChoose: (item: DecisionItem, optionId: string) => void
  onOpen?: (item: DecisionItem) => void
}) {
  useDesktopLocale()
  const locale = usePrefsStore((s) => s.locale)
  const { item, effectiveStatus, pendingOptionId, feedback, disabled } = row
  const elapsed = formatRelativeTime(item.createdAt, now, locale)
  const title = localizeDecisionTitle(item)
  const isSubmitting = effectiveStatus === 'submitting'
  const isResolved = effectiveStatus === 'resolved'
  const isExpired = effectiveStatus === 'expired'
  const canJump = Boolean(onOpen && (item.botId || item.roomId))
  const resolvedOptionText =
    feedback?.optionLabel ??
    (feedback?.optionId
      ? item.options.find((opt) => opt.id === feedback.optionId)?.label ?? feedback.optionId
      : undefined)

  return (
    <article
      aria-label={title}
      aria-busy={isSubmitting || undefined}
      data-decision-id={item.id}
      data-decision-status={effectiveStatus}
      className={cn(
        'rounded-2xl border border-line bg-surface p-3.5 shadow-soft transition-opacity',
        (isResolved || isExpired) && 'opacity-80'
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          className={cn(
            'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full',
            isResolved
              ? 'bg-status-online/12 text-status-online-ink'
              : isExpired
                ? 'bg-sunken text-ink-muted'
                : 'bg-status-attention/12 text-status-attention-ink'
          )}
        >
          {isResolved ? (
            <Check className="size-4" aria-hidden />
          ) : isExpired ? (
            <Clock3 className="size-4" aria-hidden />
          ) : (
            <ArkShieldVaultSvg className="size-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium',
                isResolved
                  ? 'bg-status-online/12 text-status-online-ink'
                  : isExpired
                    ? 'bg-sunken text-ink-muted'
                    : 'bg-status-attention/12 text-status-attention-ink'
              )}
            >
              {sourceBadgeLabel(item.source)}
            </span>
            {sourceLabel && <span className="min-w-0 truncate text-[11.5px] text-ink-muted">{sourceLabel}</span>}
            {elapsed && (
              <span className="ml-auto shrink-0 text-[11px] text-ink-faint tabular-nums" data-decision-elapsed>
                {elapsed}
              </span>
            )}
          </div>

          <p className="mt-1.5 text-[14px] leading-5 font-medium text-ink">{title}</p>
          {item.detail && (
            <p className="mt-0.5 line-clamp-3 text-[13px] leading-[19px] whitespace-pre-wrap text-ink-secondary">
              {item.detail}
            </p>
          )}

          {isResolved && (
            <p role="status" className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-status-online-ink">
              <Check className="size-3.5" aria-hidden />
              {feedback?.kind === 'already_resolved'
                ? decisionCopy('decisions.alreadyResolved')
                : resolvedOptionText
                  ? decisionCopy('decisions.resolved {0}', [resolvedOptionText])
                  : decisionCopy('decisions.alreadyResolved')}
            </p>
          )}
          {isExpired && (
            <p role="status" className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-ink-muted">
              <Clock3 className="size-3.5" aria-hidden />
              {decisionCopy('decisions.expired')}
            </p>
          )}
          {feedback?.kind === 'error' && feedback.message && (
            <p role="alert" className="mt-2 rounded-lg bg-status-error/8 px-2.5 py-1.5 text-[12px] text-status-error-ink">
              {desktopNotice(feedback.message)}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {canJump ? (
              <Button
                size="sm"
                variant="ghost"
                className="-ml-2"
                onClick={() => onOpen?.(item)}
                aria-label={`${decisionCopy('decisions.jump')}: ${title}`}
              >
                {decisionCopy('decisions.jump')}
                <ArrowRight className="size-3.5" aria-hidden />
              </Button>
            ) : (
              <span />
            )}

            {effectiveStatus === 'pending' || isSubmitting ? (
              <DecisionOptionButtons
                title={title}
                options={item.options}
                disabled={disabled}
                isSubmitting={isSubmitting}
                {...(pendingOptionId ? { pendingOptionId } : {})}
                labelFor={(option) => localizeOptionLabel(item, option)}
                onChoose={(optionId) => onChoose(item, optionId)}
              />
            ) : null}
          </div>
        </div>
      </div>
    </article>
  )
})

export function DecisionInbox({
  items,
  onDecide,
  onOpen,
  sourceName,
  showHeader = true,
  hideWhenEmpty = false,
  emptyState,
  now
}: DecisionInboxProps) {
  useDesktopLocale()
  const [inboxState, dispatch] = useReducer(reduceDecisionInboxState, EMPTY_DECISION_INBOX_STATE)
  const [clockNow, setClockNow] = useState(() => now ?? Date.now())
  const stateRef = useRef(inboxState)
  stateRef.current = inboxState
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const currentNow = now ?? clockNow
  const rows = useMemo(() => buildDecisionInboxRows(items, inboxState, currentNow), [items, inboxState, currentNow])
  const pendingCount = useMemo(
    () => rows.filter((row) => row.effectiveStatus === 'pending' || row.effectiveStatus === 'submitting').length,
    [rows]
  )

  useEffect(() => {
    if (now !== undefined) return
    if (items.length === 0 && Object.keys(inboxState.feedbackById).length === 0) return
    const timer = setInterval(() => {
      const at = Date.now()
      setClockNow(at)
      dispatch({ type: 'prune', at })
    }, 1_000)
    return () => clearInterval(timer)
  }, [now, items.length, inboxState.feedbackById])

  const handleChoose = useCallback(
    (item: DecisionItem, optionId: string) => {
      const at = Date.now()
      // Synchronous ref check + pure reducer guard prevents double-clicks before React re-renders.
      if (!canBeginDecision(stateRef.current, item, at)) return
      const next = reduceDecisionInboxState(stateRef.current, { type: 'begin', id: item.id, optionId, at })
      if (next === stateRef.current) return
      stateRef.current = next
      dispatch({ type: 'begin', id: item.id, optionId, at })

      void Promise.resolve()
        .then(() => onDecide(item, optionId))
        .catch((error: unknown): DecisionDecideOutcome => ({
          ok: false,
          code: 'failed',
          message: error instanceof Error ? error.message : String(error)
        }))
        .then((outcome) => {
          if (!mountedRef.current) return
          dispatch({ type: 'settle', id: item.id, item, outcome, at: Date.now() })
        })
    },
    [onDecide]
  )

  if (hideWhenEmpty && rows.length === 0) return null

  return (
    <section aria-label={decisionCopy('decisions.inboxTitle')} className="flex min-w-0 flex-col gap-2.5">
      {showHeader && (
        <div className="flex items-center gap-2 px-0.5">
          <ArkRelayOrbSvg className="size-4 text-status-attention-ink" />
          <h3 className="text-[13.5px] font-semibold text-ink">{decisionCopy('decisions.inboxTitle')}</h3>
          <span
            aria-label={decisionCopy('decisions.pendingCount {0}', [pendingCount])}
            className="rounded-full bg-sunken px-1.5 py-0.5 text-[11px] leading-3.5 font-medium text-ink-secondary tabular-nums"
          >
            {pendingCount}
          </span>
        </div>
      )}

      {rows.length === 0 ? (
        emptyState ?? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-surface/60 px-4 py-10 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-status-online/12 text-status-online-ink">
              <Inbox className="size-5" aria-hidden />
            </span>
            <p className="mt-2.5 text-[13.5px] font-medium text-ink">{decisionCopy('decisions.emptyTitle')}</p>
            <p className="mt-1 text-[12px] text-ink-muted">{decisionCopy('decisions.emptyDetail')}</p>
          </div>
        )
      ) : (
        <div className="flex flex-col gap-2.5">
          {rows.map((row) => (
            <DecisionCard
              key={row.item.id}
              row={row}
              now={currentNow}
              sourceLabel={sourceName?.(row.item)}
              onChoose={handleChoose}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export interface WorkspaceDecisionInboxProps {
  /**
   * Pass the parent Workspace's existing `useWorkspaceApprovals(true).approvals`
   * (or pre-mapped `decisions`) so mounting does not start a second 5s Muse poll.
   */
  approvals?: readonly WorkspaceApprovalEntry[]
  decisions?: readonly DecisionItem[]
  onDecide?: (item: DecisionItem, optionId: string) => Promise<DecisionDecideOutcome>
  onOpen?: (item: DecisionItem) => void
  extraSources?: readonly DecisionSource[]
  hideWhenEmpty?: boolean
  showHeader?: boolean
}

const defaultDecisionTimestampTracker = createDecisionTimestampTracker()

export function collectWorkspaceDecisionItems(
  approvals: readonly WorkspaceApprovalEntry[],
  tracker = defaultDecisionTimestampTracker,
  now = Date.now()
): DecisionItem[] {
  const targets = approvals.map((entry) => ({
    accountId: entry.accountId,
    platformId: entry.platformId,
    ...(entry.botId ? { botId: entry.botId } : {})
  }))
  const byAccount: Record<string, MuseApproval[]> = {}
  for (const entry of approvals) {
    ;(byAccount[entry.accountId] ??= []).push(entry.approval)
  }
  return collectApprovalDecisions(byAccount, targets, now, tracker)
}

/**
 * Mirrors `LiveRunsPanel.jumpToLiveRun`: clear the target's remembered web
 * session before `selectBot` so the native conversation opens, the previous
 * bot's web-session state is preserved, history isn't refreshed twice, and
 * `selectBot` closes the Workspace Canvas.
 */
export function jumpToDecision(item: Pick<DecisionItem, 'botId' | 'roomId'>): void {
  const targetId = item.roomId ?? item.botId
  if (!targetId) return
  useBotStore.setState((s) => ({
    ...(s.selectedBotId === targetId && s.webSessionOpen
      ? { webSessionOpen: false, webSessionTargetUrl: null }
      : {}),
    webSessionByBot: { ...(s.webSessionByBot ?? {}), [targetId]: false }
  }))
  useBotStore.getState().selectBot(targetId)
}

/**
 * Drop-in Workspace Canvas wrapper: subscribes to Hermes + Muse Sentinel
 * approvals (unless `approvals` / `decisions` are passed from the parent),
 * routes decisions through the platform adapters, and jumps to the bot or room.
 * Mount above the `needsYou.length === 0` empty-state conditional.
 */
export function WorkspaceDecisionInbox({
  approvals: approvalsProp,
  decisions: decisionsProp,
  onDecide: onDecideProp,
  onOpen: onOpenProp,
  extraSources = [],
  hideWhenEmpty = true,
  showHeader = true
}: WorkspaceDecisionInboxProps) {
  const hasProvidedData = approvalsProp !== undefined || decisionsProp !== undefined
  const { approvals: polledApprovals } = useWorkspaceApprovals(!hasProvidedData)
  const approvals = approvalsProp ?? (hasProvidedData ? [] : polledApprovals)
  const bots = useBotStore((s) => s.bots)
  const rooms = useRooms((s) => s.rooms)
  const trackerRef = useRef(createDecisionTimestampTracker())
  const [externalItems, setExternalItems] = useState<DecisionItem[]>([])
  const shouldPullExternal = extraSources.length > 0 && decisionsProp === undefined

  const registry = useMemo(
    () =>
      createDecisionSourceRegistry([
        createAdapterApprovalDecisionSource((platformId) => adapterRegistry.get(platformId)),
        ...extraSources
      ]),
    [extraSources]
  )

  useEffect(() => {
    if (!shouldPullExternal) return
    let cancelled = false
    const pull = () => {
      void registry.list().then((items) => {
        if (!cancelled) setExternalItems(items)
      })
    }
    pull()
    const timer = setInterval(pull, 5_000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [registry, shouldPullExternal])

  const items = useMemo(() => {
    const mapped = collectWorkspaceDecisionItems(approvals, trackerRef.current)
    const byId = new Map<string, DecisionItem>()
    for (const item of [...mapped, ...(decisionsProp ?? []), ...(shouldPullExternal ? externalItems : [])]) {
      if (!byId.has(item.id)) byId.set(item.id, item)
    }
    return [...byId.values()]
  }, [approvals, decisionsProp, externalItems, shouldPullExternal])

  const defaultDecide = useCallback(
    async (item: DecisionItem, optionId: string) => {
      const outcome = await registry.decide(item, optionId)
      if (outcome.ok && item.source === 'internal' && shouldPullExternal) {
        const remaining = await registry.list()
        setExternalItems(remaining)
      }
      return outcome
    },
    [registry, shouldPullExternal]
  )

  const defaultOpen = useCallback((item: DecisionItem) => {
    jumpToDecision(item)
  }, [])

  const resolveSourceName = useCallback(
    (item: DecisionItem) => {
      if (item.roomId) return rooms.find((room) => room.id === item.roomId)?.title ?? item.roomId
      if (item.botId) return bots.find((bot) => bot.id === item.botId)?.name ?? item.botId
      return undefined
    },
    [bots, rooms]
  )

  return (
    <DecisionInbox
      items={items}
      onDecide={onDecideProp ?? defaultDecide}
      onOpen={onOpenProp ?? defaultOpen}
      sourceName={resolveSourceName}
      hideWhenEmpty={hideWhenEmpty}
      showHeader={showHeader}
    />
  )
}
