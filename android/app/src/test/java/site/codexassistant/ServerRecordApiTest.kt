package site.codexassistant

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerRecordApiTest {
    @Test
    fun archiveUsesAuthenticatedPagedApiAndDeleteStaysWithinServerScope() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(
                MockResponse()
                    .setBody(
                        """{"protocolVersion":"codex-assistant.v4","records":[],"nextCursor":"41"}"""
                    )
            )
            server.enqueue(
                MockResponse().setBody("""{"accepted":true,"deleted":1,"recoverableForDays":30}""")
            )
            val api =
                ServerRecordApi(
                    { "test-token-value-0123456789" },
                    { server.url("/").toString().trimEnd('/') },
                    OkHttpClient(),
                )

            val page = api.archive("42")
            api.deleteTask("thread:one")

            assertEquals("41", page.nextCursor)
            val archiveRequest = server.takeRequest()
            assertEquals("GET", archiveRequest.method)
            assertEquals(
                "/codex-assistant/api/v4/records/archive?limit=100&beforeId=42",
                archiveRequest.path,
            )
            assertEquals(
                "Bearer test-token-value-0123456789",
                archiveRequest.getHeader("Authorization"),
            )
            val deleteRequest = server.takeRequest()
            assertEquals("DELETE", deleteRequest.method)
            assertEquals("/codex-assistant/api/v4/tasks/thread:one", deleteRequest.path)
            assertTrue(deleteRequest.getHeader("Authorization")!!.startsWith("Bearer "))
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun httpFailuresDoNotPretendServerRecordChangeSucceeded() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(MockResponse().setResponseCode(401).setBody("{}"))
            val api =
                ServerRecordApi(
                    { "test-token-value-0123456789" },
                    { server.url("/").toString().trimEnd('/') },
                    OkHttpClient(),
                )
            val error = runCatching { api.clearTasks() }.exceptionOrNull()
            assertEquals("服务器认证失败，请重新配置连接", error?.message)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun clearArchiveUsesTheServerArchiveEndpointAndParsesTheReceipt() = runBlocking {
        val server = MockWebServer()
        server.start()
        try {
            server.enqueue(MockResponse().setBody("""{"accepted":true,"permanentlyDeleted":3}"""))
            val api =
                ServerRecordApi(
                    { "test-token-value-0123456789" },
                    { server.url("/").toString().trimEnd('/') },
                    OkHttpClient(),
                )

            api.clearArchive()

            val request = server.takeRequest()
            assertEquals("DELETE", request.method)
            assertEquals("/codex-assistant/api/v4/records/archive", request.path)
            assertEquals(
                "Bearer test-token-value-0123456789",
                request.getHeader("Authorization"),
            )
        } finally {
            server.shutdown()
        }
    }
}
