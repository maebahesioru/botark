import { desktopCopy, desktopNotice, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { asObj, str } from '@shared/parse'
import { EmptyLine, Section } from '@/components/info/Section'
import { Button } from '@/components/ui/Button'
import { RefreshButton } from '@/components/muse/RefreshButton'
import { getBridge } from '@/lib/bridge'
import { cleanSidebarError, isIncompatibleApiError, isOnlineAccountStatus } from '@/lib/sidebarCompat'
import { useBotStore } from '@/store/botStore'

export type MuseIdeaCard = {
  id: string
  title: string
  subtitle?: string
}

function firstArray(root: Record<string, unknown>): unknown[] {
  for (const key of ['cards', 'idea_cards', 'ideaCards', 'ideas', 'items', 'results']) {
    const value = root[key]
    if (Array.isArray(value)) return value
  }
  return []
}

/** Extract idea cards from `api.idea-cards.list` (tolerant of list/object shapes). */
export function parseIdeaCards(raw: unknown): MuseIdeaCard[] {
  const root = asObj(raw) ?? {}
  const list = Array.isArray(raw) ? raw : firstArray(root)
  const out: MuseIdeaCard[] = []
  for (const row of list.slice(0, 12)) {
    const o = asObj(row)
    if (!o) continue
    const id = str(o['id'] ?? o['ideaCardId'] ?? o['idea_card_id'] ?? o['uuid'])
    const title = str(o['title'] ?? o['name'] ?? o['headline'] ?? o['summary'])
    if (!id || !title) continue
    const subtitle = str(o['subtitle'] ?? o['description'] ?? o['body'] ?? o['preview'])
    out.push({
      id,
      title: title.slice(0, 160),
      ...(subtitle ? { subtitle: subtitle.slice(0, 200) } : {})
    })
  }
  if (out.length === 0 && titleFromRoot(root)) out.push(titleFromRoot(root)!)
  return out
}

function titleFromRoot(root: Record<string, unknown>): MuseIdeaCard | undefined {
  const id = str(root['id'] ?? root['ideaCardId'] ?? root['idea_card_id'])
  const title = str(root['title'] ?? root['name'])
  if (!id || !title) return undefined
  return { id, title: title.slice(0, 160) }
}

function errorText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  const obj = asObj(value)
  if (!obj) return undefined
  const nested = obj['message'] ?? obj['error'] ?? obj['detail'] ?? obj['reason']
  const text = typeof nested === 'string' ? nested.trim() : ''
  if (text) return text
  try {
    return JSON.stringify(obj).slice(0, 200)
  } catch {
    return undefined
  }
}

/**
 * Muse action endpoints can return HTTP 200 with `{ success: false, error }`
 * (or an `ok: false` / nested result envelope). Returns the failure message,
 * `''` for a failure without details, or `undefined` when the action succeeded.
 */
export function ideaCardExecuteFailure(raw: unknown): string | undefined {
  const seen = new Set<Record<string, unknown>>()
  const inspect = (value: unknown): string | undefined => {
    const root = asObj(value)
    if (!root || seen.has(root)) return undefined
    seen.add(root)
    if (root['ok'] === false || root['success'] === false || Boolean(root['error'])) {
      const detail = errorText(root['error'])
      if (detail !== undefined) return detail
      const fallback = str(root['message'] ?? root['detail'] ?? root['reason']).trim()
      return fallback || ''
    }
    if ('result' in root) return inspect(root['result'])
    return undefined
  }
  return inspect(raw)
}

type IdeaCardsLoad = { cards: MuseIdeaCard[]; unavailable: boolean }

const IDEA_CARDS_CACHE_TTL_MS = 5 * 60_000
const ideaCardsCache = new Map<string, { value: IdeaCardsLoad; at: number }>()
const ideaCardsRequests = new Map<string, Promise<IdeaCardsLoad>>()

/** Drop cached idea-card lists (mainly for account-switching tests). */
export function clearIdeaCardsCache(): void {
  ideaCardsCache.clear()
  ideaCardsRequests.clear()
}

function cachedIdeaCards(accountId: string): IdeaCardsLoad | undefined {
  const entry = ideaCardsCache.get(accountId)
  if (!entry) return undefined
  if (Date.now() - entry.at >= IDEA_CARDS_CACHE_TTL_MS) {
    ideaCardsCache.delete(accountId)
    return undefined
  }
  return entry.value
}

async function fetchIdeaCards(accountId: string): Promise<IdeaCardsLoad> {
  const muse = getBridge()?.muse
  if (!muse?.rpc) return { cards: [], unavailable: true }
  try {
    const raw = await muse.rpc({ accountId, method: 'api.idea-cards.list', params: {} })
    return { cards: parseIdeaCards(raw), unavailable: false }
  } catch (err) {
    if (isIncompatibleApiError(err)) return { cards: [], unavailable: true }
    throw err
  }
}

function loadIdeaCards(accountId: string, fresh: boolean): Promise<IdeaCardsLoad> {
  if (!fresh) {
    const cached = cachedIdeaCards(accountId)
    if (cached) return Promise.resolve(cached)
    const pending = ideaCardsRequests.get(accountId)
    if (pending) return pending
  }
  const request = fetchIdeaCards(accountId)
    .then((value) => {
      if (ideaCardsRequests.get(accountId) === request) {
        ideaCardsCache.set(accountId, { value, at: Date.now() })
      }
      return value
    })
    .finally(() => {
      if (ideaCardsRequests.get(accountId) === request) ideaCardsRequests.delete(accountId)
    })
  ideaCardsRequests.set(accountId, request)
  return request
}

export function IdeaCardsSection({ accountId }: { accountId: string }) {
  return <AccountIdeaCardsSection key={accountId} accountId={accountId} />
}

function AccountIdeaCardsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const connected = useBotStore((s) => isOnlineAccountStatus(s.accounts[accountId]?.status))
  const [cards, setCards] = useState<MuseIdeaCard[]>(() => cachedIdeaCards(accountId)?.cards ?? [])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [error, setError] = useState<string>()
  const [feedback, setFeedback] = useState<string>()
  const [unavailable, setUnavailable] = useState(() => cachedIdeaCards(accountId)?.unavailable ?? false)
  const request = useRef(0)
  const mounted = useRef(false)
  const busyRef = useRef(false)
  const seenConnected = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const refresh = useCallback(async (fresh = false) => {
    const muse = getBridge()?.muse
    if (!muse?.rpc) {
      setLoading(false)
      setUnavailable(true)
      setCards([])
      return
    }
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setLoading(true)
    setError(undefined)
    try {
      const result = await loadIdeaCards(accountId, fresh)
      if (!current()) return
      setCards(result.cards)
      setUnavailable(result.unavailable)
    } catch (err) {
      if (!current()) return
      if (isIncompatibleApiError(err)) {
        setUnavailable(true)
        setError(undefined)
      } else {
        setUnavailable(false)
        setError(cleanSidebarError(err) ?? desktopCopy('无法加载建议', 'Couldn’t load advice.'))
      }
      setCards([])
    } finally {
      if (current()) setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    if (!connected) {
      setLoading(false)
      return () => { request.current++ }
    }
    const reconnect = seenConnected.current
    seenConnected.current = true
    if (!reconnect && cachedIdeaCards(accountId)) return () => { request.current++ }
    void refresh(reconnect)
    return () => { request.current++ }
  }, [accountId, connected, refresh])

  const runCard = async (card: MuseIdeaCard) => {
    if (busyRef.current || busyId) return
    const muse = getBridge()?.muse
    if (!muse?.rpc) {
      setUnavailable(true)
      return
    }
    busyRef.current = true
    setBusyId(card.id)
    setError(undefined)
    setFeedback(undefined)
    try {
      const raw = await muse.rpc({
        accountId,
        method: 'api.idea-cards.execute',
        params: { ideaCardId: card.id }
      })
      if (!mounted.current) return
      const failure = ideaCardExecuteFailure(raw)
      if (failure !== undefined) {
        setError(failure || desktopCopy('Muse 拒绝了这条建议', 'Muse rejected this suggestion.'))
        return
      }
      setError(undefined)
      setFeedback(desktopCopy('已开始执行建议', 'Suggestion started'))
      await refresh(true)
    } catch (err) {
      if (!mounted.current) return
      setError(cleanSidebarError(err) ?? desktopCopy('无法执行这条建议', 'Couldn’t run this suggestion.'))
    } finally {
      busyRef.current = false
      if (mounted.current) setBusyId(undefined)
    }
  }

  return (
    <Section
      title={desktopCopy('智能建议', 'Smart advice')}
      count={cards.length || undefined}
      action={<RefreshButton loading={loading} disabled={Boolean(busyId)} onClick={() => void refresh(true)} />}
    >
      <div className="flex flex-col gap-1.5 text-[12px]">
        {cards.map((card) => {
          const running = busyId === card.id
          return (
            <div key={card.id} className="rounded-lg border border-line bg-surface p-2.5">
              <p className="font-medium text-ink">{card.title}</p>
              {card.subtitle && <p className="mt-0.5 text-[11px] text-ink-secondary">{card.subtitle}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" variant="primary" disabled={Boolean(busyId)} onClick={() => void runCard(card)}>
                  {running ? desktopCopy('执行中…', 'Running…') : desktopCopy('执行', 'Run')}
                </Button>
              </div>
            </div>
          )
        })}
        {error && <p role="alert" className="text-[12px] text-status-error">{desktopNotice(error)}</p>}
        {feedback && <p role="status" className="text-[12px] text-status-online-ink">{desktopNotice(feedback)}</p>}
        {!error && !cards.length && (
          loading ? (
            <EmptyLine>{desktopCopy('正在加载建议…', 'Loading advice…')}</EmptyLine>
          ) : unavailable ? (
            <EmptyLine>{desktopCopy('建议功能暂不可用', 'Advice isn’t available here.')}</EmptyLine>
          ) : (
            <EmptyLine>{desktopCopy('暂无建议', 'No advice yet')}</EmptyLine>
          )
        )}
      </div>
    </Section>
  )
}
