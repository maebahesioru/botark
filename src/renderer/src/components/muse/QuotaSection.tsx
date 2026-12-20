import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { EmptyLine, Section } from '@/components/info/Section'
import { RefreshButton } from '@/components/muse/RefreshButton'
import {
  createQuotaRequestGate,
  describeMuseQuotaError,
  resolveQuotaView,
  type QuotaViewState
} from '@/components/muse/quotaDisplay'
import { getBridge } from '@/lib/bridge'
import { isOnlineAccountStatus } from '@/lib/sidebarCompat'
import { useBotStore } from '@/store/botStore'
import { t } from '@/lib/i18n'

function ProgressBar({ value }: { value: number }) {
  const pct = Math.max(0, Math.min(100, value))
  return (
    <div
      className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="h-full rounded-full bg-ink/70 transition-[width] duration-300" style={{ width: `${pct}%` }} />
    </div>
  )
}

const QUOTA_REFRESH_WATCHDOG_MS = 30_000

export function QuotaSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const [view, setView] = useState<QuotaViewState>({ accountId, snap: null })
  const [loadingAccount, setLoadingAccount] = useState<string | null>(null)
  const gateRef = useRef<ReturnType<typeof createQuotaRequestGate> | null>(null)
  gateRef.current ??= createQuotaRequestGate()
  const gate = gateRef.current
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const status = useBotStore((s) => s.accounts[accountId]?.status)

  const clearWatchdog = useCallback(() => {
    if (watchdogRef.current !== null) {
      clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }, [])

  const refresh = useCallback(async () => {
    const muse = getBridge()?.muse
    if (!muse?.refreshQuota) return
    const token = gate.begin()
    clearWatchdog()
    watchdogRef.current = setTimeout(() => {
      if (!gate.isCurrent(token)) return
      gate.invalidate()
      setLoadingAccount(null)
      setView((prev) => {
        if (prev.accountId !== accountId || prev.snap?.subscription || prev.error) return prev
        return {
          ...prev,
          error: describeMuseQuotaError({ error: 'quota: request timed out', errorCode: 'timeout' })
        }
      })
    }, QUOTA_REFRESH_WATCHDOG_MS)
    setLoadingAccount(accountId)
    setView((prev) => (
      prev.accountId === accountId
        ? { ...prev, error: undefined }
        : { accountId, snap: null }
    ))
    try {
      const next = await muse.refreshQuota(accountId)
      if (!gate.isCurrent(token)) return
      setView({ accountId, snap: next, error: describeMuseQuotaError(next) })
    } catch (err) {
      if (!gate.isCurrent(token)) return
      setView((prev) => ({
        accountId,
        snap: prev.accountId === accountId ? prev.snap : null,
        error: describeMuseQuotaError(err)
      }))
    } finally {
      if (gate.isCurrent(token)) {
        clearWatchdog()
        setLoadingAccount(null)
      }
    }
  }, [accountId, gate, clearWatchdog])

  useEffect(() => clearWatchdog, [clearWatchdog])

  useEffect(() => {
    gate.invalidate()
    clearWatchdog()
    setLoadingAccount(null)
    setView({ accountId, snap: null })
    let cancelled = false
    const muse = getBridge()?.muse
    if (muse?.getQuota) {
      void muse.getQuota(accountId).then((cached) => {
        if (cancelled || !cached) return
        setView((prev) => {
          if (prev.accountId !== accountId || prev.snap) return prev
          return { accountId, snap: cached, error: describeMuseQuotaError(cached) }
        })
      }).catch(() => undefined)
    }
    return () => { cancelled = true }
  }, [accountId, gate, clearWatchdog])

  useEffect(() => {
    if (isOnlineAccountStatus(status)) {
      void refresh()
    } else {
      gate.invalidate()
      clearWatchdog()
      setLoadingAccount(null)
    }
  }, [refresh, status, gate, clearWatchdog])

  useEffect(() => {
    const muse = getBridge()?.muse
    if (!muse?.onEvent) return
    return muse.onEvent((event) => {
      if (event.type === 'quota' && event.accountId === accountId) {
        clearWatchdog()
        setLoadingAccount(null)
        setView({ accountId, snap: event.snapshot, error: describeMuseQuotaError(event.snapshot) })
      }
    })
  }, [accountId, clearWatchdog])

  const { snap, error } = resolveQuotaView(view, accountId)
  const loading = loadingAccount === accountId
  const sub = snap?.subscription
  const online = isOnlineAccountStatus(status)
  const openMuseWeb = () => {
    void getBridge()?.muse?.openExternal?.('https://muse.ai/')
  }

  return (
    <Section title={desktopCopy("额度管理", "Manage quotas")} action={<RefreshButton loading={loading} onClick={() => void refresh()} />}>
      {error && <p className="pb-1 text-[12px] text-status-error">{error}</p>}
      {!sub ? (
        <div className="flex items-center justify-between gap-2">
          <EmptyLine>{loading ? t('Loading usage…') : online ? t('Usage unavailable') : desktopCopy("请先登录 Muse 账号", "Sign in to Muse first.")}</EmptyLine>
          {!loading && online && (
            <button
              type="button"
              onClick={openMuseWeb}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] text-ink-secondary hover:bg-hover hover:text-ink"
            >
              <span>{desktopCopy("前往 Muse 查看", "Go to Muse")}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden />
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2 py-0.5">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-[13px] font-medium text-ink">{sub.tier.name}</p>
            {sub.statusSubtitle && <p className="shrink-0 text-[11px] text-ink-muted">{sub.statusSubtitle}</p>}
          </div>
          {sub.usage.state === 'METERED' && (
            <div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[12px] text-ink-secondary">{sub.usageRowLabel || t('Usage')}</span>
                <span className="text-[12px] text-ink">
                  {sub.usageRowValueLabel || `${sub.usage.percentUsed}% used`}
                </span>
              </div>
              <ProgressBar value={sub.usage.percentUsed} />
              {sub.usageRowFooter && <p className="mt-1 text-[11px] text-ink-muted">{sub.usageRowFooter}</p>}
            </div>
          )}
          {sub.usage.state === 'UNLIMITED' && <p className="text-[12px] text-ink-secondary">{t('Unlimited usage')}</p>}
          {(sub.topupRowLabel || sub.topupRowValueLabel) && (
            <div className="flex items-baseline justify-between gap-2 border-t border-line pt-2">
              <span className="text-[12px] text-ink-secondary">{sub.topupRowLabel || t('Additional tokens')}</span>
              {sub.topupRowValueLabel && <span className="text-[12px] text-ink tabular-nums">{sub.topupRowValueLabel}</span>}
            </div>
          )}
          {snap?.stale && <p className="text-[11px] text-status-attention">{t('Showing last known usage')}</p>}
        </div>
      )}
    </Section>
  )
}
