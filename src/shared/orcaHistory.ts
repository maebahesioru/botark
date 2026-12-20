const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193
const MAX_CACHED_PREFIXES = 8
const MAX_CACHED_TEXTS_PER_PREFIX = 256

interface PrefixHashEntry {
  state: number
  texts: Map<string, string>
}

const prefixCache = new Map<string, PrefixHashEntry>()

function fnv1aUpdate(hash: number, text: string): number {
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, FNV_PRIME)
  }
  return hash
}

/** FNV-1a hash, base36 — stable message ids without a crypto dependency. */
export function orcaHash(text: string): string {
  return (fnv1aUpdate(FNV_OFFSET, text) >>> 0).toString(36)
}

export function orcaHistoryHash(
  sessionId: string | undefined,
  role: 'user' | 'assistant',
  text: string
): string {
  // Sliding-window Orca history refreshes re-hash the same tail repeatedly.
  // Stream FNV-1a over `${sessionId ?? ''}|${role}|${text}` without allocating
  // the concatenated string, memoizing in a strictly bounded LRU (8x256).
  const prefix = `${sessionId ?? ''}|${role}|`
  let entry = prefixCache.get(prefix)
  if (!entry) {
    if (prefixCache.size >= MAX_CACHED_PREFIXES) {
      const oldest = prefixCache.keys().next().value
      if (oldest !== undefined) prefixCache.delete(oldest)
    }
    entry = { state: fnv1aUpdate(FNV_OFFSET, prefix), texts: new Map() }
    prefixCache.set(prefix, entry)
  } else {
    prefixCache.delete(prefix)
    prefixCache.set(prefix, entry)
    const cached = entry.texts.get(text)
    if (cached !== undefined) {
      entry.texts.delete(text)
      entry.texts.set(text, cached)
      return cached
    }
  }
  const hash = (fnv1aUpdate(entry.state, text) >>> 0).toString(36)
  if (entry.texts.size >= MAX_CACHED_TEXTS_PER_PREFIX) {
    const oldest = entry.texts.keys().next().value
    if (oldest !== undefined) entry.texts.delete(oldest)
  }
  entry.texts.set(text, hash)
  return hash
}
