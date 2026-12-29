package site.codexassistant

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class InAppLinkPreviewTest {
    @Test
    fun allowsOnlyCredentialFreeHttpLinks() {
        assertEquals("https://example.com/path", normalizeInAppLink(" https://example.com/path "))
        assertNull(normalizeInAppLink("javascript:alert(1)"))
        assertNull(normalizeInAppLink("file:///sdcard/private.txt"))
        assertNull(normalizeInAppLink("https://user:secret@example.com/"))
    }
}
