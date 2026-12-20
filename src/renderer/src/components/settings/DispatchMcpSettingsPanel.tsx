import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Eye, Power, RefreshCw, RotateCw } from 'lucide-react'
import {
  DISPATCH_DOT_INSTRUCTION,
  type DispatchAgentTarget,
  type DispatchGrokAgentOption,
  type DispatchMcpRequest,
  type DispatchMcpStateView
} from '@shared/dispatchMcp'
import { Button } from '@/components/ui/Button'
import { SwitchPill } from '@/components/ui/Controls'
import { StatusBadge } from '@/components/ui/Status'
import { getBridge } from '@/lib/bridge'
import { desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useT } from '@/lib/i18n'
import { useBotStore } from '@/store/botStore'

type CopyTarget = 'url' | 'token' | 'instruction'

function targetKey(target: DispatchAgentTarget): string {
  return `${target.accountId}:${target.agentId}`
}

export function DispatchMcpSettingsPanel() {
  useDesktopLocale()
  const tr = useT()
  const bots = useBotStore((s) => s.bots)
  const grokBots = useMemo(() => bots.filter((b) => b.platformId === 'grok'), [bots])
  const accounts = useBotStore((s) => s.accounts)
  const [state, setState] = useState<DispatchMcpStateView | null>(null)
  const [catalog, setCatalog] = useState<DispatchGrokAgentOption[]>([])
  const [busy, setBusy] = useState(false)
  const [loadingAgents, setLoadingAgents] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [copied, setCopied] = useState<CopyTarget | null>(null)
  const [error, setError] = useState<string>()
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  // `setAllowlist`, `setConfirmEachTask`, and `stop` return a state view without
  // `token`; keep the current session's revealed/generated token unless a new one
  // is issued or the stored token was cleared.
  const applyState = useCallback((next: DispatchMcpStateView) => {
    setState((prev) => (next.token || !next.config.hasToken || !prev?.token ? next : { ...next, token: prev.token }))
  }, [])

  const loadState = useCallback(async () => {
    const bridge = getBridge()?.dispatchMcp
    if (!bridge) return
    try {
      const next = await bridge.request({ op: 'getState' })
      if (!mounted.current) return
      applyState(next)
      setError(next.runtime.error)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    }
  }, [applyState])

  const refreshAgents = useCallback(async () => {
    const bridge = getBridge()?.dispatchMcp
    if (!bridge) return
    setLoadingAgents(true)
    try {
      const next = await bridge.request({ op: 'listAgents' })
      if (mounted.current && next.agents) setCatalog(next.agents)
    } catch {
      /* cached Grok bots from the workspace store remain selectable */
    } finally {
      if (mounted.current) setLoadingAgents(false)
    }
  }, [])

  useEffect(() => {
    void loadState()
    void refreshAgents()
  }, [loadState, refreshAgents])

  const options = useMemo(() => {
    const byId = new Map<string, DispatchGrokAgentOption>()
    for (const bot of grokBots) {
      const accountId = bot.activeAccountId
      const agentId = bot.selectedAgentId
      if (!accountId || !agentId) continue
      const id = `${accountId}:${agentId}`
      byId.set(id, {
        accountId,
        agentId,
        id,
        name: bot.name || 'Grok Bot',
        description: '',
        accountLabel: accounts[accountId]?.displayName || accounts[accountId]?.handle || accountId
      })
    }
    for (const agent of catalog) byId.set(agent.id, agent)
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [grokBots, accounts, catalog])

  const allowedSet = useMemo(
    () => new Set((state?.config.allowedTargets ?? []).map(targetKey)),
    [state?.config.allowedTargets]
  )

  const runOp = async (request: DispatchMcpRequest) => {
    const bridge = getBridge()?.dispatchMcp
    if (!bridge || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const next = await bridge.request(request)
      if (!mounted.current) return
      applyState(next)
      if (next.runtime.error) setError(next.runtime.error)
      if (next.token) setShowToken(true)
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const toggleAgent = (option: DispatchGrokAgentOption) => {
    const current = state?.config.allowedTargets ?? []
    const key = option.id
    const next = allowedSet.has(key)
      ? current.filter((t) => targetKey(t) !== key)
      : [...current, { accountId: option.accountId, agentId: option.agentId }]
    void runOp({ op: 'setAllowlist', targets: next })
  }

  const copyText = (text: string, kind: CopyTarget) => {
    void navigator.clipboard.writeText(text).then(() => {
      if (!mounted.current) return
      setCopied(kind)
      setTimeout(() => {
        if (mounted.current) setCopied((cur) => (cur === kind ? null : cur))
      }, 1800)
    }).catch((err) => {
      if (mounted.current) setError(err instanceof Error && err.message ? err.message : tr('Clipboard unavailable'))
    })
  }

  const running = Boolean(state?.runtime.running)
  const mcpUrl = state?.runtime.mcpUrl
  const token = state?.token
  const expiryText = state?.runtime.expiresAt
    ? new Date(state.runtime.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : undefined

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-[18px] font-semibold tracking-tight text-ink">
              {tr('Cross-platform dispatch (MCP connector)')}
            </h2>
            <StatusBadge status={running ? 'online' : 'offline'} label={running ? tr('Enabled') : tr('Off')} />
          </div>
          <p className="mt-1 max-w-[620px] text-[13px] text-ink-secondary">
            {tr('Delegate a single task from your ChatGPT / Dot private chat to an authorized Grok Bot agent over a secure MCP connector, and get the result back in Dot.')}
          </p>
        </div>
        {running ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void runOp({ op: 'stop' })}>
            <Power />{tr('Stop connector')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            disabled={busy || allowedSet.size === 0}
            onClick={() => void runOp({ op: 'start' })}
          >
            <Power />{tr('Enable connector')}
          </Button>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-status-error/30 bg-status-error/8 px-3.5 py-2.5 text-[12.5px] text-status-error">
          {desktopNotice(error)}
        </div>
      )}

      {/* Agent allowlist */}
      <section className="rounded-2xl border border-line/70 bg-surface p-5 shadow-soft">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-ink">{tr('Allowed Grok Bot agents')}</h3>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">
              {tr('Only checked agents are visible to Dot. Each delegated task runs in a fresh, isolated conversation with only the task text.')}
            </p>
          </div>
          <Button size="sm" variant="ghost" disabled={loadingAgents} onClick={() => void refreshAgents()}>
            <RefreshCw className={loadingAgents ? 'animate-spin' : undefined} />{tr('Refresh')}
          </Button>
        </div>

        {options.length === 0 ? (
          <p className="mt-4 rounded-xl bg-main px-3.5 py-3 text-[12.5px] text-ink-muted ring-1 ring-line/60">
            {tr('No Grok Bot agents found yet. Connect a Grok Bot account first, then refresh this list.')}
          </p>
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-line/60 rounded-xl bg-main ring-1 ring-line/60">
            {options.map((option) => {
              const checked = allowedSet.has(option.id)
              return (
                <li key={option.id}>
                  <label className="flex cursor-pointer items-start gap-3 px-3.5 py-2.5 hover:bg-hover/50">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleAgent(option)}
                      className="mt-0.5 size-4 shrink-0 accent-accent-600"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-ink">{option.name}</span>
                      <span className="block truncate text-[11.5px] text-ink-muted">
                        {option.accountLabel}
                        {option.description ? ` · ${option.description}` : ''}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        )}

        <div className="mt-4 flex items-center justify-between gap-3 border-t border-line/60 pt-4">
          <div>
            <div className="text-[13px] font-medium text-ink">{tr('Confirm each task on desktop before sending')}</div>
            <div className="mt-0.5 text-[12px] text-ink-secondary">
              {tr('Show an approval prompt in BotArk every time Dot asks to delegate a task.')}
            </div>
          </div>
          <SwitchPill
            checked={Boolean(state?.config.confirmEachTask)}
            disabled={busy}
            aria-label={tr('Confirm each task on desktop before sending')}
            onCheckedChange={(enabled) => void runOp({ op: 'setConfirmEachTask', enabled })}
          />
        </div>
      </section>

      {/* Credentials & connection */}
      <section className="rounded-2xl border border-line/70 bg-surface p-5 shadow-soft">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-ink">{tr('Connector URL & access token')}</h3>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">
              {running
                ? expiryText
                  ? tr('Temporary HTTPS tunnel via cloudflared. Auto-closes around {time} when idle.', { time: expiryText })
                  : tr('Connector is running in persistent mode (no idle auto-shutdown). Only a SHA-256 hash of the token is stored on disk.')
                : tr('Enable the connector to publish a temporary HTTPS MCP endpoint via cloudflared. Only a SHA-256 hash of the token is stored on disk.')}
            </p>
          </div>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void runOp({ op: 'rotateToken' })}>
            <RotateCw />{tr('Regenerate token')}
          </Button>
        </div>

        <div className="mt-4 flex flex-col gap-3">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-ink-secondary">
              {mcpUrl && !mcpUrl.startsWith('https://') ? tr('MCP URL') : tr('HTTPS MCP URL')}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={mcpUrl ?? ''}
                placeholder={tr('Enable the connector to generate a URL')}
                className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-main px-3 font-mono text-[12px] text-ink"
              />
              <Button size="sm" variant="secondary" disabled={!mcpUrl} onClick={() => mcpUrl && copyText(mcpUrl, 'url')}>
                {copied === 'url' ? <Check /> : <Copy />}{copied === 'url' ? tr('Copied') : tr('Copy')}
              </Button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-ink-secondary">{tr('Bearer token')}</label>
            <div className="flex items-center gap-2">
              <input
                type={showToken && token ? 'text' : 'password'}
                readOnly
                value={token ?? (state?.config.hasToken ? '••••••••••••••••••••••••' : '')}
                placeholder={tr('Regenerate or enable to create a token')}
                className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-main px-3 font-mono text-[12px] text-ink"
              />
              {token ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setShowToken((v) => !v)} aria-label={tr('Toggle token visibility')}>
                    <Eye />
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => copyText(token, 'token')}>
                    {copied === 'token' ? <Check /> : <Copy />}{copied === 'token' ? tr('Copied') : tr('Copy')}
                  </Button>
                </>
              ) : state?.config.hasToken ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void runOp({ op: 'revealToken' })}>
                  {tr('Show')}
                </Button>
              ) : null}
            </div>
            {state?.config.hasToken && !token && (
              <p className="mt-1 text-[11.5px] text-ink-muted">
                {tr('This token was created in a previous session and cannot be displayed again. Click Regenerate token to issue a new one.')}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Dot setup steps */}
      <section className="rounded-2xl border border-line/70 bg-surface p-5 shadow-soft">
        <h3 className="text-[14px] font-semibold text-ink">{tr('Connect from ChatGPT / Dot')}</h3>
        <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-ink-secondary">
          <li>{tr('Check the Grok Bot agents above and click Enable connector (requires cloudflared, e.g. `brew install cloudflared` on macOS, `winget install --id Cloudflare.cloudflared` on Windows, or official apt/.deb/.rpm packages or binary on Linux).')}</li>
          <li>{tr('In ChatGPT / Dot, open Settings → Connectors → Advanced / Developer mode, choose Add MCP server (custom connector), and paste the HTTPS MCP URL above.')}</li>
          <li>{tr('Set authentication to Bearer token (Authorization header) and paste the access token above.')}</li>
          <li>{tr('Start a private Dot chat and ask naturally, for example: "Use my BotArk research agent to summarize today’s AI news." Dot will call list_agents, delegate_task, and get_task_result for you.')}</li>
        </ol>

        <div className="mt-4 rounded-xl bg-main p-3.5 ring-1 ring-line/60">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-ink">{tr('Suggested Dot instruction')}</span>
            <Button size="sm" variant="ghost" onClick={() => copyText(DISPATCH_DOT_INSTRUCTION, 'instruction')}>
              {copied === 'instruction' ? <Check /> : <Copy />}
              {copied === 'instruction' ? tr('Copied') : tr('Copy')}
            </Button>
          </div>
          <p className="mt-1.5 font-mono text-[12px] leading-relaxed text-ink-secondary">{DISPATCH_DOT_INSTRUCTION}</p>
        </div>
      </section>
    </div>
  )
}
