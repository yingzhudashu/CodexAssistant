package site.codexassistant

import android.graphics.Bitmap
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.net.URI
import kotlinx.coroutines.delay

/** 只允许显式点击后的 HTTP(S) 页面；禁止脚本、文件、内容 URI 和带凭据的地址。 */
internal fun normalizeInAppLink(raw: String): String? {
    val uri = runCatching { URI(raw.trim()) }.getOrNull() ?: return null
    if (
        uri.scheme?.lowercase() !in setOf("http", "https") ||
            uri.host.isNullOrBlank() ||
            uri.userInfo != null
    ) {
        return null
    }
    return uri.toASCIIString()
}

@Composable
internal fun InAppLinkPreview(url: String, onDismiss: () -> Unit) {
    val safeUrl = remember(url) { normalizeInAppLink(url) }
    var loading by remember(safeUrl) { mutableStateOf(safeUrl != null) }
    var loadError by remember(safeUrl) { mutableStateOf<String?>(null) }
    var progress by remember(safeUrl) { mutableIntStateOf(0) }
    var retry by remember(safeUrl) { mutableIntStateOf(0) }
    var webView by remember(safeUrl) { mutableStateOf<WebView?>(null) }

    LaunchedEffect(safeUrl, retry) {
        if (safeUrl == null) return@LaunchedEffect
        loading = true
        loadError = null
        delay(15_000)
        if (loading) {
            loading = false
            loadError = "网页加载超时。请检查网络，或刷新链接后重试。"
            webView?.stopLoading()
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier.fillMaxSize().padding(12.dp),
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                Modifier.fillMaxSize().padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        safeUrl?.let { runCatching { URI(it).host }.getOrNull() } ?: "无法预览链接",
                        style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                    )
                    TextButton(onClick = onDismiss) { Text("关闭") }
                }
                if (safeUrl == null) {
                    Text("仅支持有效的 HTTP(S) 网页链接。")
                } else {
                    if (loading)
                        LinearProgressIndicator(
                            progress = { progress / 100f },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    loadError?.let { message ->
                        Text(message, color = MaterialTheme.colorScheme.error)
                        OutlinedButton(
                            onClick = {
                                loadError = null
                                loading = true
                                progress = 0
                                retry++
                            }
                        ) {
                            Text("重新加载")
                        }
                    }
                    AndroidView(
                        modifier = Modifier.weight(1f).fillMaxWidth(),
                        factory = { context ->
                            WebView(context).apply {
                                settings.apply {
                                    javaScriptEnabled = false
                                    domStorageEnabled = false
                                    allowFileAccess = false
                                    allowContentAccess = false
                                    javaScriptCanOpenWindowsAutomatically = false
                                    setSupportMultipleWindows(false)
                                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                                    safeBrowsingEnabled = true
                                }
                                webViewClient =
                                    object : WebViewClient() {
                                        override fun onPageStarted(
                                            view: WebView,
                                            url: String?,
                                            favicon: Bitmap?,
                                        ) {
                                            loading = true
                                            loadError = null
                                        }

                                        override fun onPageFinished(view: WebView, url: String?) {
                                            loading = false
                                            progress = 100
                                        }

                                        override fun shouldOverrideUrlLoading(
                                            view: WebView,
                                            request: WebResourceRequest,
                                        ): Boolean =
                                            normalizeInAppLink(request.url.toString()) == null

                                        override fun onReceivedError(
                                            view: WebView,
                                            request: WebResourceRequest,
                                            failure: android.webkit.WebResourceError,
                                        ) {
                                            if (request.isForMainFrame) {
                                                loading = false
                                                loadError = "网页无法加载。请检查网络或链接是否有效。"
                                            }
                                        }

                                        override fun onReceivedHttpError(
                                            view: WebView,
                                            request: WebResourceRequest,
                                            response: android.webkit.WebResourceResponse,
                                        ) {
                                            if (request.isForMainFrame) {
                                                loading = false
                                                loadError = "网页返回 HTTP ${response.statusCode}。"
                                            }
                                        }

                                        override fun onReceivedSslError(
                                            view: WebView,
                                            handler: SslErrorHandler,
                                            error: SslError,
                                        ) {
                                            handler.cancel()
                                            loading = false
                                            view.stopLoading()
                                            loadError = "网页证书校验失败，已停止加载。"
                                        }
                                    }
                                webChromeClient =
                                    object : WebChromeClient() {
                                        override fun onProgressChanged(
                                            view: WebView,
                                            newProgress: Int,
                                        ) {
                                            progress = newProgress.coerceIn(0, 100)
                                        }
                                    }
                                webView = this
                            }
                        },
                        update = { view ->
                            val loadKey = "$safeUrl#$retry"
                            if (view.tag != loadKey) {
                                view.tag = loadKey
                                view.loadUrl(safeUrl)
                            }
                        },
                    )
                    DisposableEffect(webView) {
                        onDispose {
                            webView?.apply {
                                stopLoading()
                                webViewClient = WebViewClient()
                                destroy()
                            }
                        }
                    }
                }
            }
        }
    }
}
