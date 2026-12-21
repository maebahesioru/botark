package com.qybaihe.botark.model

import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Thrown by [readBytesCapped] as soon as the stream exceeds the byte cap. */
class AttachmentTooLargeException(val maxBytes: Long) :
    Exception("attachment exceeds $maxBytes bytes")

/**
 * Reads [input] fully, but aborts with [AttachmentTooLargeException] the
 * moment more than [maxBytes] bytes have been seen, so a huge or
 * unknown-size SAF file can never be loaded into memory unbounded.
 * At most `maxBytes + chunkSize` bytes are ever read from the stream.
 */
fun readBytesCapped(input: InputStream, maxBytes: Long): ByteArray {
    require(maxBytes >= 0) { "maxBytes must be >= 0" }
    val out = ByteArrayOutputStream(minOf(maxBytes, 64L * 1024L).toInt())
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
        // Never request more than one byte past the cap: enough to detect
        // overflow without pulling a giant chunk from the provider.
        val remaining = maxBytes - total
        val toRead = minOf(buffer.size.toLong(), remaining + 1).toInt()
        val read = input.read(buffer, 0, toRead)
        if (read < 0) break
        total += read
        if (total > maxBytes) throw AttachmentTooLargeException(maxBytes)
        out.write(buffer, 0, read)
    }
    return out.toByteArray()
}

private val MIME_TYPE_REGEX =
    Regex("""^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$""")

/**
 * Normalizes a provider-reported MIME type for an outbound attachment.
 * Returns null for missing/malformed values (including wildcard types)
 * so callers can reject the attachment instead of forwarding an
 * unvalidated type to the desktop.
 */
fun normalizeAttachmentMime(raw: String?): String? {
    val mime = raw?.substringBefore(';')?.trim()?.lowercase().orEmpty()
    return mime.takeIf { MIME_TYPE_REGEX.matches(it) }
}

/**
 * Strips any directory components and control characters from a
 * provider-reported display name, caps its length, and falls back to
 * [fallback] when nothing usable remains.
 */
fun sanitizeAttachmentName(raw: String?, fallback: String): String {
    val base = raw.orEmpty()
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .filter { !it.isISOControl() }
        .trim()
        .take(128)
        .trim()
    return base.ifBlank { fallback }
}

/**
 * Builds a sanitized outbound image filename ending in the encoded [outExt]
 * (picker items may be transcoded, e.g. HEIC/WebP to `jpg`). Strips path
 * segments before dropping the source extension so provider names like
 * `../../photo.heic` cannot leak directory components.
 */
fun imageAttachmentName(raw: String?, outExt: String, fallbackBase: String): String {
    val stem = raw
        ?.substringAfterLast('/')
        ?.substringAfterLast('\\')
        ?.substringBeforeLast('.')
    val maxStemLength = (128 - outExt.length - 1).coerceAtLeast(1)
    val base = sanitizeAttachmentName(stem, fallbackBase)
        .take(maxStemLength)
        .trim()
        .trim('.')
        .ifBlank { fallbackBase }
    return "$base.$outExt"
}
