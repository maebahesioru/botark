import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { useCallback, useEffect, useState } from 'react'
import { asObj, str } from '@shared/parse'
import { Section } from '@/components/info/Section'
import { Button } from '@/components/ui/Button'
import { RefreshButton } from '@/components/muse/RefreshButton'
import { getBridge } from '@/lib/bridge'
import { cleanSidebarError, isIncompatibleApiError } from '@/lib/sidebarCompat'
import { useBotStore } from '@/store/botStore'

export type MuseIdeaCard = {
  id: string
  title: string
  subtitle?: string
  prompt?: string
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
    const prompt = str(o['prompt'] ?? o['taskPrompt'] ?? o['task_prompt'] ?? o['instruction'])
    out.push({
      id,
      title: title.slice(0, 160),
      ...(subtitle ? { subtitle: subtitle.slice(0, 200) } : {}),
      ...(prompt ? { prompt: prompt.slice(0, 400) } : {})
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

export function IdeaCardsSection({ accountId }: { accountId: string }) {
  useDesktopLocale()
  const status = useBotStore((s) => s.accounts[accountId]?.status)
  const [cards, setCards] = useState<MuseIdeaCard[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [error, setError] = useState<string>()
  const [unavailable, setUnavailable] = useState(false)

  const refresh = useCallback(async () => {
    const muse = getBridge()?.muse
    if (!muse?.rpc) {
      setUnavailable(true)
      return
    }
    setLoading(true)
    setError(undefined)
    try {
      const raw = await muse.rpc({ accountId, method: 'api.idea-cards.list', params: {} })
      setUnavailable(false)
      setCards(parseIdeaCards(raw))
    } catch (err) {
      if (isIncompatibleApiError(err)) setUnavailable(true)
      else setError(cleanSidebarError(err))
      setCards([])
    } finally {
      setLoading(false)
    }
  }, [accountId])

  useEffect(() => {
    if (status === 'online' || status === 'busy' || status === 'attention') void refresh()
  }, [refresh, status])

  const runCard = async (card: MuseIdeaCard) => {
    const muse = getBridge()?.muse
    if (!muse?.rpc) return
    setBusyId(card.id)
    setError(undefined)
    try {
      await muse.rpc({ accountId, method: 'api.idea-cards.execute', params: { ideaCardId: card.id } })
      await refresh()
    } catch (err) {
      setError(cleanSidebarError(err))
    } finally {
      setBusyId(undefined)
    }
  }

  if (unavailable || (cards.length === 0 && !loading && !error)) return null

  return (
    <Section
      title={desktopCopy('智能建议', 'Smart advice')}
      count={cards.length || undefined}
      action={<RefreshButton loading={loading} onClick={() => void refresh()} />}
    >
      <div className="flex flex-col gap-1.5 text-[12px]">
        {cards.map((card) => (
          <div key={card.id} className="rounded-lg border border-line bg-surface p-2.5">
            <p className="font-medium text-ink">{card.title}</p>
            {card.subtitle && <p className="mt-0.5 text-[11px] text-ink-secondary">{card.subtitle}</p>}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <Button size="sm" variant="primary" disabled={busyId === card.id} onClick={() => void runCard(card)}>
                {desktopCopy('执行', 'Run')}
              </Button>
            </div>
          </div>
        ))}
        {!cards.length && !loading && (
          <p className="text-[12px] text-ink-muted">{desktopCopy('暂无建议', 'No advice yet')}</p>
        )}
        {error && <p role="alert" className="text-[12px] text-status-error">{error}</p>}
      </div>
    </Section>
  )
}
