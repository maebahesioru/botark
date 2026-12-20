import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Download, LogOut, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { t } from '@/lib/i18n'
import { createId } from '@shared/id'
import { Button } from '@/components/ui/Button'
import { StatusDot } from '@/components/ui/Status'
import { cn } from '@/lib/cn'
import { getBridge } from '@/lib/bridge'
import { useBotStore } from '@/store/botStore'

/** Mask a login handle so emails are not shown verbatim in the UI. */
function maskHandle(handle: string | undefined): string {
  if (!handle) return ''
  const at = handle.indexOf('@')
  if (at <= 0) return handle
  const name = handle.slice(0, at)
  return `${name.slice(0, 2)}***${handle.slice(at)}`
}

/**
 * Settings → Today: accounts imported from the Today desktop app's
 * provisioned credential file. Adding a bot goes through the New bot flow.
 */
export function TodayAccountsSettingsPanel() {
  useDesktopLocale()
  const bots = useBotStore((s) => s.bots)
  const accounts = useBotStore((s) => s.accounts)
  const selectBot = useBotStore((s) => s.selectBot)
  const connectAccount = useBotStore((s) => s.connectAccount)
  const signOutAccount = useBotStore((s) => s.signOutAccount)
  const removeBot = useBotStore((s) => s.removeBot)
  const addBot = useBotStore((s) => s.addBot)
  const setSettingsOpen = useBotStore((s) => s.setSettingsOpen)
  const setAddBotOpen = useBotStore((s) => s.setAddBotOpen)

  const todayAccounts = Object.values(accounts).filter((a) => a.platformId === 'today')
  const todayBots = bots.filter((b) => b.platformId === 'today')

  const [checkingId, setCheckingId] = useState<string | null>(null)
  const [summary, setSummary] = useState<{ plan?: string; remaining?: number | null; resetAt?: string; connectors?: number; names?: string[] }>({})

  useEffect(() => {
    const api = getBridge()?.today
    const acc = todayAccounts[0]
    if (!api?.rpc || !acc) return
    let cancelled = false
    void (async () => {
      try {
        const [st, cn] = await Promise.all([
          api.rpc({ accountId: acc.id, op: 'status' }),
          api.rpc({ accountId: acc.id, op: 'connectors' })
        ])
        if (cancelled) return
        const next: typeof summary = {}
        if (st.ok && st.data && typeof st.data === 'object') {
          const d = (st.data as { data?: { status?: { display?: { title?: string }; usage?: { remainingPercent?: number; resetAt?: string } } } }).data?.status
          next.plan = d?.display?.title
          next.remaining = d?.usage?.remainingPercent
          next.resetAt = d?.usage?.resetAt
        }
        if (cn.ok && cn.data && typeof cn.data === 'object') {
          const list = (cn.data as { data?: Array<{ name?: string }> }).data
          if (Array.isArray(list)) {
            next.connectors = list.length
            next.names = list.map((c) => c.name).filter((n): n is string => Boolean(n)).slice(0, 6)
          }
        }
        setSummary(next)
      } catch {
        /* summary is best-effort */
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todayAccounts.length])
  const [hint, setHint] = useState<string>()
  const [error, setError] = useState<string>()
  const [importing, setImporting] = useState(false)

  const handleAddBot = () => {
    setSettingsOpen(false)
    setAddBotOpen(true, 'today')
  }

  /** Import one more Today desktop credential directly from the empty state. */
  const handleImportNew = useCallback(async () => {
    setError(undefined)
    setHint(undefined)
    setImporting(true)
    try {
      const api = getBridge()?.today
      if (!api?.importCredentials) {
        setError(t('Today bridge unavailable (Electron main required)'))
        return
      }
      const accountId = createId('acc')
      const res = await api.importCredentials({ accountId })
      if (!res?.signedIn) {
        setError(t(res?.detail || 'No Today credential found (sign in to the Today desktop app first)'))
        return
      }
      addBot({
        platformId: 'today',
        name: res.displayName ? `Today · ${res.displayName}` : 'Today',
        accounts: [
          {
            key: accountId,
            accountId,
            displayName: res.displayName || 'Today',
            handle: res.handle || ''
          }
        ]
      })
      setHint(desktopCopy('已导入 Today 凭据', 'Imported the Today credential'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }, [addBot])

  const handleRecheck = async (accountId: string) => {
    setCheckingId(accountId)
    setError(undefined)
    setHint(undefined)
    try {
      await connectAccount(accountId)
      setHint(desktopCopy('已重新检查 Today 连接', 'Rechecked the Today connection'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCheckingId(null)
    }
  }

  const handleReimport = useCallback(
    async (accountId: string) => {
      setError(undefined)
      setHint(undefined)
      try {
        const res = await getBridge()?.today?.importCredentials({ accountId })
        if (res?.signedIn) {
          await connectAccount(accountId)
          setHint(desktopCopy('已重新导入 Today 凭据', 'Re-imported the Today credential'))
        } else {
          setError(desktopCopy('未找到 Today 凭据（请先在 Today 桌面端登录）', 'No Today credential found (sign in to the Today desktop app first)'))
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    },
    [connectAccount]
  )

  const handleRemoveAccount = async (accountId: string) => {
    const ownedBots = todayBots.filter((b) => b.accountIds.includes(accountId))
    await signOutAccount(accountId)
    for (const bot of ownedBots) await removeBot(bot.id)
    setHint(desktopCopy('已断开并移除该 Today Bot', 'Disconnected and removed the Today bot'))
  }

  const [, force] = useState(0)
  useEffect(() => {
    force((n) => n + 1)
  }, [])

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-tight text-ink">
            {desktopCopy('Today Bot 管理', 'Today bot management')}
          </h2>
          <p className="mt-0.5 text-[13px] text-ink-secondary">
            {desktopCopy(
              '通过 Today 桌面应用签发的凭据连接 Today 个人智能体（API：/v1/messages）',
              'Today personal agent, using the credential issued by the Today desktop app (API: /v1/messages)'
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={importing} onClick={() => void handleImportNew()}>
            <Download className={cn('size-3.5', importing && 'animate-pulse')} />
            {desktopCopy('导入 Today 凭据', 'Import Today credential')}
          </Button>
          <Button size="sm" variant="primary" onClick={handleAddBot}>
            <Plus className="size-3.5" />
            {desktopCopy('添加 Today Bot', 'Add Today bot')}
          </Button>
        </div>
      </div>

      {hint && (
        <div className="flex items-center gap-2 rounded-xl border border-status-online/30 bg-status-online/8 px-3.5 py-2.5 text-[12.5px] text-status-online-ink">
          <CheckCircle2 className="size-4 shrink-0" />
          <span>{t(hint)}</span>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-status-error/30 bg-status-error/8 px-3.5 py-2.5 text-[12.5px] text-status-error">
          {t(error)}
        </div>
      )}

      {todayAccounts.length > 0 && (summary.plan || summary.connectors !== undefined) && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-soft">
            <div className="text-[12px] font-semibold text-ink-secondary">
              {desktopCopy('剩余额度', 'Remaining usage')}
            </div>
            <div className="mt-1 text-[15px] font-semibold text-ink">
              {summary.plan ?? desktopCopy('未知', 'Unknown')}
              {typeof summary.remaining === 'number' ? ` · ${summary.remaining}%` : ''}
            </div>
            {summary.resetAt && (
              <div className="mt-1 text-[11.5px] text-ink-muted">
                {desktopCopy('重置时间', 'Resets')}: {new Date(summary.resetAt).toLocaleString()}
              </div>
            )}
          </div>
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-soft">
            <div className="text-[12px] font-semibold text-ink-secondary">
              {desktopCopy('连接器', 'Connectors')}
            </div>
            <div className="mt-1 text-[15px] font-semibold text-ink">{summary.connectors ?? 0}</div>
            {summary.names?.length ? (
              <div className="mt-1 truncate text-[11.5px] text-ink-muted">{summary.names.join(' · ')}</div>
            ) : null}
          </div>
        </div>
      )}

      {todayAccounts.length === 0 ? (
        <div className="rounded-2xl border border-line bg-surface p-4 text-[13px] text-ink-secondary shadow-soft">
          {desktopCopy(
            '尚未连接 Today。点击「添加 Today Bot」，或在 Today 桌面端登录后重新导入凭据。',
            'No Today account connected yet. Use “Add Today bot”, or sign in to the Today desktop app and import the credential.'
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <h3 className="text-[13px] font-semibold text-ink-secondary">
            {desktopCopy('已连接的 Today Bot（{0}）', 'Connected Today bots ({0})', [todayAccounts.length])}
          </h3>
          {todayAccounts.map((acc) => {
            const ownedBots = todayBots.filter((b) => b.accountIds.includes(acc.id))
            const isChecking = checkingId === acc.id
            return (
              <div
                key={acc.id}
                className="flex flex-col gap-2.5 rounded-2xl border border-line bg-surface p-4 shadow-soft"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <StatusDot status={acc.status} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[14px] font-semibold text-ink">
                          {acc.label || acc.displayName || 'Today'}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[11.5px] text-ink-muted">
                        {maskHandle(acc.handle) || acc.id}
                      </p>
                      {acc.statusDetail && (
                        <p className="truncate text-[11.5px] text-status-error">{t(acc.statusDetail)}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" variant="secondary" disabled={isChecking} onClick={() => void handleRecheck(acc.id)}>
                      <RefreshCw className={cn('size-3.5', isChecking && 'animate-spin')} />
                      {desktopCopy('重新检查', 'Re-check')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void handleReimport(acc.id)}>
                      {desktopCopy('重新导入凭据', 'Re-import credential')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void handleRemoveAccount(acc.id)}>
                      <LogOut className="size-3.5" />
                      {desktopCopy('断开', 'Disconnect')}
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                {ownedBots.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 border-t border-line/70 pt-2.5">
                    {ownedBots.map((bot) => (
                      <button
                        key={bot.id}
                        type="button"
                        onClick={() => selectBot(bot.id)}
                        className="rounded-lg border border-line bg-main px-2.5 py-1 text-[12px] text-ink hover:bg-hover"
                      >
                        {bot.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
