package site.codexassistant

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

@Serializable
private data class RestoreRecordResponse(val accepted: Boolean, val task: TaskSnapshot)

/** 服务端回收站是单独的Bearer API；失败不会改变手机本地记录。 */
internal class ServerRecordApi(
    private val token: () -> String?,
    private val baseUrl: () -> String,
    private val client: OkHttpClient =
        OkHttpClient.Builder().callTimeout(20, java.util.concurrent.TimeUnit.SECONDS).build(),
) {
    constructor(credentials: CredentialStore) : this(credentials::token, credentials::serverBaseUrl)

    private val prefix = "/codex-assistant/api/v4"

    suspend fun archive(beforeId: String? = null): ServerArchivePage {
        require(beforeId == null || beforeId.matches(Regex("^[1-9][0-9]{0,14}$")))
        val query = buildString {
            append("/records/archive?limit=100")
            if (beforeId != null) append("&beforeId=").append(beforeId)
        }
        return request("GET", query) { wireJson.decodeFromString(it) }
    }

    suspend fun deleteTask(taskId: String): Int {
        require(taskId.matches(Regex("^[A-Za-z0-9._:-]{1,200}$")))
        val receipt =
            request("DELETE", "/tasks/$taskId") {
                wireJson.decodeFromString<RecordDeleteReceipt>(it)
            }
        check(receipt.accepted) { "服务器未确认删除" }
        return receipt.deleted
    }

    suspend fun clearTasks(): Int {
        val receipt =
            request("DELETE", "/tasks") {
                wireJson.decodeFromString<RecordDeleteReceipt>(it)
            }
        check(receipt.accepted) { "服务器未确认清空" }
        return receipt.deleted
    }

    suspend fun restore(archiveId: Long): TaskSnapshot {
        require(archiveId > 0)
        val response =
            request("POST", "/records/archive/$archiveId/restore") {
                wireJson.decodeFromString<RestoreRecordResponse>(it)
            }
        check(response.accepted) { "服务器未确认恢复" }
        return response.task
    }

    suspend fun clearArchive(): Int {
        val receipt =
            request("DELETE", "/records/archive") {
                wireJson.decodeFromString<RecordArchiveClearReceipt>(it)
            }
        check(receipt.accepted) { "服务器未确认清空回收站" }
        return receipt.permanentlyDeleted
    }

    private suspend fun <T> request(method: String, path: String, decode: (String) -> T): T =
        withContext(Dispatchers.IO) {
            val accessToken = token() ?: error("请先配置服务连接")
            val base = baseUrl().trimEnd('/')
            require(
                base.startsWith("https://") ||
                    base.startsWith("http://127.0.0.1") ||
                    base.startsWith("http://localhost")
            ) {
                "服务地址无效，请重新配置连接"
            }
            val body = if (method == "POST") ByteArray(0).toRequestBody(null) else null
            val request =
                Request.Builder()
                    .url(base + prefix + path)
                    .header("Authorization", "Bearer $accessToken")
                    .header("Accept", "application/json")
                    .method(method, body)
                    .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful)
                    error(
                        when (response.code) {
                            401,
                            403 -> "服务器认证失败，请重新配置连接"
                            404 -> "记录已不存在或已超过恢复期限"
                            else -> "服务器记录操作失败（HTTP ${response.code}）"
                        }
                    )
                val text = response.body?.string() ?: error("服务器返回空响应")
                decode(text)
            }
        }
}

@Serializable
private data class RecordDeleteReceipt(
    val accepted: Boolean,
    val deleted: Int,
    val recoverableForDays: Int,
)

@Serializable
private data class RecordArchiveClearReceipt(val accepted: Boolean, val permanentlyDeleted: Int)
