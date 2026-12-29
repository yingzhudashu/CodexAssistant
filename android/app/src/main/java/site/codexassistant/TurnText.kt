package site.codexassistant

import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

/** 删除 Codex 复制/粘贴包装中与已识别附件重复的本机路径，不改写用户正文。 */
internal fun stripAttachmentEnvelope(text: String, attachmentNames: List<String>): String {
    val names = attachmentNames.map { it.lowercase(Locale.ROOT) }.toSet()
    val lines = text.split('\n')
    val hidden = mutableSetOf<Int>()
    val header =
        Regex("""^\s{0,3}#{1,6}\s+files mentioned by the user:\s*$""", RegexOption.IGNORE_CASE)
    val attachmentLine =
        Regex(
            """^\s{0,3}#{1,6}\s+(.+?):\s*((?:[a-z]:[\\/]|file://|/).+?)\s*$""",
            RegexOption.IGNORE_CASE,
        )
    val imageFlag = Regex("""^\s*image attachment:\s*true\s*$""", RegexOption.IGNORE_CASE)
    var matched = false

    lines.forEachIndexed { index, line ->
        val match = attachmentLine.matchEntire(line) ?: return@forEachIndexed
        val pathName =
            match.groupValues[2]
                .replace('\\', '/')
                .substringAfterLast('/')
                .let {
                    runCatching { URLDecoder.decode(it, StandardCharsets.UTF_8.name()) }
                        .getOrDefault(it)
                }
                .lowercase(Locale.ROOT)
        val imageFlagIndex =
            (index + 1 until minOf(lines.size, index + 4)).firstOrNull { next ->
                imageFlag.matches(lines[next])
            }
        if (pathName !in names && imageFlagIndex == null) return@forEachIndexed

        matched = true
        hidden += index
        imageFlagIndex?.let { hidden += it }
        for (prior in (index - 1).downTo(maxOf(0, index - 4))) {
            if (header.matches(lines[prior])) {
                hidden += prior
                break
            }
        }
        for (next in (index + 1) until minOf(lines.size, index + 5)) {
            if (imageFlag.matches(lines[next])) {
                hidden += next
                break
            }
            if (lines[next].isNotBlank()) break
        }
    }
    if (!matched) return text
    return lines
        .filterIndexed { index, _ -> index !in hidden }
        .joinToString("\n")
        .replace(Regex("\n{3,}"), "\n\n")
        .trim()
}
