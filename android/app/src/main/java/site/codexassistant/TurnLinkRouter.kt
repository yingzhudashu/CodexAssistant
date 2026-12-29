package site.codexassistant

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

internal sealed class TurnLinkDestination {
    data class Web(val url: String) : TurnLinkDestination()

    data class Email(val uri: String) : TurnLinkDestination()

    data class Phone(val uri: String) : TurnLinkDestination()

    data class Attachment(val media: MediaAttachment) : TurnLinkDestination()

    object Unsupported : TurnLinkDestination()
}

/** 只把网页交给系统浏览器；文件路径必须命中此回合已中继附件，避免在手机上打开工作站路径。 */
internal fun resolveTurnLink(
    raw: String,
    attachments: List<MediaAttachment>,
): TurnLinkDestination {
    val link = raw.trim()
    if (link.isBlank()) return TurnLinkDestination.Unsupported

    val fileName = fileName(link)
    if (fileName != null) {
        val matches = attachments.filter { it.name.equals(fileName, ignoreCase = true) }
        return matches.singleOrNull()?.let(TurnLinkDestination::Attachment)
            ?: TurnLinkDestination.Unsupported
    }

    val uri =
        runCatching { URI(link.replace(" ", "%20")) }.getOrNull()
            ?: return TurnLinkDestination.Unsupported
    return when (uri.scheme?.lowercase(Locale.ROOT)) {
        "http",
        "https" ->
            if (
                !uri.rawAuthority.isNullOrBlank() &&
                    uri.userInfo == null &&
                    !uri.rawAuthority.contains('@')
            ) {
                TurnLinkDestination.Web(uri.toASCIIString())
            } else {
                TurnLinkDestination.Unsupported
            }
        "mailto" ->
            if (uri.schemeSpecificPart.isNotBlank() && !uri.schemeSpecificPart.contains('\n'))
                TurnLinkDestination.Email(uri.toASCIIString())
            else TurnLinkDestination.Unsupported
        "tel" ->
            if (
                uri.schemeSpecificPart.matches(Regex("^[+0-9(). -]+$")) &&
                    uri.schemeSpecificPart.any(Char::isDigit)
            ) {
                TurnLinkDestination.Phone(uri.toASCIIString())
            } else {
                TurnLinkDestination.Unsupported
            }
        else -> TurnLinkDestination.Unsupported
    }
}

private fun fileName(link: String): String? {
    val windowsPath = Regex("^[a-z]:[\\\\/].+", RegexOption.IGNORE_CASE).matches(link)
    val relativePath =
        link.startsWith("./") ||
            link.startsWith("../") ||
            (link.contains('/') || link.contains('\\')) && !link.contains("://")
    val path =
        when {
            windowsPath || link.startsWith('/') || relativePath -> link
            link.startsWith("file:", ignoreCase = true) -> {
                val uri = runCatching { URI(link) }.getOrNull() ?: return null
                val host = uri.host
                if (!host.isNullOrBlank() && !host.equals("localhost", ignoreCase = true))
                    return null
                uri.path ?: return null
            }
            else -> return null
        }
    val encodedName =
        path.replace('\\', '/').substringAfterLast('/').takeIf { it.isNotBlank() } ?: return null
    return runCatching {
            URLDecoder.decode(encodedName.replace("+", "%2B"), StandardCharsets.UTF_8.name())
        }
        .getOrDefault(encodedName)
}
