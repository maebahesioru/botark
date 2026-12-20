/**
 * Muse conversation artifact / generated-file resolution.
 *
 * Resolves file chips that arrive as workspace paths (`workspace/...`,
 * `/fs/raw/...`), `muse.ai` URLs, or pathless artifact presentations
 * (`muse-artifact://<id>` / `muse-artifact://by-name/<name>`) via the account's
 * Noise gateway (`fs.raw`, `fs.read`, `artifacts.fetch_url`, `artifacts.list`,
 * `fs.library`, `fs.list`) and isolated partition `session.fetch`.
 */
import {
  downloadFsRawFile,
  fetchFsRawPreview,
  fetchHttpWorkspaceFile,
  guessMime,
  normalizeMuseFsPath,
  type MuseWorkspaceFile
} from './fs'

export const MUSE_ARTIFACT_SCHEME = 'muse-artifact://'

export interface MuseArtifactRef {
  path?: string
  artifactId?: string
  name?: string
  mimeType?: string
  sessionId?: string
}

export interface MuseArtifactResolverDeps {
  download: boolean
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>
  requestBinary: (
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
    maxResponseBytes?: number
  ) => Promise<{
    status: number
    body: Uint8Array
    contentType?: string
    contentRange?: string
    contentLength?: number
    truncated: boolean
  }>
  httpFetch: (url: string, init?: RequestInit) => Promise<Response>
}

export class MuseArtifactUnavailableError extends Error {
  constructor(readonly artifactName: string) {
    super(`Muse 暂未提供产物「${artifactName}」的文件内容下载接口，请在内置网页会话或 Muse 网页端获取`)
    this.name = 'MuseArtifactUnavailableError'
  }
}

export function buildMuseArtifactUri(ref: { artifactId?: string; name?: string }): string {
  if (ref.artifactId?.trim()) return `${MUSE_ARTIFACT_SCHEME}${encodeURIComponent(ref.artifactId.trim())}`
  if (ref.name?.trim()) return `${MUSE_ARTIFACT_SCHEME}by-name/${encodeURIComponent(ref.name.trim())}`
  return ''
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function basenameOf(raw: string): string {
  const clean = raw.split(/[?#]/, 1)[0] ?? raw
  const segments = clean.split('/')
  return decodeSafe(segments[segments.length - 1] || clean)
}

export function parseMuseArtifactRef(
  rawPath?: string,
  extra?: { artifactId?: string; name?: string; mimeType?: string; sessionId?: string }
): MuseArtifactRef {
  const trimmed = rawPath?.trim() ?? ''
  let path: string | undefined
  let artifactId = extra?.artifactId?.trim() || undefined
  let name = extra?.name?.trim() || undefined
  if (trimmed.startsWith(MUSE_ARTIFACT_SCHEME)) {
    const rest = trimmed.slice(MUSE_ARTIFACT_SCHEME.length)
    if (rest.startsWith('by-name/')) {
      name ||= decodeSafe(rest.slice('by-name/'.length))
    } else if (rest) {
      artifactId ||= decodeSafe(rest)
    }
  } else if (trimmed) {
    path = trimmed
    if (!/^https?:\/\//i.test(trimmed)) name ||= basenameOf(trimmed)
  }
  return { path, artifactId, name, mimeType: extra?.mimeType, sessionId: extra?.sessionId }
}

const MIME_EXTENSIONS: Record<string, string> = {
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'text/html': '.html',
  'application/json': '.json',
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg'
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

export function sanitizeDownloadFilename(
  name?: string,
  fallbackPath?: string,
  mimeType?: string
): string {
  const rawName = name?.trim() || (fallbackPath ? basenameOf(fallbackPath) : '') || 'download'
  const baseOnly = rawName.split(/[/\\]/).pop() || 'download'
  let candidate = baseOnly
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  if (!candidate) candidate = 'download'
  if (WINDOWS_RESERVED.test(candidate)) candidate = `_${candidate}`

  const dotIdx = candidate.lastIndexOf('.')
  const hasExt = dotIdx > 0 && dotIdx < candidate.length - 1 && candidate.length - dotIdx <= 11
  if (!hasExt) {
    const mime = (mimeType || guessMime(candidate) || '').split(';', 1)[0]!.trim().toLowerCase()
    const ext = MIME_EXTENSIONS[mime]
    if (ext) candidate = `${candidate}${ext}`
  }

  const chars = Array.from(candidate)
  if (chars.length <= 120) return candidate
  const finalDot = candidate.lastIndexOf('.')
  if (finalDot > 0 && candidate.length - finalDot <= 11) {
    const extChars = Array.from(candidate.slice(finalDot))
    const stemChars = Array.from(candidate.slice(0, finalDot)).slice(0, 120 - extChars.length)
    return `${stemChars.join('')}${extChars.join('')}`
  }
  return chars.slice(0, 120).join('')
}

function isPrivateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

/** Only allow credential-free HTTPS URLs outside loopback/private IP literals (SSRF + cookie isolation guard). */
export function isSafeMuseDownloadUrl(rawUrl: string): boolean {
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (isPrivateIpv4(host)) return false
  if (host.startsWith('[')) {
    const v6 = host.replace(/^\[|\]$/g, '')
    if (v6 === '::1' || v6 === '::' || /^(?:fc|fd|fe[89ab])/i.test(v6)) return false
  }
  return true
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function strField(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const v = record[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

function unwrap(raw: unknown): unknown {
  const o = asRecord(raw)
  if (o && o['ok'] === true && 'result' in o) return o['result']
  return raw
}

export interface MuseArtifactCandidate {
  id?: string
  name?: string
  path?: string
  url?: string
  sessionId?: string
  mimeType?: string
  updatedAtMs?: number
}

const CANDIDATE_CONTAINERS = [
  'artifacts', 'entries', 'items', 'files', 'results', 'nodes', 'library',
  'result', 'data', 'artifact', 'file', 'children'
]

function normalizeCandidate(raw: Record<string, unknown>): MuseArtifactCandidate | null {
  const id = strField(raw, ['artifact_id', 'artifactId', 'file_id', 'fileId', 'id', 'handle'])
  const name = strField(raw, ['filename', 'file_name', 'name', 'title', 'label', 'display_name', 'display_text'])
  let path = strField(raw, ['path', 'file_path', 'filePath', 'output_path', 'workspace_path'])
  let url = strField(raw, ['download_url', 'downloadUrl', 'signed_url', 'signedUrl', 'url', 'href'])
  const uri = strField(raw, ['uri', 'src'])
  if (uri) {
    if (/^https?:\/\//i.test(uri)) url ||= uri
    else path ||= uri
  }
  if (path && /^https?:\/\//i.test(path)) {
    url ||= path
    path = undefined
  }
  if (path && !/^https?:\/\//i.test(path)) {
    try {
      path = normalizeMuseFsPath(path)
    } catch {
      path = undefined
    }
  }
  if (url && !isSafeMuseDownloadUrl(url)) url = undefined
  if (!id && !path && !url && !name) return null
  const tsRaw = raw['updated_at_ms'] ?? raw['updatedAtMs'] ?? raw['created_at_ms'] ?? raw['mtime'] ?? raw['updated_at']
  let updatedAtMs = 0
  if (typeof tsRaw === 'number' && Number.isFinite(tsRaw)) updatedAtMs = tsRaw > 0 && tsRaw < 1e12 ? tsRaw * 1000 : tsRaw
  else if (typeof tsRaw === 'string') {
    const parsed = Date.parse(tsRaw)
    if (Number.isFinite(parsed)) updatedAtMs = parsed
  }
  return {
    id,
    name: name || (path ? basenameOf(path) : undefined),
    path,
    url,
    sessionId: strField(raw, ['session_id', 'sessionId', 'thread_id', 'threadId']),
    mimeType: strField(raw, ['mime_type', 'mimeType', 'content_type']),
    updatedAtMs
  }
}

export function extractArtifactCandidates(raw: unknown): MuseArtifactCandidate[] {
  const out: MuseArtifactCandidate[] = []
  const seen = new Set<unknown>()
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || value == null || typeof value !== 'object' || seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    const record = asRecord(value)
    if (!record) return
    const cand = normalizeCandidate(record)
    if (cand && (cand.path || cand.url || cand.id)) out.push(cand)
    for (const key of CANDIDATE_CONTAINERS) {
      if (record[key] && typeof record[key] === 'object') visit(record[key], depth + 1)
    }
  }
  visit(unwrap(raw), 0)
  return out
}

function stemOf(name: string): string {
  const base = basenameOf(name).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

export function selectArtifactCandidate(
  candidates: MuseArtifactCandidate[],
  ref: MuseArtifactRef
): MuseArtifactCandidate | undefined {
  const usable = candidates.filter((c) => c.path || c.url || c.id)
  if (ref.artifactId) {
    const byId = usable.find((c) => c.id === ref.artifactId && (c.path || c.url))
    if (byId) return byId
  }
  if (!ref.name) return undefined
  const targetBase = basenameOf(ref.name).toLowerCase()
  const targetStem = stemOf(ref.name)
  const scored: Array<{ cand: MuseArtifactCandidate; score: number }> = []
  for (const cand of usable) {
    if (!cand.path && !cand.url) continue
    const candName = cand.name || (cand.path ? basenameOf(cand.path) : '')
    if (!candName) continue
    const base = basenameOf(candName).toLowerCase()
    let score = 0
    if (base === targetBase) score = 100
    else if (stemOf(base) === targetStem) score = 80
    else continue
    if (ref.sessionId && cand.sessionId === ref.sessionId) score += 20
    scored.push({ cand, score })
  }
  scored.sort((a, b) => b.score - a.score || (b.cand.updatedAtMs ?? 0) - (a.cand.updatedAtMs ?? 0))
  return scored[0]?.cand
}

function inlineFileFromRead(raw: unknown, fallbackPath: string, download: boolean): MuseWorkspaceFile | undefined {
  const root = asRecord(unwrap(raw))
  if (!root) return undefined
  if (download && (root['truncated'] === true || root['partial'] === true)) {
    throw new Error('Muse did not return the complete file')
  }
  const layers = [root, asRecord(root['data']), asRecord(root['artifact']), asRecord(root['file']), asRecord(root['result'])].filter(
    (layer): layer is Record<string, unknown> => Boolean(layer)
  )
  let b64: string | undefined
  let text: string | undefined
  for (const layer of layers) {
    b64 ??= strField(layer, ['data_base64', 'dataBase64', 'base64', 'content_base64', 'contentBase64'])
    if (text === undefined) {
      const value = layer['content'] ?? layer['text'] ?? layer['markdown'] ?? layer['body']
      if (typeof value === 'string') text = value
    }
  }
  if (b64 === undefined && text === undefined) return undefined
  const mimeType = strField(root, ['mime_type', 'mimeType', 'content_type']) || guessMime(fallbackPath) || 'text/plain'
  const dataBase64 = b64 ?? Buffer.from(text ?? '', 'utf8').toString('base64')
  const bytes = Buffer.from(dataBase64, 'base64')
  return {
    path: fallbackPath,
    mimeType,
    dataBase64,
    byteLength: bytes.byteLength,
    truncated: !download && root['truncated'] === true
  }
}

function displayNameFor(ref: MuseArtifactRef): string {
  return ref.name || ref.artifactId || (ref.path ? basenameOf(ref.path) : 'file')
}

export async function resolveMuseArtifactFile(
  rawRef: string | MuseArtifactRef,
  deps: MuseArtifactResolverDeps
): Promise<MuseWorkspaceFile> {
  const ref = typeof rawRef === 'string' ? parseMuseArtifactRef(rawRef) : rawRef
  const gateway = { requestBinary: deps.requestBinary }
  const readPath = async (path: string): Promise<MuseWorkspaceFile> => {
    try {
      return deps.download ? await downloadFsRawFile(gateway, path) : await fetchFsRawPreview(gateway, path)
    } catch (fsRawError) {
      let normalized: string
      try {
        normalized = normalizeMuseFsPath(path)
      } catch {
        throw fsRawError
      }
      const rawRead = await deps.request('fs.read', { path: normalized })
      const inline = inlineFileFromRead(rawRead, normalized, deps.download)
      if (inline) return inline
      throw fsRawError
    }
  }
  const readUrl = async (url: string): Promise<MuseWorkspaceFile> => {
    if (!isSafeMuseDownloadUrl(url)) throw new Error('Unsafe Muse artifact download URL')
    if (/^https:\/\/(?:[^/]*\.)?muse\.ai\/fs\/raw\//i.test(url)) {
      try {
        return await readPath(url)
      } catch {
        return fetchHttpWorkspaceFile(deps.httpFetch, url, deps.download)
      }
    }
    return fetchHttpWorkspaceFile(deps.httpFetch, url, deps.download)
  }
  const readCandidate = async (cand: MuseArtifactCandidate): Promise<MuseWorkspaceFile | undefined> => {
    if (cand.path) {
      const file = await readPath(cand.path)
      return ref.mimeType && file.mimeType === 'application/octet-stream' ? { ...file, mimeType: ref.mimeType } : file
    }
    if (cand.url) {
      const file = await readUrl(cand.url)
      return ref.mimeType && file.mimeType === 'application/octet-stream' ? { ...file, mimeType: ref.mimeType } : file
    }
    return undefined
  }

  if (ref.path) {
    if (/^https?:\/\//i.test(ref.path)) {
      if (!isSafeMuseDownloadUrl(ref.path)) throw new Error('Unsafe Muse artifact download URL')
      return readUrl(ref.path)
    }
    try {
      normalizeMuseFsPath(ref.path)
    } catch (err) {
      throw err
    }
    try {
      const direct = await readPath(ref.path)
      return ref.mimeType && direct.mimeType === 'application/octet-stream' ? { ...direct, mimeType: ref.mimeType } : direct
    } catch {
      if (!ref.artifactId && !ref.name) throw new MuseArtifactUnavailableError(displayNameFor(ref))
    }
  }

  const tried = new Set<string>()
  const tryCandidate = async (cand: MuseArtifactCandidate): Promise<MuseWorkspaceFile | undefined> => {
    const key = cand.path ? `p:${cand.path}` : cand.url ? `u:${cand.url}` : ''
    if (!key || tried.has(key)) return undefined
    tried.add(key)
    try {
      return await readCandidate(cand)
    } catch {
      return undefined
    }
  }

  if (ref.artifactId) {
    try {
      const raw = await deps.request('artifacts.fetch_url', { artifact_id: ref.artifactId, id: ref.artifactId })
      const inline = inlineFileFromRead(raw, ref.name || ref.artifactId, deps.download)
      if (inline) return inline
      for (const cand of extractArtifactCandidates(raw)) {
        const file = await tryCandidate(cand)
        if (file) return file
      }
    } catch {
      /* fall through to artifacts.list / fs lookup */
    }
    try {
      const raw = await deps.request('artifacts.list', {})
      const match = selectArtifactCandidate(extractArtifactCandidates(raw), { ...ref, name: undefined })
      if (match) {
        const file = await tryCandidate(match)
        if (file) return file
      }
    } catch {
      /* fall through */
    }
  }

  if (ref.name) {
    for (const [method, params] of [
      ['artifacts.list', {}],
      ['fs.library', {}],
      ['fs.list', { path: 'workspace' }],
      ['fs.list', { path: 'artifacts' }],
      ['fs.list', { path: 'outputs' }],
      ['fs.list', { path: 'files' }],
      ['fs.search', { query: ref.name, path: 'workspace' }],
      ['fs.search', { query: ref.name }]
    ] as const) {
      try {
        const raw = await deps.request(method, { ...params })
        const match = selectArtifactCandidate(extractArtifactCandidates(raw), ref)
        if (match) {
          const file = await tryCandidate(match)
          if (file) return file
        }
      } catch {
        /* try next source */
      }
    }

    if (!/[/\\\0]/.test(ref.name) && ref.name !== '.' && ref.name !== '..') {
      const ext = ref.mimeType ? MIME_EXTENSIONS[ref.mimeType.split(';', 1)[0]!.trim().toLowerCase()] : undefined
      const names = [ref.name]
      if (!/\.[a-z0-9]{1,10}$/i.test(ref.name)) {
        if (ext) names.push(`${ref.name}${ext}`)
        names.push(`${ref.name}.txt`, `${ref.name}.md`, `${ref.name}.json`, `${ref.name}.csv`)
      }
      for (const candidateName of names) {
        for (const prefix of [
          'workspace/', 'workspace/outputs/', 'workspace/generated/', 'workspace/artifacts/', 'workspace/files/', 'workspace/documents/',
          'artifacts/', 'outputs/', 'generated/', 'files/', 'documents/', 'home/'
        ]) {
          const file = await tryCandidate({ path: `${prefix}${candidateName}` })
          if (file) return file
        }
      }
    }
  }

  throw new MuseArtifactUnavailableError(displayNameFor(ref))
}
