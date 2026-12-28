package site.codexassistant

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaPlayer
import android.net.Uri
import android.widget.MediaController
import android.widget.VideoView
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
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
    var cachedFile by remember(media.id) { mutableStateOf<java.io.File?>(null) }
    var retry by remember(media.id) { mutableIntStateOf(0) }
    // 详情页可能含多个大附件；只在用户点预览后触发网络读取。
    var requested by remember(media.id, media.status) { mutableStateOf(false) }
    val mimeType = media.mimeType.orEmpty()

    fun openWithSystemApp() {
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
                        .setDataAndType(uri, mimeType.ifBlank { "application/octet-stream" })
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
    }

    LaunchedEffect(media.id, media.status, mimeType, retry, requested) {
        if (media.status != "ready" || !requested) return@LaunchedEffect
        loading = true
        error = null
        try {
            if (mimeType.startsWith("image/")) {
                bitmap = vm.downloadMedia(media).let(::decodePreview)
                if (bitmap == null) error = "图片格式或尺寸不适合手机预览，请在工作站查看。"
            } else if (mimeType.startsWith("video/") || mimeType.startsWith("audio/")) {
                cachedFile = vm.saveMedia(media)
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = failure.message ?: "媒体读取失败"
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
            if (media.status == "ready") {
                Text(
                    "按需加载；点击预览或打开后才会读取附件。",
                    style = androidx.compose.material3.MaterialTheme.typography.bodySmall,
                    color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (mimeType.startsWith("image/") && media.status == "ready") {
                when {
                    bitmap != null ->
                        Image(
                            bitmap!!.asImageBitmap(),
                            contentDescription = media.name,
                            modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp),
                            contentScale = ContentScale.Fit,
                        )
                    !requested ->
                        OutlinedButton(onClick = { requested = true }) {
                            Text("加载图片预览")
                        }
                    loading -> CircularProgressIndicator()
                    error != null -> {
                        Text(
                            error!!,
                            color = androidx.compose.material3.MaterialTheme.colorScheme.error,
                        )
                        OutlinedButton(onClick = { retry++ }) { Text("重新加载") }
                        OutlinedButton(onClick = ::openWithSystemApp) { Text("用其他应用打开") }
                    }
                }
            } else if (media.status == "ready" && mimeType.startsWith("video/")) {
                when {
                    cachedFile != null -> VideoPreview(context, cachedFile!!, ::openWithSystemApp)
                    !requested ->
                        OutlinedButton(onClick = { requested = true }) {
                            Text("加载视频预览")
                        }
                    loading -> CircularProgressIndicator()
                    error != null -> {
                        Text(
                            error!!,
                            color = androidx.compose.material3.MaterialTheme.colorScheme.error,
                        )
                        OutlinedButton(onClick = { retry++ }) { Text("重新加载") }
                        OutlinedButton(onClick = ::openWithSystemApp) { Text("用其他应用打开") }
                    }
                }
            } else if (media.status == "ready" && mimeType.startsWith("audio/")) {
                when {
                    cachedFile != null ->
                        AudioPreview(
                            context,
                            FileProvider.getUriForFile(
                                context,
                                "${context.packageName}.media-files",
                                cachedFile!!,
                            ),
                            ::openWithSystemApp,
                        )
                    !requested ->
                        OutlinedButton(onClick = { requested = true }) {
                            Text("加载音频预览")
                        }
                    loading -> CircularProgressIndicator()
                    error != null -> {
                        Text(
                            error!!,
                            color = androidx.compose.material3.MaterialTheme.colorScheme.error,
                        )
                        OutlinedButton(onClick = { retry++ }) { Text("重新加载") }
                        OutlinedButton(onClick = ::openWithSystemApp) { Text("用其他应用打开") }
                    }
                }
            } else if (media.status == "ready") {
                OutlinedButton(
                    onClick = ::openWithSystemApp,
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

@Composable
private fun VideoPreview(
    context: android.content.Context,
    file: java.io.File,
    onOpenWithSystemApp: () -> Unit,
) {
    val uri =
        remember(file) {
            FileProvider.getUriForFile(context, "${context.packageName}.media-files", file)
        }
    val videoView = remember(uri) { mutableStateOf<VideoView?>(null) }
    var error by remember(uri) { mutableStateOf<String?>(null) }
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(uri, lifecycleOwner, videoView.value) {
        val current = videoView.value
        val observer =
            androidx.lifecycle.LifecycleEventObserver { _, event ->
                if (
                    event == androidx.lifecycle.Lifecycle.Event.ON_STOP &&
                        current?.isPlaying == true
                )
                    current.pause()
            }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            current?.stopPlayback()
        }
    }
    AndroidView(
        factory = { viewContext ->
            VideoView(viewContext).apply {
                setMediaController(MediaController(viewContext))
                setOnErrorListener { _, _, _ ->
                    error = "视频格式或编码暂不受此设备支持。"
                    true
                }
                setVideoURI(uri)
                videoView.value = this
            }
        },
        update = {},
        modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp),
    )
    error?.let {
        Text(it, color = androidx.compose.material3.MaterialTheme.colorScheme.error)
        OutlinedButton(onClick = onOpenWithSystemApp) { Text("用其他应用打开") }
    }
}

@Composable
private fun AudioPreview(
    context: android.content.Context,
    uri: Uri,
    onOpenWithSystemApp: () -> Unit,
) {
    val player = remember(uri) { MediaPlayer() }
    var prepared by remember(uri) { mutableStateOf(false) }
    var playing by remember(uri) { mutableStateOf(false) }
    var duration by remember(uri) { mutableIntStateOf(0) }
    var position by remember(uri) { mutableIntStateOf(0) }
    var error by remember(uri) { mutableStateOf<String?>(null) }
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(uri, lifecycleOwner) {
        var disposed = false
        val observer =
            androidx.lifecycle.LifecycleEventObserver { _, event ->
                if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) {
                    runCatching {
                        if (player.isPlaying) {
                            player.pause()
                            playing = false
                        }
                    }
                }
            }
        lifecycleOwner.lifecycle.addObserver(observer)
        try {
            player.setOnPreparedListener {
                if (!disposed) {
                    duration = it.duration.coerceAtLeast(1)
                    prepared = true
                }
            }
            player.setOnCompletionListener {
                if (!disposed) {
                    playing = false
                    position = 0
                }
            }
            player.setOnErrorListener { _, _, _ ->
                if (!disposed) {
                    error = "音频格式或编码暂不受此设备支持。"
                    playing = false
                }
                true
            }
            player.setDataSource(context, uri)
            player.prepareAsync()
        } catch (failure: Exception) {
            error = failure.message ?: "音频无法读取。"
        }
        onDispose {
            disposed = true
            lifecycleOwner.lifecycle.removeObserver(observer)
            runCatching { player.release() }
        }
    }
    LaunchedEffect(playing, prepared) {
        while (playing && prepared) {
            position = runCatching { player.currentPosition }.getOrDefault(position)
            kotlinx.coroutines.delay(250)
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        error?.let {
            Text(it, color = androidx.compose.material3.MaterialTheme.colorScheme.error)
            OutlinedButton(onClick = onOpenWithSystemApp) { Text("用其他应用打开") }
        }
        androidx.compose.material3.Slider(
            value = position.toFloat(),
            onValueChange = {
                val target = it.toInt().coerceIn(0, duration.coerceAtLeast(1))
                runCatching { player.seekTo(target) }
                position = target
            },
            valueRange = 0f..duration.toFloat().coerceAtLeast(1f),
            enabled = prepared && error == null,
        )
        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            OutlinedButton(
                onClick = {
                    if (prepared && error == null) {
                        runCatching {
                            if (playing) player.pause() else player.start()
                            playing = !playing
                        }
                            .onFailure {
                                error = "音频播放失败，请重新读取附件。"
                                playing = false
                            }
                    }
                },
                enabled = prepared && error == null,
            ) {
                Text(if (playing) "暂停" else "播放")
            }
            Text(
                "${formatDuration(position)} / ${formatDuration(duration)}",
                style = androidx.compose.material3.MaterialTheme.typography.bodySmall,
                color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun formatDuration(milliseconds: Int): String {
    val seconds = (milliseconds / 1000).coerceAtLeast(0)
    return "%d:%02d".format(seconds / 60, seconds % 60)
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
