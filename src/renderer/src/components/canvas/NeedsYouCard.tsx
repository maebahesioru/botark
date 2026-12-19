import { memo, useState, type ReactNode } from 'react'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Clock3,
  MessageCircle
} from 'lucide-react'
import type { MuseApprovalOption, PlatformId } from '@adapters/types'
import { extractApprovalMetadata, resolveApprovalOptions } from '@shared/museApprovals'
import { formatApprovalOptionLabel, formatApprovalTitle } from '@/components/chat/ApprovalCard'
import { ArkConsensusSealSvg, ArkShieldVaultSvg } from '@/components/ui/ArkGlyphs'
import { Button } from '@/components/ui/Button'
import { desktopCopy, desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { cn } from '@/lib/cn'
import { usePrefsStore } from '@/store/prefsStore'
import type { NeedsYouItem } from '@/workspace/canvasModel'
import { formatRelativeTime, isPrimaryApprovalOption, needsYouDisplayTitle } from './canvasView'

export interface NeedsYouCardProps {
  item: NeedsYouItem
  sourceName?: string
  busyKey?: string
  onDecide: (accountId: string, platformId: PlatformId, approvalId: string, option: MuseApprovalOption) => Promise<void>
  onOpen: (item: NeedsYouItem) => void
}

const KIND_META: Record<
  Exclude<NeedsYouItem['kind'], 'approval'>,
  { icon: ReactNode; zh: string; en: string; badgeClass: string }
> = {
  failed: {
    icon: <AlertCircle className="size-3.5" aria-hidden />,
    zh: '发送失败',
    en: 'Failed',
    badgeClass: 'bg-status-error/10 text-status-error-ink'
  },
  'no-reply': {
    icon: <Clock3 className="size-3.5" aria-hidden />,
    zh: '未收到回复',
    en: 'No reply',
    badgeClass: 'bg-status-attention/12 text-status-attention-ink'
  },
  'room-error': {
    icon: <AlertTriangle className="size-3.5" aria-hidden />,
    zh: '房间异常',
    en: 'Room issue',
    badgeClass: 'bg-status-error/10 text-status-error-ink'
  },
  unread: {
    icon: <MessageCircle className="size-3.5" aria-hidden />,
    zh: '未读回复',
    en: 'Unread',
    badgeClass: 'bg-accent-50 text-accent-600'
  },
  final: {
    icon: <ArkConsensusSealSvg className="size-3.5" />,
    zh: '最终交付',
    en: 'Final',
    badgeClass: 'bg-status-online/12 text-status-online-ink'
  }
}

function ApprovalNeedsYouCard({
  item,
  sourceName,
  busy,
  onDecide
}: {
  item: Extract<NeedsYouItem, { kind: 'approval' }>
  sourceName?: string
  busy: boolean
  onDecide: NeedsYouCardProps['onDecide']
}) {
  useDesktopLocale()
  const [open, setOpen] = useState(false)
  const { approval } = item
  const meta = extractApprovalMetadata(approval)
  const options = resolveApprovalOptions(approval)
  const title = formatApprovalTitle(approval)
  const description = approval.detail ?? approval.reason
  const host = approval.host
  const facts: Array<[string, string]> = []
  if (meta.filename) facts.push([desktopCopy('文件', 'File'), meta.filename])
  if (host) facts.push([desktopCopy('目标', 'Destination'), `${meta.scheme ?? 'https'}://${host}${meta.path ?? ''}`])
  if (meta.method) facts.push([desktopCopy('方法', 'Method'), meta.method])
  if (meta.serviceName) facts.push([desktopCopy('服务', 'Service'), meta.serviceName])
  if (approval.reason && approval.reason !== description) {
    facts.push([desktopCopy('原因', 'Reason'), approval.reason])
  }

  return (
    <div className="rounded-2xl border border-line bg-surface p-3.5 shadow-soft">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-status-attention/12 text-status-attention-ink">
          <ArkShieldVaultSvg className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-status-attention/12 px-2 py-0.5 text-[11px] font-medium text-status-attention-ink">
              {desktopCopy('待审批', 'Approval')}
            </span>
            {sourceName && <span className="truncate text-[11.5px] text-ink-muted">{sourceName}</span>}
          </div>
          <p className="mt-1.5 text-[14px] leading-5 font-medium text-ink">{title}</p>
          {description && <p className="mt-0.5 line-clamp-2 text-[13px] leading-[19px] text-ink-secondary">{description}</p>}
          {meta.filename && !open && (
            <p className="mt-1 truncate font-mono text-[11.5px] text-ink-muted">{meta.filename}</p>
          )}
          {(facts.length > 0 || meta.preview != null) && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="mt-1 inline-flex items-center gap-0.5 text-[12px] text-ink-muted hover:text-ink"
            >
              {open ? desktopCopy('收起详情', 'Hide details') : desktopCopy('查看详情', 'Show details')}
              <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
            </button>
          )}
          {open && (
            <div className="mt-1.5 animate-veil-in rounded-lg bg-sunken px-3 py-2 text-[12px]">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {facts.map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="text-ink-muted">{key}</dt>
                    <dd className="min-w-0 break-all text-ink">{value}</dd>
                  </div>
                ))}
              </dl>
              {meta.preview != null && (
                <pre className="mt-1.5 max-h-40 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap text-ink-secondary">
                  {typeof meta.preview === 'string' ? meta.preview : JSON.stringify(meta.preview, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5">
        {options.map((option, index) => (
          <Button
            key={`${option.kind}:${option.scope ?? index}`}
            size="sm"
            variant={isPrimaryApprovalOption(option, index) ? 'primary' : option.kind.startsWith('deny') ? 'danger' : 'secondary'}
            disabled={busy}
            onClick={() => void onDecide(item.accountId, item.platformId, approval.id, option)}
          >
            {formatApprovalOptionLabel(approval, option, meta.serviceName)}
          </Button>
        ))}
      </div>
    </div>
  )
}

export const NeedsYouCard = memo(function NeedsYouCard({
  item,
  sourceName,
  busyKey,
  onDecide,
  onOpen
}: NeedsYouCardProps) {
  const locale = usePrefsStore((s) => s.locale)
  if (item.kind === 'approval') {
    return (
      <ApprovalNeedsYouCard
        item={item}
        sourceName={sourceName}
        busy={busyKey === `${item.accountId}:${item.approval.id}`}
        onDecide={onDecide}
      />
    )
  }

  const meta = KIND_META[item.kind]
  const timestamp = formatRelativeTime(item.at, Date.now(), locale)
  const actionLabel = item.kind === 'unread' || item.kind === 'final'
    ? desktopCopy('查看', 'Open')
    : desktopCopy('处理', 'Review')

  return (
    <div className="rounded-2xl border border-line bg-surface p-3.5 shadow-soft">
      <div className="flex items-start gap-2.5">
        <span className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-full', meta.badgeClass)}>
          {meta.icon}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium', meta.badgeClass)}>
              {desktopCopy(meta.zh, meta.en)}
            </span>
            {sourceName && <span className="min-w-0 truncate text-[11.5px] text-ink-muted">{sourceName}</span>}
            {timestamp && <span className="ml-auto shrink-0 text-[11px] text-ink-faint tabular-nums">{timestamp}</span>}
          </div>
          <p className="mt-1.5 truncate text-[14px] leading-5 font-medium text-ink">{needsYouDisplayTitle(item, locale)}</p>
          {item.detail && <p className="mt-0.5 line-clamp-2 text-[13px] leading-[19px] text-ink-secondary">{desktopNotice(item.detail)}</p>}
          <div className="mt-2.5 flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => onOpen(item)}>
              {actionLabel}
              <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
})
