package site.codexassistant

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun MediaAttachmentCard(vm: CodexViewModel, media: MediaAttachment) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var bitmap by remember(media.id) { mutableStateOf<Bitmap?>(null) }
    var loading by remember(media.id) { mutableStateOf(false) }
    var error by remember(media.id) { mutableStateOf<String?>(null) }
    val mimeType = media.mimeType.orEmpty()

    LaunchedEffect(media.id, media.status) {
        if (media.status != "ready" || !mimeType.startsWith("image/")) return@LaunchedEffect
        loading = true
        error = null
        try {
            bitmap = vm.downloadMedia(media).let(::decodePreview)
            if (bitmap == null) error = "图片格式或尺寸不适合手机预览，请在工作站查看。"
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: "图片读取失败"
        } finally {
            loading = false
        }
    }

    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(
            Modifier.fillMaxWidth().padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(media.name, style = androidx.compose.material3.MaterialTheme.typography.titleSmall)
            Text(
                when (media.status) {
                    "ready" -> "${mimeType.ifBlank { "附件" }} · ${formatBytes(media.byteLength)}"
                    else -> unavailableReason(media.reason)
                },
                style = androidx.compose.material3.MaterialTheme.typography.bodySmall,
                color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (mimeType.startsWith("image/") && media.status == "ready") {
                when {
                    bitmap != null ->
                        Image(
                            bitmap!!.asImageBitmap(),
                            contentDescription = media.name,
                            modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp),
                            contentScale = ContentScale.Fit,
                        )
                    loading -> CircularProgressIndicator()
                    error != null ->
                        Text(
                            error!!,
                            color = androidx.compose.material3.MaterialTheme.colorScheme.error,
                        )
                }
            } else if (media.status == "ready") {
                OutlinedButton(
                    onClick = {
                        scope.launch {
                            error = null
                            loading = true
                            try {
                                val file = vm.saveMedia(media)
                                val uri =
                                    FileProvider.getUriForFile(
                                        context,
                                        "${context.packageName}.media-files",
                                        file,
                                    )
                                val intent =
                                    Intent(Intent.ACTION_VIEW)
                                        .setDataAndType(
                                            uri,
                                            mimeType.ifBlank { "application/octet-stream" },
                                        )
                                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                context.startActivity(Intent.createChooser(intent, "打开附件"))
                            } catch (failure: ActivityNotFoundException) {
                                error = "手机没有可以打开此类附件的应用。"
                            } catch (failure: Exception) {
                                error = failure.message ?: "附件下载失败"
                            } finally {
                                loading = false
                            }
                        }
                    },
                    enabled = !loading,
                ) {
                    Text(if (loading) "正在下载…" else "打开附件")
                }
                error?.let {
                    Text(it, color = androidx.compose.material3.MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

private fun decodePreview(bytes: ByteArray): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (
        bounds.outWidth <= 0 ||
            bounds.outHeight <= 0 ||
            bounds.outWidth.toLong() * bounds.outHeight > 80_000_000L
    )
        return null
    var sampleSize = 1
    while (
        bounds.outWidth / sampleSize > 2048 || bounds.outHeight / sampleSize > 2048
    ) sampleSize *= 2
    return BitmapFactory.decodeByteArray(
        bytes,
        0,
        bytes.size,
        BitmapFactory.Options().apply { inSampleSize = sampleSize },
    )
}

private fun formatBytes(value: Long?): String {
    if (value == null || value < 0) return "大小未知"
    return if (value < 1024) "$value B" else "${"%.1f".format(value / 1024.0)} KiB"
}

private fun unavailableReason(reason: String?): String =
    when (reason) {
        "too_large" -> "文件过大，请在工作站查看。"
        "source_missing" -> "工作站无法读取附件，请在工作站查看。"
        "transfer_failed" -> "附件暂时未能传输，请重新读取回合摘要。"
        else -> "此附件格式暂不支持手机预览，请在工作站查看。"
    }
