import { desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { asObj, str } from '@shared/parse'
import { EmptyLine, Section } from '@/components/info/Section'
import { RefreshButton } from '@/components/muse/RefreshButton'
import { getBridge } from '@/lib/bridge'
import { cleanSidebarError, isIncompatibleApiError, isOnlineAccountStatus } from '@/lib/sidebarCompat'
import { useBotStore } from '@/store/botStore'
import { t } from '@/lib/i18n'

type Caps = {
  supported: boolean
  remoteGrant: boolean
  retiredHint: boolean
  flags: string[]
  raw: Record<string, unknown>
}

type SharedAgentRow = {
  id: string
  name: string
  state?: string
}

function parseCaps(raw: unknown): Caps {
  const root = asObj(raw) || {}
  const nested = asObj(root['capabilities']) || asObj(root['result']) || root
  const flags: string[] = []
  const pushFlag = (k: string, v: unknown) => {
    if (v === true || v === 'true' || v === 1) flags.push(k)
  }
  for (const [k, v] of Object.entries(nested)) {
    if (typeof v === 'boolean' || v === 0 || v === 1 || v === 'true' || v === 'false') pushFlag(k, v)
  }
  const retiredHint =
    nested['retired'] === true ||
    nested['unsupported'] === true ||
    nested['disabled'] === true ||
    (typeof nested['status'] === 'string' && /retired|unsupported|disabled/i.test(nested['status']))
  const supported =
    nested['shared_agents'] === true ||
    nested['supported'] === true ||
    flags.includes('shared_agents') ||
    Object.keys(nested).length > 0
  const remoteGrant = nested['remote_grant_v1'] === true || flags.includes('remote_grant_v1')
  return { supported, remoteGrant, retiredHint, flags, raw: nested }
}

function parseList(raw: unknown): SharedAgentRow[] {
  const root = asObj(raw) || {}
  const list =
    (Array.isArray(root['shared_agents']) && root['shared_agents']) ||
    (Array.isArray(root['agents']) && root['agents']) ||
    (Array.isArray(root['items']) && root['items']) ||
    (Array.isArray(raw) ? raw : [])
  const out: SharedAgentRow[] = []
  for (const row of list.slice(0, 25)) {
    const o = asObj(row)
    if (!o) continue
    const rawId = o['shared_agent_id'] || o['sharedAgentId'] || o['id']
    if (typeof rawId !== 'string' && typeof rawId !== 'number') continue
    const id = str(rawId)
    if (!id) continue
    const rawName = o['display_name'] || o['displayName'] || o['name'] || id
    const rawState = o['state'] || o['status']
    const state = typeof rawState === 'string' || typeof rawState === 'number' ? str(rawState) : undefined
    out.push({
      id,
      name: typeof rawName === 'string' || typeof rawName === 'number' ? str(rawName) : '',
      state: state || undefined
    })
  }
  return out
}

/**
 * Shared Agents (shared_agents.*) — Members tab.
 * List/capabilities ride the personal hatch_vm Noise session.
 * remote.open/send need connectionClass=shared_agent + Msg3 ticket — ticket
 * bootstrap not captured; UI stays honest and never fakes a remote connect.
 */
export function SharedAgentsSection({ accountId }: { accountId: string }) {
  return <AccountSharedAgentsSection key={accountId} accountId={accountId} />
}

function AccountSharedAgentsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const connected = useBotStore((s) => isOnlineAccountStatus(s.accounts[accountId]?.status))
  const [loading, setLoading] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState<string>()
  const [agents, setAgents] = useState<SharedAgentRow[]>([])
  const request = useRef(0)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted.current) return
    const muse = getBridge()?.muse
    if (!muse?.rpc) {
      setUnavailable(true)
      return
    }
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setLoading(true)
    setError(undefined)
    try {
      let capsRaw: unknown
      try {
        capsRaw = await muse.rpc({ accountId, method: 'shared_agents.capabilities', params: {} })
      } catch (err) {
        if (isIncompatibleApiError(err)) {
          if (current()) {
            setUnavailable(true)
            setAgents([])
          }
          return
        }
        throw err
      }
      if (!current()) return
      const c = parseCaps(capsRaw)
      if (!c.supported || c.retiredHint) {
        setUnavailable(true)
        setAgents([])
        return
      }
      setUnavailable(false)
      try {
        const listRaw = await muse.rpc({ accountId, method: 'shared_agents.list', params: {} })
        if (current()) setAgents(parseList(listRaw))
      } catch {
        if (current()) setAgents([])
      }
    } catch (err) {
      if (!current()) return
      setError(cleanSidebarError(err))
      setUnavailable(true)
    } finally {
      if (current()) setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    if (connected) void refresh()
    else setLoading(false)
    return () => { request.current++ }
  }, [refresh, connected])

  return (
    <Section
      title={t('Shared Agents')}
      count={agents.length || undefined}
      action={<RefreshButton onClick={() => void refresh()} loading={loading} />}
    >
      {error ? <p className="mb-1 text-[12px] text-status-error-ink">{desktopNotice(error)}</p> : null}
      {unavailable || agents.length === 0 ? (
        <EmptyLine>{unavailable ? t('Shared Agents unavailable') : t('No shared agent definitions')}</EmptyLine>
      ) : (
        <ul className="divide-y divide-line">
          {agents.map((a) => (
            <li key={a.id} className="py-1.5 text-[12px] text-ink">
              <span className="font-medium">{a.name}</span>
              {a.state ? <span className="text-ink-muted"> · {a.state}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
