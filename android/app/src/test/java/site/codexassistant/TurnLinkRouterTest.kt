package site.codexassistant

import org.junit.Assert.assertEquals
import org.junit.Test

class TurnLinkRouterTest {
    @Test
    fun sendsOnlySafeWebLinksToTheSystemBrowser() {
        assertEquals(
            TurnLinkDestination.Web("https://example.com/docs?a=1"),
            resolveTurnLink("https://example.com/docs?a=1", emptyList()),
        )
        assertEquals(
            TurnLinkDestination.Unsupported,
            resolveTurnLink("javascript:alert(1)", emptyList()),
        )
        assertEquals(
            TurnLinkDestination.Unsupported,
            resolveTurnLink("https://user:password@example.com/", emptyList()),
        )
    }

    @Test
    fun routesFilePathsToTheMatchingProjectedAttachmentOnly() {
        val attachment =
            MediaAttachment(
                id = "a".repeat(32),
                name = "参考图.jpg",
                mimeType = "image/jpeg",
                byteLength = 12,
                status = "ready",
            )

        assertEquals(
            TurnLinkDestination.Attachment(attachment),
            resolveTurnLink(
                "C:/Users/example/Temp/%E5%8F%82%E8%80%83%E5%9B%BE.jpg",
                listOf(attachment),
            ),
        )
        assertEquals(
            TurnLinkDestination.Attachment(attachment),
            resolveTurnLink(
                "file:///C:/Users/example/Temp/%E5%8F%82%E8%80%83%E5%9B%BE.jpg",
                listOf(attachment),
            ),
        )
        assertEquals(
            TurnLinkDestination.Unsupported,
            resolveTurnLink("C:/Users/example/Temp/private.txt", listOf(attachment)),
        )
    }

    @Test
    fun routesMailAndPhoneLinksToTheirNativeHandlers() {
        assertEquals(
            TurnLinkDestination.Email("mailto:help@example.com"),
            resolveTurnLink("mailto:help@example.com", emptyList()),
        )
        assertEquals(
            TurnLinkDestination.Phone("tel:+15551234567"),
            resolveTurnLink("tel:+15551234567", emptyList()),
        )
        assertEquals(
            TurnLinkDestination.Unsupported,
            resolveTurnLink("tel:123;evil", emptyList()),
        )
    }
}
