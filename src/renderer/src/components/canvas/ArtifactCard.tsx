import { memo } from 'react'
import { ArrowUpRight, Code2, FileText, Globe } from 'lucide-react'
import type { NativeDocumentTarget } from '@/components/chat/NativeDocumentDialog'
import { MediaPreview } from '@/components/chat/MediaPreview'
import { BotAvatar } from '@/components/ui/Avatar'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { ArkConsensusSealSvg } from '@/components/ui/ArkGlyphs'
import { desktopCopy, useDesktopLocale } from '@/lib/desktopCopy'
import { usePrefsStore } from '@/store/prefsStore'
import type { Bot } from '@/types'
import type { ArtifactItem } from '@/workspace/canvasModel'
import { formatRelativeTime, htmlPreviewHeading, stripMarkdownForPreview } from './canvasView'

export interface ArtifactCardProps {
  artifact: ArtifactItem
  bot?: Bot
  ownerAccountId?: string
  sourceName: string
  onOpen: (artifact: ArtifactItem) => void
  onOpenDoc: (target: NativeDocumentTarget) => void
  onOpenSource: (artifact: ArtifactItem) => void
}

const KIND_LABEL: Record<ArtifactItem['kind'], { zh: string; en: string }> = {
  final: { zh: '最终交付', en: 'Final' },
  document: { zh: '文档', en: 'Document' },
  code: { zh: '代码', en: 'Code' },
  html: { zh: '网页', en: 'HTML' },
  image: { zh: '图片', en: 'Image' },
  file: { zh: '文件', en: 'File' }
}

function ArtifactPreview({
  artifact,
  ownerAccountId,
  onOpen,
  onOpenDoc
}: {
  artifact: ArtifactItem
  ownerAccountId?: string
  onOpen: () => void
  onOpenDoc: (target: NativeDocumentTarget) => void
}) {
  const frameClass = 'relative h-40 overflow-hidden rounded-xl border border-line bg-sunken/40'
  switch (artifact.kind) {
    case 'image':
      return (
        <div className={`${frameClass} flex items-center justify-center p-2`}>
          <div className="flex max-h-full w-full items-center justify-center overflow-hidden [&_img]:max-h-36 [&_img]:w-full [&_img]:rounded-lg [&_img]:object-cover [&_li]:w-full [&_ul]:mb-0 [&_ul]:max-w-full">
            <MediaPreview parts={artifact.media} accountId={ownerAccountId} onOpenDoc={onOpenDoc} />
          </div>
          <div className="absolute top-2 right-2">
            <IconButton
              size="sm"
              label={desktopCopy('打开预览', 'Open preview')}
              className="bg-surface/90 shadow-soft backdrop-blur-sm"
              onClick={onOpen}
            >
              <ArrowUpRight />
            </IconButton>
          </div>
        </div>
      )
    case 'file':
      return (
        <div className={`${frameClass} flex items-center justify-center p-3`}>
          <div className="w-full [&_ul]:mb-0 [&_ul]:max-w-full">
            <MediaPreview parts={artifact.media} accountId={ownerAccountId} onOpenDoc={onOpenDoc} />
          </div>
        </div>
      )
    case 'code':
      return (
        <button type="button" onClick={onOpen} className={`${frameClass} block w-full text-left`}>
          {artifact.language && (
            <span className="absolute top-2 right-2 rounded-md border border-line bg-surface/90 px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary">
              {artifact.language}
            </span>
          )}
          <span className="absolute top-2 left-2 text-ink-muted">
            <Code2 className="size-3.5" aria-hidden />
          </span>
          <pre className="h-full overflow-hidden px-3 pt-8 pb-3 font-mono text-[11px] leading-[16px] whitespace-pre text-ink-secondary">
            {artifact.code}
          </pre>
        </button>
      )
    case 'html': {
      const heading = htmlPreviewHeading(artifact.html, artifact.title)
      const text = artifact.previewText ?? stripMarkdownForPreview(artifact.html)
      return (
        <button type="button" onClick={onOpen} className={`${frameClass} block w-full text-left`}>
          <div className="flex h-7 items-center gap-1.5 border-b border-line bg-surface/70 px-3">
            <span className="size-1.5 rounded-full bg-status-error/60" />
            <span className="size-1.5 rounded-full bg-status-attention/60" />
            <span className="size-1.5 rounded-full bg-status-online/60" />
            <Globe className="ml-1 size-3 text-ink-faint" aria-hidden />
            <span className="truncate text-[10.5px] text-ink-muted">{heading}</span>
          </div>
          <div className="p-3">
            <p className="line-clamp-2 text-[13px] leading-[18px] font-medium text-ink">{heading}</p>
            {text && <p className="mt-1 line-clamp-3 text-[11.5px] leading-[16px] text-ink-muted">{text}</p>}
          </div>
        </button>
      )
    }
    case 'document':
    case 'final': {
      const text = artifact.previewText ? stripMarkdownForPreview(artifact.previewText) : ''
      return (
        <button type="button" onClick={onOpen} className={`${frameClass} block w-full text-left`}>
          <div className="flex h-full flex-col p-3.5">
            <span className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-ink-muted">
              {artifact.kind === 'final' ? (
                <ArkConsensusSealSvg className="size-3.5 text-status-online-ink" />
              ) : (
                <FileText className="size-3.5" aria-hidden />
              )}
              {artifact.kind === 'final' ? desktopCopy('最终交付', 'Final deliverable') : desktopCopy('文档', 'Document')}
            </span>
            <p className="line-clamp-2 text-[13.5px] leading-[19px] font-semibold text-ink">{artifact.title}</p>
            {text && <p className="mt-1.5 line-clamp-3 text-[11.5px] leading-[17px] text-ink-muted">{text}</p>}
          </div>
        </button>
      )
    }
    default: {
      const _exhaustive: never = artifact
      return _exhaustive
    }
  }
}

export const ArtifactCard = memo(function ArtifactCard({
  artifact,
  bot,
  ownerAccountId,
  sourceName,
  onOpen,
  onOpenDoc,
  onOpenSource
}: ArtifactCardProps) {
  useDesktopLocale()
  const locale = usePrefsStore((s) => s.locale)
  const timestamp = formatRelativeTime(artifact.createdAt, Date.now(), locale)
  const kindLabel = KIND_LABEL[artifact.kind]

  return (
    <article className="group flex min-w-0 flex-col gap-2.5 rounded-2xl border border-line bg-surface p-3 shadow-soft transition-shadow hover:shadow-card">
      <ArtifactPreview
        artifact={artifact}
        ownerAccountId={ownerAccountId}
        onOpen={() => onOpen(artifact)}
        onOpenDoc={onOpenDoc}
      />
      <div className="flex min-w-0 items-center gap-2">
        <BotAvatar
          seed={bot?.id ?? artifact.authorBotId ?? artifact.authorName}
          avatar={bot?.avatar}
          avatarShape={bot?.avatarShape}
          avatarColor={bot?.avatarColor}
          platformId={bot?.platformId ?? artifact.platformId}
          size="xs"
        />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onOpen(artifact)}
            className="block w-full truncate text-left text-[13.5px] leading-[18px] font-medium text-ink hover:text-accent-600"
            title={artifact.title}
          >
            {artifact.title}
          </button>
          <p className="truncate text-[11.5px] leading-4 text-ink-muted">
            {artifact.authorName}
            {timestamp ? ` · ${timestamp}` : ''}
            {' · '}
            {desktopCopy(kindLabel.zh, kindLabel.en)}
          </p>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-line pt-2">
        <Button
          size="sm"
          variant="ghost"
          className="min-w-0 max-w-[70%] justify-start px-2"
          onClick={() => onOpenSource(artifact)}
          title={sourceName}
        >
          <span className="shrink-0 text-ink-muted">{desktopCopy('来自', 'From')}</span>
          <span className="truncate">{sourceName}</span>
        </Button>
        <IconButton size="sm" label={desktopCopy('打开完整内容', 'Open full content')} onClick={() => onOpen(artifact)}>
          <ArrowUpRight />
        </IconButton>
      </div>
    </article>
  )
})
