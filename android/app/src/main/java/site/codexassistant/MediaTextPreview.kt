package site.codexassistant

import java.io.File
import java.io.FileInputStream
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val MAX_TEXT_PREVIEW_BYTES = 64 * 1024
private const val MAX_TEXT_PREVIEW_CHARS = 12 * 1024
private const val PREVIEW_TRUNCATED_MESSAGE = "…预览已截断"

private val TEXT_PREVIEW_MIME_TYPES =
    setOf("text/plain", "text/markdown", "text/x-markdown", "text/csv", "application/json")
private val TEXT_PREVIEW_EXTENSIONS = setOf("txt", "md", "csv", "json")

/** 限定预览类型；其余格式继续交给系统应用，不将任意附件当作文本显示。 */
internal fun supportsTextAttachmentPreview(media: MediaAttachment): Boolean {
    val mimeType = media.mimeType.orEmpty().lowercase(Locale.ROOT).substringBefore(';')
    val extension = media.name.substringAfterLast('.', "").lowercase(Locale.ROOT)
    return mimeType in TEXT_PREVIEW_MIME_TYPES || extension in TEXT_PREVIEW_EXTENSIONS
}

/** 只读取本地缓存文件的前64 KiB，避免大文本附件阻塞主线程或撑大界面。 */
internal suspend fun readTextAttachmentPreview(file: File): String? =
    withContext(Dispatchers.IO) {
        val bytes = ByteArray(MAX_TEXT_PREVIEW_BYTES + 1)
        var count = 0
        FileInputStream(file).use { input ->
            while (count < bytes.size) {
                val read = input.read(bytes, count, bytes.size - count)
                if (read <= 0) break
                count += read
            }
        }
        textPreviewFromBytes(bytes.copyOf(count))
    }

/** 纯函数便于覆盖截断、UTF-8和二进制误判；真实文件读取已限制在IO线程。 */
internal fun textPreviewFromBytes(bytes: ByteArray): String? {
    val inspected = bytes.copyOf(minOf(bytes.size, MAX_TEXT_PREVIEW_BYTES))
    if (inspected.any { it == 0.toByte() }) return null

    val decoded = inspected.toString(Charsets.UTF_8)
    val wasTruncated =
        bytes.size > MAX_TEXT_PREVIEW_BYTES || decoded.length > MAX_TEXT_PREVIEW_CHARS
    val preview = decoded.take(MAX_TEXT_PREVIEW_CHARS)
    return if (wasTruncated) "$preview\n\n$PREVIEW_TRUNCATED_MESSAGE" else preview
}
