import type { AttachmentMeta, PlatformId } from '@adapters/types'
import { createId } from '@shared/id'
import { desktopCopy } from '@/lib/desktopCopy'
import {
  GEMINI_WEB_MAX_ATTACHMENTS,
  GEMINI_WEB_MAX_IMAGE_BYTES,
  normalizeGeminiWebImageMime
} from '../../../../main/gemini-web/geminiWebAttachments'

const MAX_IMAGE_ATTACHMENT_BYTES = 20 * 1024 * 1024
const MAX_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024

export type UnsupportedAttachmentReason = 'orca' | 'unsupported' | 'gemini-web-type' | 'gemini-web-count'

export type DraftAttachment = {
  file: AttachmentMeta
  status: 'reading' | 'ready' | 'too-large' | 'empty' | 'read-failed' | 'unsupported'
  reason?: UnsupportedAttachmentReason
}

export function formatUnsupportedAttachmentReason(reason?: UnsupportedAttachmentReason): string {
  if (reason === 'gemini-web-type') {
    return desktopCopy('Gemini 网页版仅支持 PNG、JPEG、WebP、GIF 图片', 'Gemini Web supports PNG, JPEG, WebP, and GIF images only')
  }
  if (reason === 'gemini-web-count') {
    return desktopCopy(
      `Gemini 网页版每条消息最多 ${GEMINI_WEB_MAX_ATTACHMENTS} 张图片`,
      `Gemini Web supports up to ${GEMINI_WEB_MAX_ATTACHMENTS} images per message`
    )
  }
  if (reason === 'orca') {
    return desktopCopy('Orca 暂不支持直接发送附件', 'Orca does not support direct attachments yet')
  }
  return desktopCopy('暂不支持发送附件', 'Attachments are not supported on this platform')
}

export function attachmentLimitMb(platformId: PlatformId | undefined, mimeType: string): number {
  if (platformId === 'gemini-web') return GEMINI_WEB_MAX_IMAGE_BYTES / (1024 * 1024)
  return (mimeType.startsWith('image/') ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_FILE_ATTACHMENT_BYTES) / (1024 * 1024)
}

function inferBrowserFileMime(file: File): string {
  if (file.type && file.type !== 'application/octet-stream') return file.type
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.mkv')) return 'video/x-matroska'
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio/mp4'
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.ogg')) return 'audio/ogg'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  return file.type || 'application/octet-stream'
}

function evaluateEntryStatus(
  file: AttachmentMeta,
  opts: {
    platformId?: PlatformId
    unsupportedReason?: UnsupportedAttachmentReason
    priorImages: number
    ready: boolean
  }
): Pick<DraftAttachment, 'status' | 'reason'> {
  if (opts.unsupportedReason) return { status: 'unsupported', reason: opts.unsupportedReason }
  const limit = attachmentLimitMb(opts.platformId, file.mimeType) * 1024 * 1024
  if (opts.platformId === 'gemini-web') {
    if (!normalizeGeminiWebImageMime(file.mimeType)) return { status: 'unsupported', reason: 'gemini-web-type' }
    if (opts.priorImages >= GEMINI_WEB_MAX_ATTACHMENTS) return { status: 'unsupported', reason: 'gemini-web-count' }
  }
  if (file.size === 0) return { status: 'empty' }
  if (file.size > limit) return { status: 'too-large' }
  return { status: opts.ready ? 'ready' : 'reading' }
}

function queueFile(file: File): DraftAttachment {
  const mimeType = inferBrowserFileMime(file)
  return {
    file: {
      id: createId('att'),
      name: file.name || `attachment.${mimeType.split('/')[1] || 'bin'}`,
      size: file.size,
      mimeType
    },
    status: 'reading'
  }
}

async function readFile(file: File, entry: DraftAttachment): Promise<DraftAttachment> {
  try {
    const dataBase64 = typeof FileReader !== 'undefined'
      ? await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const data = reader.result
          const comma = typeof data === 'string' ? data.indexOf(',') : -1
          if (typeof data === 'string' && comma >= 0) resolve(data.slice(comma + 1))
          else reject(new Error('Invalid attachment data URL'))
        }
        reader.onerror = () => reject(reader.error)
        reader.onabort = () => reject(new Error('Attachment read aborted'))
        reader.readAsDataURL(file)
      })
      : await encodeAttachmentChunks(await file.arrayBuffer())
    if (!dataBase64) return { ...entry, status: 'empty' }
    return { file: { ...entry.file, dataBase64 }, status: 'ready' }
  } catch {
    return { ...entry, status: 'read-failed' }
  }
}

// Non-DOM runtimes can read File but lack FileReader. Chunk on multiples of
// three so joined base64 has padding only at the end.
async function encodeAttachmentChunks(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 24 * 1024
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    if (offset > 0 && offset % (chunkSize * 16) === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
    }
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))))
  }
  return chunks.join('')
}

/** Keeps file selection synchronous so a submit in the same event turn sees it. */
export function createAttachmentDraft(
  onChange: (entries: DraftAttachment[]) => void,
  getUnsupportedReason?: () => UnsupportedAttachmentReason | undefined,
  initialEntries: DraftAttachment[] = [],
  getPlatformId?: () => PlatformId | undefined
) {
  let entries: DraftAttachment[] = initialEntries
  const sourceFiles = new Map<string, File>()
  const pendingReads = new Map<string, Promise<void>>()
  const applyPolicy = (list: DraftAttachment[]): DraftAttachment[] => {
    const platformId = getPlatformId?.()
    const unsupportedReason = getUnsupportedReason?.()
    let priorImages = 0
    return list.map((entry) => {
      if (entry.status === 'read-failed' || entry.status === 'empty') return entry
      const hasData = Boolean(entry.file.dataBase64)
      const next = evaluateEntryStatus(entry.file, {
        platformId,
        unsupportedReason,
        priorImages,
        ready: entry.status === 'ready' || (entry.status !== 'reading' && hasData)
      })
      if (next.status === 'reading' && !sourceFiles.has(entry.file.id) && !pendingReads.has(entry.file.id)) {
        next.status = hasData ? 'ready' : 'read-failed'
      }
      if (next.status === 'reading' || next.status === 'ready') priorImages++
      if (entry.status === next.status && entry.reason === next.reason) return entry
      return { ...entry, ...next }
    })
  }
  const startRead = (entry: DraftAttachment): Promise<void> => {
    const id = entry.file.id
    const existing = pendingReads.get(id)
    if (existing) return existing
    const source = sourceFiles.get(id)
    if (!source || entry.file.dataBase64 || entry.status === 'empty' || entry.status === 'read-failed') return Promise.resolve()
    const task = readFile(source, entry)
      .then((result) => {
        pendingReads.delete(id)
        // The user can remove an attachment before its read finishes; unmounted owners gate onChange.
        if (!entries.some((item) => item.file.id === id)) return
        update(entries.map((item) => (item.file.id === id ? result : item)))
      })
      .catch(() => {
        pendingReads.delete(id)
      })
    pendingReads.set(id, task)
    return task
  }
  const update = (next: DraftAttachment[]) => {
    entries = applyPolicy(next)
    onChange(entries)
    for (const entry of entries) {
      if (entry.status === 'reading') void startRead(entry)
    }
  }
  entries = applyPolicy(entries)

  return {
    async add(files: FileList | File[]): Promise<void> {
      const batch = Array.from(files as File[]).map((file) => {
        const entry = queueFile(file)
        sourceFiles.set(entry.file.id, file)
        return entry
      })
      if (batch.length === 0) return
      update([...entries, ...batch])
      await Promise.all(batch.map((entry) => pendingReads.get(entry.file.id) ?? Promise.resolve()))
    },
    remove(id: string) {
      sourceFiles.delete(id)
      pendingReads.delete(id)
      update(entries.filter((entry) => entry.file.id !== id))
    },
    clear() {
      sourceFiles.clear()
      pendingReads.clear()
      update([])
    },
    async revalidate(): Promise<void> {
      update(entries)
      await Promise.all([...pendingReads.values()])
    },
    forSend(): AttachmentMeta[] | null {
      const current = applyPolicy(entries)
      return current.every((entry) => entry.status === 'ready') ? current.map((entry) => entry.file) : null
    }
  }
}
