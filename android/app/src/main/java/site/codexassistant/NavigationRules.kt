package site.codexassistant

/** 设置根页及其二级页共享设置容器，不参与底部主导航。 */
internal val settingsPages =
    setOf(
        "settings",
        "connection",
        "notifications",
        "appearance",
        "about",
    )

internal fun parentPage(page: String): String =
    if (page == "settings" || page == "records") "tasks" else "settings"

internal fun showPrimaryNavigation(
    page: String,
    selectedId: String?,
    keyboardOpen: Boolean,
): Boolean = selectedId == null && page in setOf("tasks", "records", "settings") && !keyboardOpen
