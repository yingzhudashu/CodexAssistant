package site.codexassistant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaTextPreviewTest {
    @Test
    fun previewsOnlyKnownTextTypes() {
        assertTrue(
            supportsTextAttachmentPreview(MediaAttachment(name = "notes.md", status = "ready"))
        )
        assertTrue(
            supportsTextAttachmentPreview(
                MediaAttachment(
                    name = "payload.dat",
                    mimeType = "application/json",
                    status = "ready",
                )
            )
        )
        assertFalse(
            supportsTextAttachmentPreview(
                MediaAttachment(
                    name = "archive.zip",
                    mimeType = "application/zip",
                    status = "ready",
                )
            )
        )
    }

    @Test
    fun preservesShortTextAndMarksLongPreviewsAsTruncated() {
        assertEquals("hello", textPreviewFromBytes("hello".toByteArray()))

        val longText = ByteArray(64 * 1024 + 1) { 'x'.code.toByte() }
        val preview = textPreviewFromBytes(longText)

        assertTrue(preview.orEmpty().startsWith("x"))
        assertTrue(preview.orEmpty().endsWith("…预览已截断"))
        assertTrue(preview.orEmpty().length < 13 * 1024)
    }

    @Test
    fun doesNotRenderBinaryBytesAsText() {
        assertNull(textPreviewFromBytes(byteArrayOf(0x41, 0x00, 0x42)))
    }
}
