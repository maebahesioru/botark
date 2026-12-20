import { desktopCopy, desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MuseSchedule, MuseTaskRun } from '@shared/ipc'
import { EmptyLine, Section } from '@/components/info/Section'
import { Button } from '@/components/ui/Button'
import { RefreshButton } from '@/components/muse/RefreshButton'
import { getBridge } from '@/lib/bridge'
import { cleanSidebarError, isOnlineAccountStatus } from '@/lib/sidebarCompat'
import { useBotStore } from '@/store/botStore'
import { t } from '@/lib/i18n'

function formatNext(utc: number | null, tz: string | null): string {
  if (utc == null || utc <= 0) return '—'
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: tz || undefined
    }).format(new Date(utc * 1000))
  } catch {
    return new Date(utc * 1000).toLocaleString()
  }
}

function ScheduleRow({
  item,
  busyId,
  confirmId,
  onRun,
  onAskDelete,
  onConfirmDelete,
  onHistory
}: {
  item: MuseSchedule
  busyId?: string
  confirmId?: string
  onRun: (id: string) => void
  onAskDelete: (id: string) => void
  onConfirmDelete: (id: string) => void
  onHistory: (id: string) => void
}) {
  const confirming = confirmId === item.id
  return (
    <li className="animate-step-in rounded-lg border border-line/60 bg-surface/40 p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium text-ink">{item.title}</p>
          <p className="mt-0.5 text-[12px] text-ink-secondary">{item.cadenceLabel}</p>
          <p className="mt-0.5 text-[11px] text-ink-muted">Next · {formatNext(item.nextRunAtUtc, item.timezone)}</p>
        </div>
        <span className="shrink-0 rounded-full bg-hover px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-ink-secondary">
          {item.enabled ? t('Active') : t('Paused')}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button size="sm" disabled={busyId === item.id} onClick={() => onRun(item.id)}>
          {t('Run now')}
        </Button>
        <Button size="sm" disabled={busyId === item.id} onClick={() => onHistory(item.id)}>
          {t('History')}
        </Button>
        <Button
          size="sm"
          variant={confirming ? 'primary' : undefined}
          disabled={busyId === item.id}
          onClick={() => (confirming ? onConfirmDelete(item.id) : onAskDelete(item.id))}
        >
          {confirming ? t('Click again to delete') : t('Delete')}
        </Button>
      </div>
    </li>
  )
}

export function SchedulesSection({ accountId }: { accountId: string }) {
  return <AccountSchedulesSection key={accountId} accountId={accountId} />
}

function AccountSchedulesSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const [items, setItems] = useState<MuseSchedule[]>([])
  const [runs, setRuns] = useState<MuseTaskRun[]>([])
  const [runsFor, setRunsFor] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [busyId, setBusyId] = useState<string>()
  const [confirmId, setConfirmId] = useState<string>()
  const connected = useBotStore((s) => isOnlineAccountStatus(s.accounts[accountId]?.status))
  const request = useRef(0)
  const historyRequest = useRef(0)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted.current) return
    const muse = getBridge()?.muse
    if (!muse?.listSchedules) return
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setLoading(true)
    setError(undefined)
    try {
      const next = await muse.listSchedules(accountId)
      if (current()) setItems(next)
    } catch (err) {
      if (current()) setError(cleanSidebarError(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    if (connected) void refresh()
    else setLoading(false)
    return () => { request.current++ }
  }, [refresh, connected])

  useEffect(() => {
    const muse = getBridge()?.muse
    if (!muse?.onEvent) return
    return muse.onEvent((event) => {
      if (event.type === 'schedules' && event.accountId === accountId) setItems(event.schedules)
    })
  }, [accountId])

  const { active, paused } = useMemo(() => {
    const visible = items.filter((s) => !s.isHeartbeat)
    return {
      active: visible.filter((s) => s.enabled),
      paused: visible.filter((s) => !s.enabled)
    }
  }, [items])

  const runNow = async (id: string) => {
    const muse = getBridge()?.muse
    if (!muse?.runSchedule) return
    setBusyId(id)
    setError(undefined)
    try {
      await muse.runSchedule(accountId, id)
      if (mounted.current) await refresh()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const deleteTask = async (id: string) => {
    const muse = getBridge()?.muse
    if (!muse?.deleteSchedule) return
    setBusyId(id)
    setError(undefined)
    try {
      await muse.deleteSchedule(accountId, id)
      if (!mounted.current) return
      setConfirmId(undefined)
      await refresh()
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const loadHistory = async (id: string) => {
    const muse = getBridge()?.muse
    if (!muse?.listScheduleRuns) return
    const version = ++historyRequest.current
    const current = () => mounted.current && historyRequest.current === version
    setBusyId(id)
    setError(undefined)
    try {
      const next = await muse.listScheduleRuns(accountId, id)
      if (!current()) return
      setRunsFor(id)
      setRuns(next)
    } catch (err) {
      if (current()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusyId(undefined)
    }
  }

  const renderGroup = (title: string, list: MuseSchedule[]) => (
    <div className="mb-3">
      <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">{title}</p>
      {list.length === 0 ? (
        <EmptyLine>{t('None')}</EmptyLine>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((item) => (
            <ScheduleRow
              key={item.id}
              item={item}
              busyId={busyId}
              confirmId={confirmId}
              onRun={(id) => void runNow(id)}
              onAskDelete={setConfirmId}
              onConfirmDelete={(id) => void deleteTask(id)}
              onHistory={(id) => void loadHistory(id)}
            />
          ))}
        </ul>
      )}
    </div>
  )

  return (
    <Section
      title={desktopCopy("定时任务", "Scheduled tasks")}
      count={active.length + paused.length || undefined}
      action={<RefreshButton loading={loading} onClick={() => void refresh()} />}
    >
      {error && <p className="pb-1 text-[12px] text-status-error">{desktopNotice(error)}</p>}
      {active.length === 0 && paused.length === 0 ? (
        <EmptyLine>{desktopCopy("暂无定时任务", "No scheduled tasks")}</EmptyLine>
      ) : (
        <>
          {active.length > 0 && renderGroup(t('Active'), active)}
          {paused.length > 0 && renderGroup(t('Paused'), paused)}
        </>
      )}
      {runsFor && (
        <div className="mt-2 rounded-lg bg-hover/50 px-2.5 py-2">
          <p className="text-[12px] font-medium text-ink">History · {runsFor.slice(0, 8)}…</p>
          {runs.length === 0 ? (
            <EmptyLine>{t('No runs')}</EmptyLine>
          ) : (
            <ul className="mt-1 flex flex-col gap-1">
              {runs.slice(0, 8).map((r) => (
                <li key={r.id} className="text-[11px] text-ink-secondary">
                  {r.status}
                  {r.startedAtUtc ? ` · ${formatNext(r.startedAtUtc, null)}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Section>
  )
}
