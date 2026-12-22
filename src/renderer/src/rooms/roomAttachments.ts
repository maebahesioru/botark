import { sliceSafe } from './roomMemory'
import type { RoomReference } from './model'

/** Largest file (in bytes) accepted as a room text attachment. */
export const MAX_ATTACHMENT_FILE_BYTES = 200_000
/** Largest decoded text kept per attachment, truncation marker included. */
export const MAX_ATTACHMENT_TEXT_CHARS = 100_000
/** Files considered per picker selection; the rest are reported as skipped. */
export const MAX_ATTACHMENTS_PER_PICK = 8
/** Total references a room brief can carry. */
export const MAX_ROOM_REFERENCES = 12

export type AttachmentSkipReason = 'too-large' | 'empty' | 'binary' | 'read-failed' | 'too-many'

export interface AttachmentSkip {
  name: string
  reason: AttachmentSkipReason
}

export interface PreparedAttachments {
  added: RoomReference[]
  skipped: AttachmentSkip[]
}

/** Minimal structural subset of File used here, so tests can pass fakes. */
export interface AttachmentFileLike {
  name: string
  size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export function attachmentTruncationMarker(omittedChars: number): string {
  return `\n\n[Truncated: ${omittedChars} more characters]`
}

/**
 * Truncates decoded attachment text to MAX_ATTACHMENT_TEXT_CHARS including an
 * explicit marker, without splitting a UTF-16 surrogate pair.
 */
export function truncateAttachmentText(text: string): string {
  if (text.length <= MAX_ATTACHMENT_TEXT_CHARS) return text
  let keep = MAX_ATTACHMENT_TEXT_CHARS
  // The marker length depends on the omitted count, which depends on how much
  // is kept; iterate to a fixed point (converges within a couple of passes).
  for (let pass = 0; pass < 4; pass++) {
    const nextKeep = MAX_ATTACHMENT_TEXT_CHARS - attachmentTruncationMarker(text.length - keep).length
    if (nextKeep === keep) break
    keep = nextKeep
  }
  const kept = sliceSafe(text, 0, keep)
  // Count omitted characters from what was actually kept: sliceSafe keeps
  // one character fewer when `keep` would split a surrogate pair, and the
  // marker must not under-report the omission.
  return kept + attachmentTruncationMarker(text.length - kept.length)
}

/**
 * Decodes raw file bytes as text, or reports why the file is not usable text.
 * UTF-16 (with or without BOM) is decoded properly instead of producing the
 * NUL-littered mojibake a blind UTF-8 decode returns; binary content is
 * rejected via NUL bytes and replacement-character density.
 */
export function decodeAttachmentBytes(bytes: Uint8Array): { text: string } | { reason: 'binary' | 'empty' } {
  if (bytes.length === 0) return { reason: 'empty' }
  let encoding: string | undefined
  let offset = 0
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    encoding = 'utf-16le'
    offset = 2
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    encoding = 'utf-16be'
    offset = 2
  } else if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    encoding = 'utf-8'
    offset = 3
  } else {
    // UTF-16 without a BOM: NUL bytes cluster on one byte parity (odd offsets
    // for LE text in Latin scripts, even offsets for BE).
    const sample = Math.min(bytes.length, 4096)
    let pairs = 0
    let evenNul = 0
    let oddNul = 0
    for (let p = 0; p + 1 < sample; p += 2) {
      pairs++
      if (bytes[p] === 0) evenNul++
      if (bytes[p + 1] === 0) oddNul++
    }
    if (pairs > 0 && oddNul / pairs > 0.2 && evenNul / pairs < 0.02) encoding = 'utf-16le'
    else if (pairs > 0 && evenNul / pairs > 0.2 && oddNul / pairs < 0.02) encoding = 'utf-16be'
    else if (bytes.subarray(0, sample).includes(0)) return { reason: 'binary' }
  }
  let text: string
  try {
    text = new TextDecoder(encoding ?? 'utf-8').decode(bytes.subarray(offset))
  } catch {
    return { reason: 'binary' }
  }
  if (text.includes('\u0000')) return { reason: 'binary' }
  // A binary file decoded as UTF-8 is littered with U+FFFD replacement
  // characters; genuine text carries at most a stray one.
  let replacements = 0
  for (let p = 0; p < text.length; p++) {
    const code = text.charCodeAt(p)
    if (code === 0xfffd) { replacements++; continue }
    // C0/C1 control characters (beyond the whitespace genuine text uses)
    // mark the decode as binary garbage: BOM-less 16-bit binary such as
    // PCM samples satisfies the NUL-parity heuristic above and decodes as
    // UTF-16 without producing NUL or U+FFFD, but is riddled with these.
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f)) {
      return { reason: 'binary' }
    }
  }
  if (replacements > 0 && replacements / text.length > 0.01) return { reason: 'binary' }
  if (!text.trim()) return { reason: 'empty' }
  return { text }
}

/**
 * Reads picked files into room references. Nothing is dropped silently:
 * every rejected file is returned in `skipped` with a reason so the caller
 * can surface localized feedback (oversized, empty, binary, unreadable, or
 * beyond the per-pick / total caps).
 */
export async function prepareTextAttachments(
  files: Iterable<AttachmentFileLike>,
  existingCount: number
): Promise<PreparedAttachments> {
  const added: RoomReference[] = []
  const skipped: AttachmentSkip[] = []
  let index = 0
  for (const file of files) {
    index++
    if (index > MAX_ATTACHMENTS_PER_PICK || existingCount + added.length >= MAX_ROOM_REFERENCES) {
      skipped.push({ name: file.name, reason: 'too-many' })
      continue
    }
    if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
      skipped.push({ name: file.name, reason: 'too-large' })
      continue
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch {
      skipped.push({ name: file.name, reason: 'read-failed' })
      continue
    }
    const decoded = decodeAttachmentBytes(bytes)
    if ('reason' in decoded) {
      skipped.push({ name: file.name, reason: decoded.reason })
      continue
    }
    added.push({ label: file.name, text: truncateAttachmentText(decoded.text) })
  }
  return { added, skipped }
}
