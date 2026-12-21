package com.qybaihe.botark

import com.qybaihe.botark.model.AttachmentTooLargeException
import com.qybaihe.botark.model.imageAttachmentName
import com.qybaihe.botark.model.normalizeAttachmentMime
import com.qybaihe.botark.model.readBytesCapped
import com.qybaihe.botark.model.sanitizeAttachmentName
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream

class AttachmentEncodingTest {

    /** Stream that records how many bytes were actually pulled from it. */
    private class CountingStream(private val size: Long) : InputStream() {
        var consumed = 0L
            private set

        override fun read(): Int = if (consumed >= size) -1 else {
            consumed++
            0x61
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (consumed >= size) return -1
            val n = minOf(len.toLong(), size - consumed).toInt()
            b.fill(0x61.toByte(), off, off + n)
            consumed += n
            return n
        }
    }

    @Test
    fun readBytesCappedReturnsContentAtOrBelowCap() {
        val data = ByteArray(1024) { it.toByte() }
        assertArrayEquals(data, readBytesCapped(ByteArrayInputStream(data), 1024))
        assertArrayEquals(data, readBytesCapped(ByteArrayInputStream(data), 4096))
        assertArrayEquals(ByteArray(0), readBytesCapped(ByteArrayInputStream(ByteArray(0)), 8))
    }

    @Test
    fun readBytesCappedAbortsWithoutDrainingOversizedStream() {
        val cap = 8L * 1024L * 1024L
        val stream = CountingStream(cap * 16)
        val error = assertThrows(AttachmentTooLargeException::class.java) {
            readBytesCapped(stream, cap)
        }
        assertEquals(cap, error.maxBytes)
        // Aborted as soon as the cap was exceeded instead of reading all 128MB.
        assertTrue("consumed=${stream.consumed}", stream.consumed <= cap + 1)
    }

    @Test
    fun normalizeAttachmentMimeAcceptsConcreteTypes() {
        assertEquals("application/pdf", normalizeAttachmentMime("application/pdf"))
        assertEquals("text/plain", normalizeAttachmentMime(" Text/Plain ; charset=utf-8"))
        assertEquals("image/svg+xml", normalizeAttachmentMime("image/svg+xml"))
    }

    @Test
    fun normalizeAttachmentMimeRejectsWildcardsAndMalformed() {
        assertNull(normalizeAttachmentMime(null))
        assertNull(normalizeAttachmentMime(""))
        assertNull(normalizeAttachmentMime("*/*"))
        assertNull(normalizeAttachmentMime("application/*"))
        assertNull(normalizeAttachmentMime("not-a-mime"))
        assertNull(normalizeAttachmentMime("text/plain\r\nInjected: 1"))
    }

    @Test
    fun sanitizeAttachmentNameStripsPathsAndControls() {
        assertEquals("report.pdf", sanitizeAttachmentName("../../report.pdf", "fallback"))
        assertEquals("report.pdf", sanitizeAttachmentName("C:\\Users\\x\\report.pdf", "fallback"))
        assertEquals("ab.txt", sanitizeAttachmentName("a\u0000b.txt", "fallback"))
        assertEquals("fallback", sanitizeAttachmentName("   ", "fallback"))
        assertEquals("fallback", sanitizeAttachmentName(null, "fallback"))
        assertEquals(128, sanitizeAttachmentName("x".repeat(300), "fallback").length)
    }

    @Test
    fun imageAttachmentNameSanitizesStemAndAppliesEncodedExtension() {
        assertEquals("vacation.jpg", imageAttachmentName("vacation.heic", "jpg", "photo_1"))
        assertEquals("evil.jpg", imageAttachmentName("../../evil.png", "jpg", "photo_1"))
        assertEquals("secret.jpg", imageAttachmentName("..\\..\\secret.webp", "jpg", "photo_1"))
        assertEquals("ab.png", imageAttachmentName("a\u0000b.png", "png", "photo_1"))
        assertEquals("photo_1.jpg", imageAttachmentName("../../.", "jpg", "photo_1"))
        assertEquals("photo_1.jpg", imageAttachmentName("..", "jpg", "photo_1"))
        assertEquals("photo_1.jpg", imageAttachmentName("   .png", "jpg", "photo_1"))
        assertEquals("photo_1.jpg", imageAttachmentName(null, "jpg", "photo_1"))
        val longName = imageAttachmentName("x".repeat(300) + ".webp", "jpg", "photo_1")
        assertEquals(128, longName.length)
        assertTrue(longName.endsWith(".jpg"))
    }
}
