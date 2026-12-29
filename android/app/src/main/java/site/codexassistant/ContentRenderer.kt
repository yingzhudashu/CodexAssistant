package site.codexassistant

import android.text.Spannable
import android.text.TextPaint
import android.text.method.LinkMovementMethod
import android.text.style.ClickableSpan
import android.text.style.URLSpan
import android.text.util.Linkify
import android.widget.TextView
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.text.util.LinkifyCompat
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.tables.TableTheme

/**
 * Android 回合阅读器复用成熟的 CommonMark/表格解析器，并用原生 TextView 输出 spans。 不使用
 * WebView、不启用远程图片加载；文本可由系统选择/复制且不会执行 HTML 脚本。
 */
@Composable
internal fun TurnContent(
    text: String,
    modifier: Modifier = Modifier,
    onLinkClick: (String) -> Unit = {},
) {
    val context = LocalContext.current
    val textColor = MaterialTheme.colorScheme.onSurface.toArgb()
    val linkColor = MaterialTheme.colorScheme.primary.toArgb()
    val tableBackground = MaterialTheme.colorScheme.surfaceVariant.toArgb()
    val tableSurface = MaterialTheme.colorScheme.surface.toArgb()
    val tablePaddingPx = (8f * context.resources.displayMetrics.density).toInt()
    val currentOnLinkClick = rememberUpdatedState(onLinkClick)
    val renderer =
        remember(context, textColor, linkColor, tableBackground, tableSurface, tablePaddingPx) {
            Markwon.builder(context)
                .usePlugin(
                    TablePlugin.create(
                        TableTheme.emptyBuilder()
                            .tableBorderColor(textColor)
                            .tableBorderWidth(1)
                            .tableCellPadding(tablePaddingPx)
                            .tableOddRowBackgroundColor(tableBackground)
                            .tableEvenRowBackgroundColor(tableSurface)
                            .tableHeaderRowBackgroundColor(tableBackground)
                            .build()
                    )
                )
                .usePlugin(
                    object : AbstractMarkwonPlugin() {
                        override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
                            // Markdown链接由Markwon的LinkResolver分发到详情页内预览，
                            // 不使用默认的外部Intent处理器，避免离开当前会话。
                            builder.linkResolver { _, link -> currentOnLinkClick.value(link) }
                        }

                        override fun configureTheme(builder: MarkwonTheme.Builder) {
                            builder
                                .linkColor(linkColor)
                                .blockQuoteColor(linkColor)
                                .listItemColor(linkColor)
                                .codeTextColor(textColor)
                                .codeBlockTextColor(textColor)
                                .codeBackgroundColor(tableBackground)
                                .codeBlockBackgroundColor(tableBackground)
                        }
                    }
                )
                .build()
        }
    val content = text.ifBlank { "此回合没有可读文本。" }
    val renderKey = remember(content, renderer) { RenderKey(content, renderer) }

    AndroidView(
        modifier = modifier,
        factory = { viewContext ->
            TextView(viewContext).apply {
                setTextIsSelectable(true)
                textSize = 16f
                includeFontPadding = false
                setLineSpacing(4f * resources.displayMetrics.density, 1.08f)
                setTextColor(textColor)
            }
        },
        update = { view ->
            view.setTextColor(textColor)
            // LazyColumn滚动时可能触发重组；内容未变时跳过Markdown重解析。
            if (view.tag != renderKey) {
                renderer.setMarkdown(view, content)
                // Markwon 只负责生成 URLSpan；TextView 默认没有触摸移动方法，
                // 因而手机上会出现“蓝色但点不开”。补齐裸 URL 后用应用内预览处理，
                // 避免跳到外部浏览器并失去当前详情上下文。
                view.movementMethod = LinkMovementMethod.getInstance()
                view.linksClickable = true
                // LinkifyCompat会清除已有URLSpan；先将Markwon Markdown链接改成应用回调，
                // 再补裸URL，避免把Markdown链接标签变成不可点的普通文字。
                replaceUrlSpans(view, linkColor) { url -> currentOnLinkClick.value(url) }
                LinkifyCompat.addLinks(view, Linkify.WEB_URLS)
                replaceUrlSpans(view, linkColor) { url -> currentOnLinkClick.value(url) }
                view.tag = renderKey
            }
        },
    )
}

private fun replaceUrlSpans(view: TextView, color: Int, onClick: (String) -> Unit) {
    val text = view.text as? Spannable ?: return
    val links = text.getSpans(0, text.length, URLSpan::class.java)
    for (link in links) {
        val start = text.getSpanStart(link)
        val end = text.getSpanEnd(link)
        val flags = text.getSpanFlags(link)
        if (start < 0 || end <= start) continue
        val url = link.url
        text.removeSpan(link)
        text.setSpan(
            object : ClickableSpan() {
                override fun onClick(widget: android.view.View) = onClick(url)

                override fun updateDrawState(drawState: TextPaint) {
                    drawState.color = color
                    drawState.isUnderlineText = true
                }
            },
            start,
            end,
            flags,
        )
    }
}

private data class RenderKey(val content: String, val renderer: Markwon)
