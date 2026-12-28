package site.codexassistant

import android.widget.TextView
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.tables.TableTheme

/**
 * Android 回合阅读器复用成熟的 CommonMark/表格解析器，并用原生 TextView 输出 spans。 不使用
 * WebView、不启用远程图片加载；文本可由系统选择/复制且不会执行 HTML 脚本。
 */
@Composable
internal fun TurnContent(text: String, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val textColor = MaterialTheme.colorScheme.onSurface.toArgb()
    val linkColor = MaterialTheme.colorScheme.primary.toArgb()
    val tableBackground = MaterialTheme.colorScheme.surfaceVariant.toArgb()
    val tableSurface = MaterialTheme.colorScheme.surface.toArgb()
    val tablePaddingPx = (8f * context.resources.displayMetrics.density).toInt()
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
                view.tag = renderKey
            }
        },
    )
}

private data class RenderKey(val content: String, val renderer: Markwon)
