import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { IconButton } from '@/components/ui/IconButton'
import { useBotStore } from '@/store/botStore'
import { t } from '@/lib/i18n'

/** Show localized built-in section names without changing stored values. */
function sectionDisplayName(name: string): string {
  if (name === 'Workspace') return t('Workspace')
  if (name === 'New section') return t('New section')
  if (name.startsWith('New section ')) return t('New section') + name.slice('New section'.length)
  return name
}

interface ConfigureSectionsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Local-only section editor (Grok "Configure sections" chrome).
 * Renames / deletes workspace groups; does not call any host sidebar APIs.
 */
export function ConfigureSectionsDialog({ open, onOpenChange }: ConfigureSectionsDialogProps) {
  const groups = useBotStore((s) => s.groups)
  const bots = useBotStore((s) => s.bots)
  const renameGroup = useBotStore((s) => s.renameGroup)
  const removeGroup = useBotStore((s) => s.removeGroup)
  const addGroup = useBotStore((s) => s.addGroup)
  const [drafts, setDrafts] = useState<Record<string, string>>({})

  useEffect(() => {
    if (!open) return
    const nextDrafts: Record<string, string> = {}
    for (const g of useBotStore.getState().groups) nextDrafts[g.id] = sectionDisplayName(g.name)
    setDrafts(nextDrafts)
  }, [open])

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('Configure sections')}
      description={t('Organize bots into sidebar sections. Local to this workspace.')}
      showDescription
      className="max-w-[380px]"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              const id = addGroup()
              setDrafts((d) => ({ ...d, [id]: sectionDisplayName(useBotStore.getState().groups.find((g) => g.id === id)?.name ?? 'New section') }))
            }}
          >
            <Plus className="size-3.5" aria-hidden />
            {t('New section')}
          </Button>
          <Button type="button" onClick={() => onOpenChange(false)}>
            {t('Done')}
          </Button>
        </div>
      }
    >
      <ul className="flex flex-col gap-2">
        {groups.map((group) => {
          const count = bots.filter((b) => b.groupId === group.id).length
          const only = groups.length <= 1
          return (
            <li key={group.id} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-2.5 py-2">
              <input
                value={drafts[group.id] ?? sectionDisplayName(group.name)}
                aria-label={t('Section name for {name}', { name: sectionDisplayName(group.name) })}
                maxLength={40}
                onChange={(event) => setDrafts((d) => ({ ...d, [group.id]: event.target.value }))}
                onBlur={() => {
                  const shown = sectionDisplayName(group.name)
                  const next = (drafts[group.id] ?? shown).trim()
                  if (next && next !== shown) renameGroup(group.id, next)
                  else setDrafts((d) => ({ ...d, [group.id]: shown }))
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
                className="min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none"
              />
              <span className="shrink-0 text-[12px] tabular-nums text-ink-muted">{count}</span>
              <IconButton
                label={only ? t('Keep at least one section') : count > 0 ? t('Bots move to another section') : t('Delete section')}
                disabled={only}
                onClick={() => {
                  removeGroup(group.id)
                  setDrafts((d) => {
                    const { [group.id]: _drop, ...rest } = d
                    return rest
                  })
                }}
              >
                <Trash2 />
              </IconButton>
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}
