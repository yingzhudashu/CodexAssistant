package site.codexassistant

import android.content.Context
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request

internal class MobileMediaClient(
    private val token: () -> String?,
    private val baseUrl: () -> String,
    private val client: OkHttpClient =
        OkHttpClient.Builder().callTimeout(30, java.util.concurrent.TimeUnit.SECONDS).build(),
) {
    constructor(credentials: CredentialStore) : this(credentials::token, credentials::serverBaseUrl)

    suspend fun download(media: MediaAttachment): ByteArray =
        withContext(Dispatchers.IO) {
            require(media.status == "ready" && media.id?.matches(Regex("^[a-f0-9]{32}$")) == true) {
                "此附件目前无法在手机打开"
            }
            val accessToken = token() ?: error("请先配置服务连接")
            val base = baseUrl().trimEnd('/')
            val request =
                Request.Builder()
                    .url("$base/codex-assistant/api/v4/media/${media.id}")
                    .header("Authorization", "Bearer $accessToken")
                    .get()
                    .build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful)
                    error(
                        if (response.code == 404) "媒体缓存已过期，请重新读取回合摘要"
                        else "下载附件失败（HTTP ${response.code}）"
                    )
                val type =
                    response.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
                require(type == media.mimeType?.lowercase()) { "附件类型与记录不一致" }
                val body = response.body ?: error("附件内容为空")
                val output =
                    ByteArrayOutputStream(
                        minOf(body.contentLength().toInt().coerceAtLeast(0), 8 * 1024 * 1024)
                    )
                body.byteStream().use { input ->
                    val buffer = ByteArray(16 * 1024)
                    var total = 0
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        require(total <= 8 * 1024 * 1024) { "附件超过手机显示上限" }
                        output.write(buffer, 0, count)
                    }
                }
                val bytes = output.toByteArray()
                require(bytes.isNotEmpty() && bytes.size.toLong() == media.byteLength) {
                    "附件长度校验失败"
                }
                bytes
            }
        }

    suspend fun saveToCache(context: Context, media: MediaAttachment): File =
        withContext(Dispatchers.IO) {
            val id = media.id ?: error("媒体引用无效")
            val directory = ensureMediaCacheDirectory(context.applicationContext.cacheDir)
            val target = File(directory, id)
            // 同一个媒体引用在滚动、重组或重新进入详情页时复用已校验的本地文件，
            // 避免重复占用带宽和解码资源；长度不匹配才会重新下载。
            if (target.isFile && media.byteLength != null && target.length() == media.byteLength)
                return@withContext target
            val bytes = download(media)
            FileOutputStream(target).use { stream ->
                stream.write(bytes)
                stream.fd.sync()
            }
            target
        }
}

/** 并发附件卡片可能同时创建目录；mkdirs()返回false也可能表示另一协程刚刚创建成功。 */
internal fun ensureMediaCacheDirectory(cacheDir: File): File {
    val directory = File(cacheDir, "media")
    check(directory.isDirectory || directory.mkdirs() || directory.isDirectory) {
        "无法创建手机媒体缓存"
    }
    return directory
}
