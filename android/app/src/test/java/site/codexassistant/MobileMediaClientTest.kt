package site.codexassistant

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class MobileMediaClientTest {
    @Test
    fun concurrentVisibleAttachmentsCanCreateTheSharedCacheDirectory() {
        val cacheRoot = Files.createTempDirectory("codex-media-cache-test").toFile()
        val start = CountDownLatch(1)
        val workers = Executors.newFixedThreadPool(16)
        try {
            val results =
                (1..48).map {
                    workers.submit<File> {
                        start.await()
                        ensureMediaCacheDirectory(cacheRoot)
                    }
                }
            start.countDown()

            val directories = results.map { it.get(5, TimeUnit.SECONDS) }
            assertEquals(1, directories.map { it.absolutePath }.distinct().size)
            assertEquals(true, directories.all { it.isDirectory })
        } finally {
            workers.shutdownNow()
            cacheRoot.deleteRecursively()
        }
    }

    @Test
    fun downloadsOnlyTheAuthenticatedReferencedAttachmentAndChecksTypeAndLength() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            val bytes = byteArrayOf(0, 1, 2, 3, -1)
            server.enqueue(
                MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(bytes))
            )
            val client =
                MobileMediaClient(
                    { "test-token-value-0123456789" },
                    { server.url("/").toString().trimEnd('/') },
                    OkHttpClient(),
                )
            val media =
                MediaAttachment(
                    "a".repeat(32),
                    "图片.png",
                    "image/png",
                    5,
                    "2026-12-28T12:00:00Z",
                    "ready",
                )

            assertArrayEquals(bytes, client.download(media))
            val request = server.takeRequest()
            assertEquals("GET", request.method)
            assertEquals("/codex-assistant/api/v4/media/${media.id}", request.path)
            assertEquals("Bearer test-token-value-0123456789", request.getHeader("Authorization"))
        } finally {
            server.shutdown()
        }
    }
}
