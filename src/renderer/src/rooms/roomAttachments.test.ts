import { describe, expect, it } from 'vitest'
import {
  MAX_ATTACHMENT_TEXT_CHARS,
  decodeAttachmentBytes,
  prepareTextAttachments,
  truncateAttachmentText,
  type AttachmentFileLike
} from './roomAttachments'

function fakeFile(name: string, bytes: Uint8Array, sizeOverride?: number): AttachmentFileLike {
  return {
    name,
    size: sizeOverride ?? bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  }
}

function utf16(text: string, endian: 'le' | 'be', bom: boolean): Uint8Array {
  const body = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (endian === 'le') {
      body[i * 2] = code & 0xff
      body[i * 2 + 1] = code >> 8
    } else {
      body[i * 2] = code >> 8
      body[i * 2 + 1] = code & 0xff
    }
  }
  if (!bom) return body
  const out = new Uint8Array(body.length + 2)
  out[0] = endian === 'le' ? 0xff : 0xfe
  out[1] = endian === 'le' ? 0xfe : 0xff
  out.set(body, 2)
  return out
}

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('decodeAttachmentBytes', () => {
  it('decodes plain UTF-8 and UTF-8 with BOM', () => {
    expect(decodeAttachmentBytes(new TextEncoder().encode('hello\nworld'))).toEqual({ text: 'hello\nworld' })
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('hi')])
    expect(decodeAttachmentBytes(bom)).toEqual({ text: 'hi' })
  })

  it('decodes UTF-16LE and UTF-16BE files with a BOM instead of mojibake', () => {
    expect(decodeAttachmentBytes(utf16('hi\nthere', 'le', true))).toEqual({ text: 'hi\nthere' })
    expect(decodeAttachmentBytes(utf16('hi\nthere', 'be', true))).toEqual({ text: 'hi\nthere' })
  })

  it('detects UTF-16LE without a BOM from the NUL byte pattern', () => {
    const text = 'log line one\nlog line two\nlog line three\n'
    expect(decodeAttachmentBytes(utf16(text, 'le', false))).toEqual({ text })
  })

  it('rejects binary content (PNG header renamed to .txt)', () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x00
    ])
    expect(decodeAttachmentBytes(png)).toEqual({ reason: 'binary' })
  })

  it('rejects byte soup that decodes to dense replacement characters', () => {
    const soup = new Uint8Array(512)
    for (let i = 0; i < soup.length; i++) soup[i] = 0x80 + (i % 0x40)
    expect(decodeAttachmentBytes(soup)).toEqual({ reason: 'binary' })
  })

  it('rejects BOM-less 16-bit binary that mimics the UTF-16 NUL pattern', () => {
    // PCM-style uint16 samples 1..90: every odd byte is NUL, so the parity
    // heuristic reads this as UTF-16LE and it decodes without NUL or
    // U+FFFD — but the result is C0 control characters, not text.
    const bytes = new Uint8Array(90 * 2)
    for (let v = 1; v <= 90; v++) bytes[(v - 1) * 2] = v
    expect(decodeAttachmentBytes(bytes)).toEqual({ reason: 'binary' })
  })

  it('reports empty and whitespace-only files as empty', () => {
    expect(decodeAttachmentBytes(new Uint8Array(0))).toEqual({ reason: 'empty' })
    expect(decodeAttachmentBytes(new TextEncoder().encode('  \n\t '))).toEqual({ reason: 'empty' })
  })
})

describe('truncateAttachmentText', () => {
  it('leaves short text untouched', () => {
    expect(truncateAttachmentText('short')).toBe('short')
  })

  it('truncates with an explicit marker and stays within the cap', () => {
    const out = truncateAttachmentText('a'.repeat(150_000))
    expect(out.length).toBeLessThanOrEqual(MAX_ATTACHMENT_TEXT_CHARS)
    expect(out).toContain('[Truncated: 50036 more characters]')
    expect(out.startsWith('a'.repeat(1000))).toBe(true)
  })

  it('counts omitted characters exactly when truncation drops a split surrogate', () => {
    // The emoji's high surrogate lands exactly on the keep boundary, so
    // sliceSafe keeps one character fewer than `keep`; the marker must
    // count that character as omitted too (it used to under-report by 1).
    const text = 'a'.repeat(99_965) + '\u{1F600}' + 'b'.repeat(200)
    const out = truncateAttachmentText(text)
    expect(out.length).toBeLessThanOrEqual(MAX_ATTACHMENT_TEXT_CHARS)
    const markerAt = out.indexOf('\n\n[Truncated: ')
    expect(markerAt).toBeGreaterThan(-1)
    const kept = out.slice(0, markerAt)
    const stated = Number(out.slice(markerAt).match(/\[Truncated: (\d+) more characters\]/)![1])
    expect(stated).toBe(text.length - kept.length)
  })

  it('never splits a surrogate pair at the truncation boundary', () => {
    const text = 'a'.repeat(MAX_ATTACHMENT_TEXT_CHARS - 10) + '😀'.repeat(2_000)
    const out = truncateAttachmentText(text)
    expect(out.length).toBeLessThanOrEqual(MAX_ATTACHMENT_TEXT_CHARS)
    expect(LONE_SURROGATE_RE.test(out)).toBe(false)
    expect(out).toContain('[Truncated:')
  })
})

describe('prepareTextAttachments', () => {
  it('adds a valid text file as a reference', async () => {
    const { added, skipped } = await prepareTextAttachments(
      [fakeFile('notes.md', new TextEncoder().encode('# Notes\nhello'))], 0)
    expect(skipped).toEqual([])
    expect(added).toEqual([{ label: 'notes.md', text: '# Notes\nhello' }])
  })

  it('reports oversized files without reading them', async () => {
    const file: AttachmentFileLike = {
      name: 'big.log',
      size: 200_001,
      arrayBuffer: async () => { throw new Error('must not be read') }
    }
    const { added, skipped } = await prepareTextAttachments([file], 0)
    expect(added).toEqual([])
    expect(skipped).toEqual([{ name: 'big.log', reason: 'too-large' }])
  })

  it('reports empty, binary, and unreadable files by reason', async () => {
    const unreadable: AttachmentFileLike = {
      name: 'gone.txt',
      size: 10,
      arrayBuffer: async () => { throw new Error('io') }
    }
    const { added, skipped } = await prepareTextAttachments([
      fakeFile('empty.txt', new Uint8Array(0)),
      fakeFile('img.txt', new Uint8Array([0x89, 0x50, 0x00, 0x00, 0x01, 0x00])),
      unreadable
    ], 0)
    expect(added).toEqual([])
    expect(skipped).toEqual([
      { name: 'empty.txt', reason: 'empty' },
      { name: 'img.txt', reason: 'binary' },
      { name: 'gone.txt', reason: 'read-failed' }
    ])
  })

  it('reports files beyond the per-pick cap instead of dropping them silently', async () => {
    const files = Array.from({ length: 9 }, (_, i) =>
      fakeFile(`f${i}.txt`, new TextEncoder().encode(`content ${i}`)))
    const { added, skipped } = await prepareTextAttachments(files, 0)
    expect(added).toHaveLength(8)
    expect(skipped).toEqual([{ name: 'f8.txt', reason: 'too-many' }])
  })

  it('reports files beyond the total reference cap', async () => {
    const files = Array.from({ length: 3 }, (_, i) =>
      fakeFile(`g${i}.txt`, new TextEncoder().encode(`content ${i}`)))
    const { added, skipped } = await prepareTextAttachments(files, 11)
    expect(added).toHaveLength(1)
    expect(skipped).toEqual([
      { name: 'g1.txt', reason: 'too-many' },
      { name: 'g2.txt', reason: 'too-many' }
    ])
  })

  it('decodes a UTF-16LE attachment into readable reference text', async () => {
    const { added, skipped } = await prepareTextAttachments(
      [fakeFile('win.log', utf16('first line\nsecond line', 'le', true))], 0)
    expect(skipped).toEqual([])
    expect(added).toEqual([{ label: 'win.log', text: 'first line\nsecond line' }])
  })
})
