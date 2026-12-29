package site.codexassistant

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TurnMediaTest {
    @Test
    fun projectsReadyAndUnavailableAttachmentsOnlyFromTheirOwningTurn() {
        val first =
            Json.parseToJsonElement(
                """{"mobileMedia":[{"id":"${"a".repeat(32)}","name":"image.png","mimeType":"image/png","byteLength":12,"expiresAt":"2026-12-28T12:00:00.000Z","status":"ready"},{"name":"unknown.bin","status":"unavailable","reason":"transfer_failed","errorCode":"relay_unavailable"}]}"""
            )
        val second = Json.parseToJsonElement("""{"items":[],"mobileMedia":[]}""")

        val firstMedia = mediaForTurn(first)
        val secondMedia = mediaForTurn(second)

        assertEquals(2, firstMedia.size)
        assertEquals("image.png", firstMedia[0].name)
        assertEquals("ready", firstMedia[0].status)
        assertEquals(12L, firstMedia[0].byteLength)
        assertEquals("unavailable", firstMedia[1].status)
        assertEquals("transfer_failed", firstMedia[1].reason)
        assertEquals("relay_unavailable", firstMedia[1].errorCode)
        assertTrue(secondMedia.isEmpty())
        assertNull(firstMedia[1].id)
        assertTrue(mediaKey(firstMedia[0]).startsWith("id:"))
    }
}
