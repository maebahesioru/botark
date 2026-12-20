import { useCallback, useEffect, useState } from 'react'
import { RefreshButton } from '@/components/muse/RefreshButton'
import { EmptyLine, Section } from '@/components/info/Section'
import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { getBridge } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'

type RpcData = { ok: true; data: unknown } | { ok: false; status: number; message: string }

type TodayOp = 'status' | 'agent' | 'connectors' | 'tasks' | 'recommendations' | 'memories' | 'automations' | 'skills' | 'plans' | 'billing'

async function todayCall(accountId: string, op: TodayOp): Promise<unknown> {
  const today = getBridge()?.today
  if (!today?.rpc) throw new Error('Today IPC unavailable')
  const res = (await today.rpc({ accountId, op })) as RpcData
  if (!res.ok) throw new Error(res.message || `HTTP ${res.status}`)
  return res.data
}

function useTodayRpc<T>(accountId: string, op: TodayOp): {
  data: T | undefined
  error: string | undefined
  loading: boolean
  refresh: () => void
  nonce: number
} {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean; nonce: number }>({
    loading: true,
    nonce: 0
  })
  const refresh = useCallback(() => setState((s) => ({ ...s, loading: true, nonce: s.nonce + 1 })), [])
  useEffect(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true }))
    todayCall(accountId, op)
      .then((data) => {
        if (!cancelled) setState((s) => ({ ...s, data: data as T, error: undefined, loading: false }))
      })
      .catch((err: unknown) => {
        if (!cancelled) setState((s) => ({ ...s, error: err instanceof Error ? err.message : String(err), loading: false }))
      })
    return () => {
      cancelled = true
    }
  }, [accountId, op, state.nonce])
  return { data: state.data, error: state.error, loading: state.loading, refresh, nonce: state.nonce }
}

/* ------------------------------- Quota -------------------------------- */

export function TodayQuotaSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<{
    data?: {
      status?: {
        plan?: string
        display?: { title?: string; subtitle?: string }
        usage?: { title?: string; progressText?: string; remainingPercent?: number; resetAt?: string; state?: string }
      }
    }
  }>(accountId, 'status')
  const status = data?.data?.status
  const usage = status?.usage
  return (
    <Section
      title={desktopCopy('剩余额度', 'Remaining usage')}
      action={<RefreshButton onClick={refresh} loading={loading} />}
    >
      {error ? (
        <EmptyLine>{t(error)}</EmptyLine>
      ) : !status ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无数据', 'No data')}</EmptyLine>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-ink">{status.display?.title ?? status.plan ?? 'Free'}</span>
            <span className="font-mono text-ink-secondary">
              {usage?.progressText ?? (typeof usage?.remainingPercent === 'number' ? `${usage.remainingPercent}%` : '')}
            </span>
          </div>
          {typeof usage?.remainingPercent === 'number' && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-hover">
              <div
                className="h-full rounded-full bg-accent-600 transition-[width]"
                style={{ width: `${Math.max(0, Math.min(100, usage.remainingPercent))}%` }}
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
            <span>{usage?.title ?? ''}</span>
            {usage?.resetAt && <span>{desktopCopy('重置', 'Resets')}: {new Date(usage.resetAt).toLocaleString()}</span>}
          </div>
        </div>
      )}
    </Section>
  )
}

/* ------------------------------- Ideas -------------------------------- */

interface IdeaItem {
  id?: string
  recommendationId?: string
  title?: string
  text?: string
  prompt?: string
  instruction?: string
  description?: string
}

export function TodayIdeasSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<{
    data?: IdeaItem[]
    total?: number
    generatedAt?: string
  }>(accountId, 'recommendations')
  const raw = data as unknown as {
    recommendations?: { data?: IdeaItem[]; items?: IdeaItem[] }
    data?: { recommendations?: IdeaItem[]; items?: IdeaItem[] }
    items?: IdeaItem[]
  } | undefined
  const direct = (data as { data?: IdeaItem[] } | undefined)?.data
  const items: IdeaItem[] = Array.isArray(direct)
    ? direct
    : raw?.recommendations?.data ?? raw?.recommendations?.items ?? raw?.data?.recommendations ?? raw?.data?.items ?? raw?.items ?? []
  return (
    <Section
      title={desktopCopy('灵感', 'Ideas')}
      action={<RefreshButton onClick={refresh} loading={loading} />}
    >
      {error ? (
        <EmptyLine>{t(error)}</EmptyLine>
      ) : items.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无新灵感', 'No new ideas yet')}</EmptyLine>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {items.slice(0, 6).map((item, index) => (
            <li key={item.id ?? item.recommendationId ?? index} className="rounded-lg border border-line bg-main px-2.5 py-2 text-[12.5px] text-ink">
              {item.title ?? item.text ?? item.prompt ?? item.instruction ?? item.description ?? JSON.stringify(item).slice(0, 120)}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/* ------------------------------ Connectors ----------------------------- */

interface ConnectorItem {
  id?: string
  name?: string
  description?: string
  connected?: boolean
  connectable?: boolean
  authMethod?: string
  connectionState?: string
  status?: string
  icon?: string
}

export function TodayConnectorsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<{ data?: ConnectorItem[] }>(accountId, 'connectors')
  const list = Array.isArray(data?.data) ? data!.data! : []
  const connected = list.filter((c) => c.connected === true).length
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [vault, setVault] = useState<{ id: string; title?: string; description?: string; fields?: Array<{ key: string; label?: string; type?: string; placeholder?: string; description?: string }>; submitLabel?: string } | null>(null)
  const [vaultValues, setVaultValues] = useState<Record<string, string>>({})
  const [vaultBusy, setVaultBusy] = useState(false)
  const [vaultError, setVaultError] = useState<string | null>(null)
  const openVault = async (c: ConnectorItem) => {
    if (!c.id) return
    setConnectingId(c.id)
    setVaultError(null)
    try {
      const res = (await getBridge()?.today?.rpc({ accountId, op: 'connectors' })) as RpcData
      void res
      const r = (await (getBridge() as unknown as { today: { rpc: (x: unknown) => Promise<RpcData> } })?.today?.rpc({
        accountId,
        op: 'call',
        method: 'GET',
        path: `/v1/connectors/${encodeURIComponent(c.id)}/credential-form`
      }))
      if (!r?.ok) { setVaultError(r && 'message' in r ? String(r.message) : 'credential-form failed'); return }
      const d = (r.data as { data?: { form?: { title?: string; description?: string; fields?: Array<{ key: string; label?: string; type?: string; placeholder?: string; description?: string }>; actions?: { submitLabel?: string } } } })?.data?.form
      if (!d) { setVaultError('No form returned'); return }
      setVault({ id: c.id, title: d.title, description: d.description, fields: d.fields ?? [], submitLabel: d.actions?.submitLabel })
      setVaultValues({})
    } finally {
      setConnectingId(null)
    }
  }
  const submitVault = async () => {
    if (!vault) return
    setVaultBusy(true)
    setVaultError(null)
    try {
      const r = (await (getBridge() as unknown as { today: { rpc: (x: unknown) => Promise<RpcData> } })?.today?.rpc({
        accountId,
        op: 'call',
        method: 'PUT',
        path: `/v1/connectors/${encodeURIComponent(vault.id)}/credentials`,
        body: { fields: vaultValues }
      }))
      if (r?.ok) { setVault(null); refresh() } else setVaultError(r && 'message' in r ? String(r.message) : 'failed')
    } finally {
      setVaultBusy(false)
    }
  }
  const connect = async (c: ConnectorItem) => {
    if (!c.id) return
    setConnectingId(c.id)
    try {
      if (c.authMethod === 'native_oauth' || c.authMethod === 'oauth') {
        const res = (await (getBridge()?.today?.rpc({
          accountId,
          op: 'call',
          method: 'POST',
          path: `/v1/connectors/${encodeURIComponent(c.id)}/oauth/start`
        }) as Promise<RpcData>)) as { ok: boolean; data?: { authorizationUrl?: string } }
        if (res.ok && res.data?.authorizationUrl) {
          window.open(res.data.authorizationUrl, '_blank', 'noopener,noreferrer')
          setTimeout(() => refresh(), 5000)
        }
      } else {
        await openVault(c)
      }
    } finally {
      setConnectingId(null)
    }
  }
  return (
    <Section
      title={desktopCopy('连接器（{0}/{1} 已连接）', 'Connectors ({0}/{1} connected)', [connected, list.length])}
      action={<RefreshButton onClick={refresh} loading={loading} />}
    >
      {error ? (
        <EmptyLine>{t(error)}</EmptyLine>
      ) : vault ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-main p-2.5 text-[12px]">
          <div className="font-semibold text-ink">{vault.title ?? vault.id}</div>
          {vault.description && <div className="whitespace-pre-wrap text-[11px] text-ink-muted">{vault.description.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')}</div>}
          {vault.fields?.map((f) => (
            <label key={f.key} className="flex flex-col gap-1">
              <span className="text-[11px] text-ink-secondary">{f.label ?? f.key}</span>
              <input
                type={f.type === 'secret' ? 'password' : 'text'}
                autoComplete="off"
                placeholder={f.placeholder}
                value={vaultValues[f.key] ?? ''}
                onChange={(e) => setVaultValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className="rounded-md border border-line bg-surface px-2 py-1 text-[12px] text-ink"
              />
              {f.description && <span className="text-[10.5px] text-ink-muted">{f.description}</span>}
            </label>
          ))}
          {vaultError && <div className="text-[11px] text-red-500">{vaultError}</div>}
          <div className="flex gap-2">
            <button type="button" disabled={vaultBusy} onClick={() => void submitVault()} className="rounded-md bg-accent-600 px-2 py-1 text-[11.5px] text-white disabled:opacity-50">
              {vault.submitLabel ?? desktopCopy('连接', 'Connect')}
            </button>
            <button type="button" onClick={() => setVault(null)} className="rounded-md border border-line px-2 py-1 text-[11.5px] text-ink-secondary">
              {desktopCopy('取消', 'Cancel')}
            </button>
          </div>
        </div>
      ) : list.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无连接器', 'No connectors')}</EmptyLine>
      ) : (
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {list.map((c, index) => (
            <li
              key={c.id ?? index}
              className="flex items-center gap-2 rounded-lg px-1 py-1 text-[12.5px]"
            >
              <span
                aria-hidden
                className={cn('size-1.5 shrink-0 rounded-full', c.connected ? 'bg-status-online' : 'bg-ink-muted/50')}
              />
              <span className="min-w-0 flex-1 truncate text-ink">{c.name ?? c.id}</span>
              {c.connected ? (
                <span className="shrink-0 text-[10.5px] text-status-online-ink">
                  {desktopCopy('已连接', 'Connected')}
                </span>
              ) : c.connectable ? (
                <button
                  type="button"
                  disabled={connectingId === c.id}
                  onClick={() => void connect(c)}
                  className="shrink-0 rounded-md border border-line px-1.5 py-0.5 text-[10.5px] text-ink-secondary hover:bg-hover disabled:opacity-50"
                >
                  {desktopCopy('连接', 'Connect')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/* --------------------------- Tasks / Automations / Memories --------------------------- */

function asList(data: unknown): Array<Record<string, unknown>> {
  const root = data as Record<string, unknown> | undefined
  const d = (root?.data ?? root) as unknown
  if (Array.isArray(d)) return d as Array<Record<string, unknown>>
  const o = d as Record<string, unknown> | undefined
  for (const key of ['items', 'tasks', 'automations', 'results', 'list', 'cards']) {
    if (Array.isArray(o?.[key])) return o![key] as Array<Record<string, unknown>>
  }
  return []
}

export function TodayTasksSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<unknown>(accountId, 'tasks')
  const list = asList(data)
  return (
    <Section title={desktopCopy('任务', 'Tasks', undefined)} action={<RefreshButton onClick={refresh} loading={loading} />}>
      {error ? <EmptyLine>{t(error)}</EmptyLine> : list.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无任务', 'No tasks')}</EmptyLine>
      ) : (
        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {list.slice(0, 20).map((it, i) => (
            <li key={String(it.id ?? i)} className="flex items-center gap-2 rounded-lg px-1 py-1 text-[12px]">
              <span className="min-w-0 flex-1 truncate text-ink">{String(it.title ?? it.name ?? it.label ?? it.summary ?? 'Task')}</span>
              {it.status != null && <span className="shrink-0 text-[10px] text-ink-muted">{String(it.status)}</span>}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

export function TodayAutomationsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<unknown>(accountId, 'automations')
  const list = asList(data)
  const [busyId, setBusyId] = useState<string | null>(null)
  const trigger = async (id: string) => {
    setBusyId(id)
    try {
      await (getBridge() as unknown as { today: { rpc: (x: unknown) => Promise<RpcData> } })?.today?.rpc({
        accountId,
        op: 'call',
        method: 'POST',
        path: `/v1/automations/${encodeURIComponent(id)}/trigger`,
        body: {}
      })
      refresh()
    } finally {
      setBusyId(null)
    }
  }
  return (
    <Section title={desktopCopy('自动化', 'Automations', undefined)} action={<RefreshButton onClick={refresh} loading={loading} />}>
      {error ? <EmptyLine>{t(error)}</EmptyLine> : list.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无自动化', 'No automations')}</EmptyLine>
      ) : (
        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {list.slice(0, 20).map((it, i) => {
            const id = String(it.id ?? '')
            const enabled = it.enabled === true || it.status === 'active' || it.status === 'enabled'
            return (
              <li key={id || i} className="flex items-center gap-2 rounded-lg px-1 py-1 text-[12px]">
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', enabled ? 'bg-status-online' : 'bg-ink-muted/50')} />
                <span className="min-w-0 flex-1 truncate text-ink">{String(it.title ?? it.name ?? it.label ?? it.prompt ?? 'Automation')}</span>
                {id && (
                  <button type="button" disabled={busyId === id} onClick={() => void trigger(id)} className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-secondary hover:bg-hover disabled:opacity-50">
                    {desktopCopy('立即运行', 'Run')}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

export function TodayMemoriesSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const { data, error, loading, refresh } = useTodayRpc<unknown>(accountId, 'memories')
  const list = asList(data)
  return (
    <Section title={desktopCopy('记忆', 'Memories', undefined)} action={<RefreshButton onClick={refresh} loading={loading} />}>
      {error ? <EmptyLine>{t(error)}</EmptyLine> : list.length === 0 ? (
        <EmptyLine>{loading ? desktopCopy('加载中…', 'Loading…') : desktopCopy('暂无记忆', 'No memories')}</EmptyLine>
      ) : (
        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {list.slice(0, 12).map((it, i) => (
            <li key={String(it.id ?? i)} className="rounded-lg border border-line bg-main px-2 py-1.5 text-[12px]">
              <div className="font-medium text-ink">{String(it.title ?? it.label ?? it.name ?? it.type ?? 'Memory')}</div>
              {(it.summary || it.description || it.text) != null && (
                <div className="line-clamp-2 text-[11px] text-ink-muted">{String(it.summary ?? it.description ?? it.text)}</div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
