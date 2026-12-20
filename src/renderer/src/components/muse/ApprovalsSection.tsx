import { desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { adapterRegistry } from '@adapters/registry'
import type { MuseApproval, MuseApprovalOption } from '@adapters/types'
import { extractApprovalMetadata, resolveApprovalOptions } from '@shared/museApprovals'
import { formatApprovalOptionLabel, formatApprovalTitle } from '@/components/chat/ApprovalCard'
import { EmptyLine, Section } from '@/components/info/Section'
import { Button } from '@/components/ui/Button'
import { RefreshButton } from './RefreshButton'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'
import { t } from '@/lib/i18n'

type HistoryItem = {
  id: string
  title: string
  decision: string
  host?: string
  atMs?: number
}

function parseHistory(raw: unknown): HistoryItem[] {
  if (!raw || typeof raw !== 'object') return []
  const o = raw as Record<string, unknown>
  const list =
    (Array.isArray(o['history']) && o['history']) ||
    (Array.isArray(o['recent_approvals']) && o['recent_approvals']) ||
    (Array.isArray(o['recent']) && o['recent']) ||
    (Array.isArray(o['items']) && o['items']) ||
    (Array.isArray(o['approvals']) && o['approvals']) ||
    (Array.isArray(raw) ? raw : [])
  const out: HistoryItem[] = []
  for (const row of list.slice(0, 20)) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const display = (r['display'] as Record<string, unknown> | undefined) ?? {}
    const pq = (display['permission_question'] as Record<string, unknown> | undefined) ?? {}
    const id = String(r['approval_id'] ?? r['id'] ?? out.length)
    const title = String(
      pq['text'] ??
        display['title'] ??
        display['action_description'] ??
        r['action_description'] ??
        r['title'] ??
        r['host'] ??
        id
    )
    const decision = String(r['decision'] ?? r['status'] ?? 'decided')
    out.push({
      id,
      title,
      decision,
      host: typeof r['host'] === 'string' ? r['host'] : undefined,
      atMs:
        typeof r['decided_at_ms'] === 'number'
          ? r['decided_at_ms']
          : typeof r['updated_at_ms'] === 'number'
            ? r['updated_at_ms']
            : undefined
    })
  }
  return out
}

export function ApprovalsSection({
  accountId,
  platformId = 'meta-muse'
}: {
  accountId: string
  platformId?: 'meta-muse' | 'grok' | 'hermes' | 'ds-bot'
}) {
  return <AccountApprovalsSection key={`${platformId}:${accountId}`} accountId={accountId} platformId={platformId} />
}

function AccountApprovalsSection({
  accountId,
  platformId = 'meta-muse'
}: {
  accountId: string
  platformId?: 'meta-muse' | 'grok' | 'hermes' | 'ds-bot'
}) {
  useDesktopLocale()
  const [pending, setPending] = useState<MuseApproval[]>([])
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [busyId, setBusyId] = useState<string>()
  const [editId, setEditId] = useState<string>()
  const [editText, setEditText] = useState('')
  // Match MuseAdapter.listApprovals and Workspace Canvas: any non-offline account
  // (including 'error' / 'connecting') may still hold pending Sentinel cards.
  const active = useBotStore((s) => {
    const status = s.accounts[accountId]?.status
    return status !== undefined && status !== 'offline'
  })
  const request = useRef(0)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted.current) return
    const adapter = adapterRegistry.get(platformId)
    if (!adapter?.listApprovals) return
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setLoading(true)
    setError(undefined)
    try {
      const next = await adapter.listApprovals(accountId)
      if (!current()) return
      setPending(next)
      if (showHistory && platformId === 'meta-muse') {
        const muse = getBridge()?.muse
        if (muse?.rpc) {
          const histRaw = await muse.rpc({ accountId, method: 'egress.approval.history', params: {} }).catch(() => null)
          if (current()) setHistory(parseHistory(histRaw))
        }
      }
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, [accountId, platformId, showHistory])

  useEffect(() => {
    if (active) void refresh()
    else setLoading(false)
    return () => { request.current++ }
  }, [refresh, active])

  useEffect(() => {
    const adapter = adapterRegistry.get(platformId)
    if (!adapter?.subscribe) return
    return adapter.subscribe((event) => {
      if (event.type === 'approvals' && event.accountId === accountId) {
        setPending(event.pending)
      }
    })
  }, [accountId, platformId])

  const decide = async (approvalId: string, option: MuseApprovalOption) => {
    const adapter = adapterRegistry.get(platformId)
    if (!adapter?.decideApproval) return
    setBusyId(approvalId)
    setError(undefined)
    try {
      await adapter.decideApproval(accountId, approvalId, option.kind, {
        scope: option.scope,
        opensUrl: option.opensUrl
      })
      if (mounted.current) await refresh()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const openEditableMessage = async (approvalId: string) => {
    if (editId === approvalId) {
      setEditId(undefined)
      return
    }
    const muse = getBridge()?.muse
    if (!muse?.rpc) return
    setBusyId(approvalId)
    try {
      const raw = await muse.rpc({
        accountId,
        method: 'egress.approval.editable_message',
        params: { approval_id: approvalId }
      })
      if (!mounted.current) return
      const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
      setEditText(String(o['message'] ?? o['body'] ?? o['text'] ?? JSON.stringify(raw, null, 2)))
      setEditId(approvalId)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const saveEditableMessage = async (approvalId: string) => {
    const muse = getBridge()?.muse
    if (!muse?.rpc) return
    setBusyId(approvalId)
    try {
      await muse.rpc({
        accountId,
        method: 'egress.approval.edit_message',
        params: { approval_id: approvalId, message: editText, text: editText }
      })
      if (!mounted.current) return
      setEditId(undefined)
      await refresh()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  return (
    <Section
      title={t('Approvals')}
      count={pending.length}
      action={<RefreshButton loading={loading} onClick={() => void refresh()} />}
    >
      {error && <p className="pb-1 text-[12px] text-status-error">{desktopNotice(error)}</p>}
      <div className="mb-1.5 flex items-center justify-end">
        <Button size="sm" variant="ghost" onClick={() => setShowHistory((v) => !v)}>
          {showHistory ? t('Hide history') : t('History')}
        </Button>
      </div>
      {pending.length === 0 ? (
        <EmptyLine>{t('No pending approvals')}</EmptyLine>
      ) : (
        <ul className="flex flex-col gap-2 py-0.5">
          {pending.map((a) => {
            const opts = resolveApprovalOptions(a)
            const meta = extractApprovalMetadata(a)
            const isEditable = meta.editableMessage
            return (
              <li key={a.id} className="animate-step-in rounded-lg bg-status-attention/8 p-2.5">
                <p className="text-[13px] font-medium text-ink">{formatApprovalTitle(a)}</p>
                {a.detail && <p className="mt-0.5 text-[12px] text-ink-secondary">{a.detail}</p>}
                {meta.filename && (
                  <p className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">{meta.filename}</p>
                )}
                {editId === a.id && (
                  <div className="mt-2 flex flex-col gap-1.5">
                    <textarea
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      rows={3}
                      className="w-full rounded-lg border border-line bg-surface p-2 text-[12px] text-ink outline-none"
                    />
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="primary" disabled={busyId === a.id} onClick={() => void saveEditableMessage(a.id)}>
                        {t('Save')}
                      </Button>
                      <Button size="sm" onClick={() => setEditId(undefined)}>
                        {t('Cancel')}
                      </Button>
                    </div>
                  </div>
                )}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {opts.map((opt, i) => (
                    <Button
                      key={`${opt.kind}:${opt.scope ?? i}`}
                      size="sm"
                      variant={
                        i === 0 && (opt.kind === 'allow_once' || opt.kind === 'allow_session' || opt.kind === 'allow_always')
                          ? 'primary'
                          : 'secondary'
                      }
                      disabled={busyId === a.id}
                      onClick={() => void decide(a.id, opt)}
                    >
                      {formatApprovalOptionLabel(a, opt, meta.serviceName)}
                    </Button>
                  ))}
                  {isEditable && (
                    <Button size="sm" variant="ghost" disabled={busyId === a.id} onClick={() => void openEditableMessage(a.id)}>
                      {t('Edit message')}
                    </Button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {showHistory && (
        <div className="mt-2 border-t border-line pt-2">
          <p className="mb-1 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">{t('Approval history')}</p>
          {history.length === 0 ? (
            <EmptyLine>{t('No history')}</EmptyLine>
          ) : (
            <ul className="flex flex-col gap-1">
              {history.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-2 rounded bg-surface px-2 py-1 text-[11px]">
                  <span className="min-w-0 truncate text-ink">{h.host || h.title}</span>
                  <span className="shrink-0 font-mono text-ink-secondary">{h.decision}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  )
}
