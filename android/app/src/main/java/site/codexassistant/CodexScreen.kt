@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package site.codexassistant

import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private val CodexLight =
    lightColorScheme(
        primary = Color(0xFF2457A6),
        onPrimary = Color.White,
        primaryContainer = Color(0xFFE6F0FF),
        background = Color(0xFFF3F6FB),
        surface = Color.White,
        onSurface = Color(0xFF17212B),
        onSurfaceVariant = Color(0xFF52616E),
        outline = Color(0xFF7B8A98),
    )
private val CodexDark =
    darkColorScheme(
        primary = Color(0xFF9AC3FF),
        onPrimary = Color(0xFF102A4C),
        primaryContainer = Color(0xFF293E54),
        background = Color(0xFF111820),
        surface = Color(0xFF1B2632),
        onSurface = Color(0xFFF1F5F9),
        onSurfaceVariant = Color(0xFFBCC8D5),
        outline = Color(0xFF65768A),
    )
internal var appearance by mutableStateOf("system")

@Composable
fun CodexTheme(content: @Composable () -> Unit) {
    val prefs = LocalContext.current.getSharedPreferences("codex_appearance", 0)
    LaunchedEffect(Unit) { appearance = prefs.getString("theme", "system") ?: "system" }
    val dark = appearance == "dark" || (appearance == "system" && isSystemInDarkTheme())
    val colors = if (dark) CodexDark else CodexLight
    val activity = LocalActivity.current as ComponentActivity
    SideEffect {
        val background = colors.background.toArgb()
        val bars =
            if (dark) SystemBarStyle.dark(background)
            else SystemBarStyle.light(background, background)
        activity.enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
    }
    MaterialTheme(
        colorScheme = colors,
        shapes =
            Shapes(
                small = RoundedCornerShape(8.dp),
                medium = RoundedCornerShape(12.dp),
                large = RoundedCornerShape(20.dp),
            ),
    ) {
        Surface(Modifier.fillMaxSize(), color = colors.background, content = content)
    }
}

@Composable
fun CodexScreen(credentials: CredentialStore) {
    val context = LocalContext.current
    var configurationEpoch by rememberSaveable { mutableLongStateOf(0) }
    val workspaceState = key(configurationEpoch) { rememberSaveableStateHolder() }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    var configured by remember { mutableStateOf(credentials.token() != null) }
    var editing by rememberSaveable { mutableStateOf(false) }
    var token by remember { mutableStateOf("") }
    var url by rememberSaveable { mutableStateOf(credentials.serverBaseUrl()) }
    var error by remember { mutableStateOf<String?>(null) }
    var discard by remember { mutableStateOf(false) }
    fun cancel() {
        if (token.isNotEmpty() || url != credentials.serverBaseUrl()) discard = true
        else editing = false
    }
    if (configured && editing && !keyboardOpen) BackHandler { cancel() }
    if (!configured || editing) {
        var reveal by remember { mutableStateOf(false) }
        Surface(Modifier.fillMaxSize()) {
            Box(
                Modifier.safeDrawingPadding().imePadding(),
                contentAlignment = Alignment.TopCenter,
            ) {
                Column(
                    Modifier.widthIn(max = 480.dp)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text("CodexAssistant", style = MaterialTheme.typography.headlineMedium)
                    Text(
                        if (configured) "编辑连接" else "首次连接",
                        style = MaterialTheme.typography.titleLarge,
                    )
                    Text("查看工作站任务进度、回合摘要，继续发送消息。")
                    OutlinedTextField(
                        url,
                        {
                            url = it
                            error = null
                        },
                        Modifier.fillMaxWidth(),
                        label = { Text("服务地址") },
                        singleLine = true,
                        supportingText = { Text("HTTPS 根地址；本机调试支持回环 HTTP") },
                    )
                    OutlinedTextField(
                        token,
                        {
                            token = it
                            error = null
                        },
                        Modifier.fillMaxWidth(),
                        label = { Text("访问 Token") },
                        singleLine = true,
                        visualTransformation =
                            if (reveal) VisualTransformation.None
                            else PasswordVisualTransformation(),
                        trailingIcon = {
                            TextButton({ reveal = !reveal }, enabled = token.isNotEmpty()) {
                                Text(if (reveal) "隐藏" else "显示")
                            }
                        },
                        supportingText = { Text("16–4096 字符，已有令牌不会回填") },
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                    Button(
                        {
                            try {
                                credentials.saveConnection(url, token)
                                configured = true
                                editing = false
                                token = ""
                                configurationEpoch++
                                (context.applicationContext as CodexAssistantApplication)
                                    .sync
                                    .restart()
                                (context.applicationContext as CodexAssistantApplication)
                                    .sync
                                    .ensureForegroundService()
                            } catch (e: Exception) {
                                error = e.message ?: "无法保存连接"
                            }
                        },
                        enabled = token.length in 16..4096,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text("保存并连接")
                    }
                    if (configured) TextButton({ cancel() }) { Text("取消") }
                }
            }
        }
    } else {
        val vm: CodexViewModel =
            viewModel(
                factory =
                    CodexViewModelFactory(context.applicationContext as CodexAssistantApplication)
            )
        val state by vm.state.collectAsState()
        workspaceState.SaveableStateProvider("workspace") {
            TaskHome(vm, state, credentials) {
                url = credentials.serverBaseUrl()
                token = ""
                editing = true
            }
        }
    }
    if (discard)
        AlertDialog(
            onDismissRequest = { discard = false },
            title = { Text("放弃未保存内容？") },
            text = { Text("本次连接修改会被丢弃。") },
            confirmButton = {
                TextButton({
                    discard = false
                    editing = false
                    token = ""
                    url = credentials.serverBaseUrl()
                }) {
                    Text("放弃修改")
                }
            },
            dismissButton = { TextButton({ discard = false }) { Text("继续编辑") } },
        )
}

internal fun openDownload(context: android.content.Context, url: String?) {
    if (url?.startsWith("https://", true) == true)
        context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)))
}

@Composable
private fun NavIcon(page: String) {
    Canvas(Modifier.size(20.dp)) {
        val c = Color(0xFF7B8A98)
        if (page == "settings")
            drawCircle(c, style = androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx()))
        else if (page == "records") {
            drawRoundRect(
                c,
                topLeft = androidx.compose.ui.geometry.Offset(3.dp.toPx(), 3.dp.toPx()),
                size = androidx.compose.ui.geometry.Size(14.dp.toPx(), 14.dp.toPx()),
                style = androidx.compose.ui.graphics.drawscope.Stroke(2.dp.toPx()),
            )
            for (i in 0..1) drawLine(
                c,
                androidx.compose.ui.geometry.Offset(6.dp.toPx(), (8 + i * 4).dp.toPx()),
                androidx.compose.ui.geometry.Offset(14.dp.toPx(), (8 + i * 4).dp.toPx()),
                1.5.dp.toPx(),
            )
        } else
            for (i in 0..2) drawLine(
                c,
                androidx.compose.ui.geometry.Offset(2.dp.toPx(), (4 + i * 6).dp.toPx()),
                androidx.compose.ui.geometry.Offset(18.dp.toPx(), (4 + i * 6).dp.toPx()),
                2.dp.toPx(),
            )
    }
}

@Composable
private fun TaskHome(
    vm: CodexViewModel,
    state: TaskState,
    credentials: CredentialStore,
    onEditConnection: () -> Unit,
) {
    var page by rememberSaveable { mutableStateOf("tasks") }
    val detailState = rememberSaveableStateHolder()
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("all") }
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    val selected = state.tasks.find { it.id == selectedId }
    // 服务器快照确认所选任务已删除后，清理过期选择；否则窄屏会误以为详情仍打开，隐藏主导航。
    LaunchedEffect(selectedId, state.lastStateReceivedAtEpochMs, state.tasks) {
        if (
            selectedId != null &&
                state.lastStateReceivedAtEpochMs != null &&
                state.tasks.none { it.id == selectedId }
        ) {
            vm.closeDetail(selectedId!!)
            selectedId = null
        }
    }
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    BackHandler(!keyboardOpen && (page != "tasks" || selectedId != null)) {
        when {
            selectedId != null -> {
                vm.closeDetail(selectedId!!)
                selectedId = null
            }
            else -> page = parentPage(page)
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
        val rail = maxWidth >= 600.dp
        val dual = maxWidth >= 840.dp
        val primaryPage = showPrimaryNavigation(page, selectedId, keyboardOpen)
        Scaffold(
            bottomBar = {
                if (!rail && primaryPage)
                    NavigationBar {
                        listOf("tasks" to "任务", "records" to "记录", "settings" to "设置").forEach {
                            (id, title) ->
                            NavigationBarItem(
                                selected = page == id,
                                onClick = { page = id },
                                icon = { NavIcon(id) },
                                label = { Text(title) },
                            )
                        }
                    }
            }
        ) { insets ->
            Row(Modifier.fillMaxSize().padding(insets)) {
                if (rail && primaryPage)
                    NavigationRail(Modifier.width(80.dp)) {
                        listOf("tasks" to "任务", "records" to "记录", "settings" to "设置").forEach {
                            (id, title) ->
                            NavigationRailItem(
                                selected = page == id,
                                onClick = { page = id },
                                icon = { NavIcon(id) },
                                label = { Text(title) },
                            )
                        }
                    }
                // 设置的二级页面仍由同一个设置导航承载；不能落入任务工作台的默认分支。
                // 之前这里只判断了根页面，点击“连接/通知/外观/关于”后 page 变成二级标识，
                // Compose 随即把页面误渲染成任务列表，表现为“设置按钮都跳回任务”。
                if (page in settingsPages)
                    SettingsPage(
                        page,
                        { page = it },
                        state,
                        credentials,
                        onEditConnection,
                        Modifier.weight(1f),
                    )
                else if (page == "records") RecordManagementPage(vm, state, Modifier.weight(1f))
                else {
                    if (dual || selected == null)
                        PullToRefreshBox(
                            isRefreshing = state.isRefreshing,
                            onRefresh = { vm.refresh() },
                            modifier =
                                Modifier.then(
                                        if (dual) Modifier.width(320.dp) else Modifier.weight(1f)
                                    )
                                    .fillMaxHeight(),
                        ) {
                            LazyColumn(
                                Modifier.fillMaxSize(),
                                contentPadding = PaddingValues(16.dp),
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                item {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text("任务", style = MaterialTheme.typography.titleLarge)
                                            Text(
                                                "${rowsCount(state.tasks, query, filter)} · ${connectionSummary(state)}",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                        TextButton({ filtersOpen = !filtersOpen }) {
                                            Text(if (filtersOpen) "收起筛选" else "筛选")
                                        }
                                    }
                                    if (state.backgroundSyncStatus == "unavailable")
                                        Text(
                                            backgroundSyncSummary(state),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.error,
                                        )
                                }
                                item {
                                    OutlinedTextField(
                                        query,
                                        { query = it },
                                        Modifier.fillMaxWidth(),
                                        label = { Text("搜索任务或项目") },
                                        singleLine = true,
                                    )
                                }
                                if (filtersOpen || filter != "all")
                                    item {
                                        Row(
                                            Modifier.horizontalScroll(rememberScrollState()),
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            taskStatusFilters.forEach { (id, label) ->
                                                FilterChip(
                                                    filter == id,
                                                    { filter = id },
                                                    label = { Text(label) },
                                                )
                                            }
                                        }
                                    }
                                if (query.isNotEmpty() || filter != "all")
                                    item {
                                        TextButton({
                                            query = ""
                                            filter = "all"
                                        }) {
                                            Text("清除筛选")
                                        }
                                    }
                                state.error?.let {
                                    item {
                                        Text(it, color = MaterialTheme.colorScheme.error)
                                        TextButton(onEditConnection) { Text("编辑连接") }
                                    }
                                }
                                if (!state.connected && state.tasks.isEmpty())
                                    item { Text("等待同步任务；连接恢复后自动更新。") }
                                val rows =
                                    state.tasks.filter {
                                        (filter == "all" || it.status == filter) &&
                                            (query.isBlank() ||
                                                "${it.title} ${it.projectName.orEmpty()}"
                                                    .contains(query, true))
                                    }
                                if (state.connected && rows.isEmpty())
                                    item {
                                        Text(
                                            if (query.isBlank() && filter == "all")
                                                "暂无任务，在工作站开始任务后会显示在这里。"
                                            else "没有匹配任务，请调整搜索或筛选。"
                                        )
                                    }
                                items(rows, key = { it.id }) { task ->
                                    TaskCard(task, task.id == selectedId) {
                                        selectedId?.let(vm::closeDetail)
                                        selectedId = task.id
                                        vm.loadDetail(task.id)
                                    }
                                }
                                state.refreshError?.let {
                                    item { Text(it, color = MaterialTheme.colorScheme.error) }
                                }
                            }
                        }
                    if (selected != null)
                        detailState.SaveableStateProvider(selected.id) {
                            TaskDetail(vm, selected, state, Modifier.weight(1f)) {
                                vm.closeDetail(selected.id)
                                selectedId = null
                            }
                        }
                    else if (dual)
                        Box(
                            Modifier.weight(1f).fillMaxHeight(),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("选择任务查看详情")
                        }
                }
            }
        }
    }
}

@Composable
private fun TaskCard(task: TaskSnapshot, selected: Boolean, onClick: () -> Unit) {
    OutlinedCard(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        colors =
            CardDefaults.outlinedCardColors(
                containerColor =
                    if (selected) MaterialTheme.colorScheme.primaryContainer
                    else MaterialTheme.colorScheme.surface
            ),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StatusPill(statusLabel(task.status), taskStatusColor(task.status))
                StatusPill(freshnessLabel(task.freshness), freshnessColor(task.freshness))
            }
            Text(task.title, style = MaterialTheme.typography.titleMedium, maxLines = 2)
            task.projectName?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            if (task.plan.isNotEmpty()) {
                val done = task.plan.count { it.status == "completed" }
                Text("$done / ${task.plan.size} 步骤")
                LinearProgressIndicator(
                    progress = { done.toFloat() / task.plan.size },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text(
                "任务更新于 ${formatTime(task.updatedAt)}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun rowsCount(tasks: List<TaskSnapshot>, query: String, filter: String): String {
    val matched = tasks.count {
        (filter == "all" || it.status == filter) &&
            (query.isBlank() || "${it.title} ${it.projectName.orEmpty()}".contains(query, true))
    }
    return if (matched == tasks.size) "$matched 项" else "$matched / ${tasks.size} 项"
}

@Composable
private fun TaskDetail(
    vm: CodexViewModel,
    task: TaskSnapshot,
    state: TaskState,
    modifier: Modifier,
    close: () -> Unit,
) {
    val context = LocalContext.current
    val linkScope = rememberCoroutineScope()
    var tab by rememberSaveable(task.id) { mutableIntStateOf(0) }
    var draft by rememberSaveable(task.id) { mutableStateOf("") }
    var sentRequestId by rememberSaveable(task.id) { mutableStateOf<String?>(null) }
    var submittedDraft by rememberSaveable(task.id) { mutableStateOf<String?>(null) }
    var linkNotice by remember(task.id) { mutableStateOf<String?>(null) }
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val result = state.results[task.id]
    val detail = state.details[task.id]
    val turnMedia = remember(detail?.turns) { detail?.turns.orEmpty().flatMap(::mediaForTurn) }
    val attachedMediaKeys = remember(turnMedia) { turnMedia.map(::mediaKey).toSet() }
    val unassignedMedia =
        remember(detail?.media, attachedMediaKeys) {
            detail?.media.orEmpty().filterNot { mediaKey(it) in attachedMediaKeys }
        }
    LaunchedEffect(result?.requestId, result?.status) {
        if (result?.status == "started" && result.requestId == sentRequestId) {
            if (draft == submittedDraft) draft = ""
            sentRequestId = null
            submittedDraft = null
        }
    }
    Column(
        modifier.fillMaxHeight().imePadding().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            TextButton(close, contentPadding = PaddingValues(horizontal = 4.dp)) { Text("‹ 返回") }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(task.title, style = MaterialTheme.typography.titleLarge, maxLines = 2)
                task.projectName?.let {
                    Text(
                        it,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatusPill(statusLabel(task.status), taskStatusColor(task.status))
            StatusPill(freshnessLabel(task.freshness), freshnessColor(task.freshness))
        }
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf("执行计划", "回合摘要", "发送消息").forEachIndexed { i, label ->
                FilterChip(tab == i, { tab = i }, label = { Text(label) })
            }
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            state.interactions.values
                .filter { it.threadId == task.id }
                .forEach { interaction ->
                    item(key = interaction.requestId) {
                        InteractionCard(
                            interaction,
                            state.connected,
                            interaction.requestId in state.submittingInteractions,
                            state.interactionResults[interaction.requestId]?.error,
                        ) {
                            vm.submitInteraction(interaction, it)
                        }
                    }
                }

            if (tab == 0) {
                item {
                    Text("当前进展", style = MaterialTheme.typography.titleMedium)
                }
                task.goal?.let {
                    item {
                        Text(it.objective)
                        Text(
                            "Token ${it.tokensUsed}${it.tokenBudget?.let{b->" / $b"}?:""} · ${it.timeUsedSeconds} 秒"
                        )
                    }
                }
                task.error?.let {
                    item { Text(it.message, color = MaterialTheme.colorScheme.error) }
                }
                if (task.activeFlags.contains("waitingOnApproval")) item { Text("请处理上方待确认请求") }
                if (task.activeFlags.contains("waitingOnUserInput")) item { Text("等待回答，请查看上方请求") }
                if (task.plan.isEmpty()) item { Text("此任务未提供执行计划") }
                items(task.plan, key = { it.id }) { step ->
                    OutlinedCard(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp)) {
                            Text(step.title)
                            Text(
                                mapOf(
                                    "pending" to "待开始",
                                    "in_progress" to "执行中",
                                    "completed" to "完成",
                                    "failed" to "失败",
                                )[step.status] ?: step.status
                            )
                        }
                    }
                }
                item {
                    Text(
                        "任务更新于 ${formatTime(task.updatedAt)}",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                item {
                    Text(
                        "状态变化：${formatTime(task.changedAt)}",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            } else if (tab == 1) {
                item {
                    Row {
                        TextButton(
                            { vm.loadDetail(task.id) },
                            enabled = task.id !in state.loadingDetails,
                        ) {
                            Text("刷新摘要")
                        }
                        TextButton(
                            {
                                clipboard.setText(
                                    androidx.compose.ui.text.AnnotatedString(
                                        detail
                                            ?.turns
                                            .orEmpty()
                                            .joinToString("\n\n", transform = ::readableTurn)
                                    )
                                )
                            },
                            enabled = !detail?.turns.isNullOrEmpty(),
                        ) {
                            Text("复制摘要")
                        }
                    }
                }
                if (task.id in state.loadingDetails)
                    item {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        Text("正在读取回合…")
                    }
                state.detailErrors[task.id]?.let {
                    item {
                        Text(it, color = MaterialTheme.colorScheme.error)
                        TextButton({ vm.loadDetail(task.id) }) { Text("重试读取") }
                    }
                }
                linkNotice?.let { message ->
                    item {
                        Text(message, color = MaterialTheme.colorScheme.error)
                        TextButton({ linkNotice = null }) { Text("关闭提示") }
                    }
                }
                if (detail?.turns?.isEmpty() == true) item { Text("暂无回合摘要") }
                items(detail?.turns ?: emptyList()) { turn ->
                    val attachments = remember(turn) { mediaForTurn(turn) }
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedCard(Modifier.fillMaxWidth()) {
                            TurnContent(
                                readableTurn(turn),
                                Modifier.padding(16.dp),
                                onLinkClick = { raw ->
                                    when (val destination = resolveTurnLink(raw, attachments)) {
                                        is TurnLinkDestination.Web -> runCatching {
                                                context.startActivity(
                                                    Intent(
                                                        Intent.ACTION_VIEW,
                                                        android.net.Uri.parse(destination.url),
                                                    )
                                                )
                                            }
                                                .onFailure { linkNotice = "无法打开网页，请检查手机是否有可用浏览器。" }
                                        is TurnLinkDestination.Email -> runCatching {
                                                context.startActivity(
                                                    Intent(
                                                        Intent.ACTION_SENDTO,
                                                        android.net.Uri.parse(destination.uri),
                                                    )
                                                )
                                            }
                                                .onFailure { linkNotice = "手机没有可用的邮件应用。" }
                                        is TurnLinkDestination.Phone -> runCatching {
                                                context.startActivity(
                                                    Intent(
                                                        Intent.ACTION_DIAL,
                                                        android.net.Uri.parse(destination.uri),
                                                    )
                                                )
                                            }
                                                .onFailure { linkNotice = "手机没有可用的拨号应用。" }
                                        is TurnLinkDestination.Attachment ->
                                            if (destination.media.status != "ready") {
                                                linkNotice = "此附件尚未传输到手机，请先重试附件。"
                                            } else {
                                                linkNotice = null
                                                linkScope.launch {
                                                    try {
                                                        openMediaWithSystemApp(
                                                            context,
                                                            vm,
                                                            destination.media,
                                                        )
                                                    } catch (failure: Exception) {
                                                        linkNotice = failure.message ?: "无法打开附件。"
                                                    }
                                                }
                                            }
                                        TurnLinkDestination.Unsupported ->
                                            linkNotice = "此链接类型暂不支持，或对应文件尚未传输到手机。"
                                    }
                                },
                            )
                        }
                        attachments.forEach { media ->
                            MediaAttachmentCard(
                                vm,
                                media,
                                onRetryDetails = { vm.loadDetail(task.id) },
                                retrying = task.id in state.loadingDetails,
                            )
                        }
                    }
                }
                if (unassignedMedia.isNotEmpty()) {
                    item {
                        Text("其他附件", style = MaterialTheme.typography.titleMedium)
                        HorizontalDivider()
                    }
                    items(
                        unassignedMedia,
                        key = { mediaKey(it) },
                    ) { media ->
                        MediaAttachmentCard(
                            vm,
                            media,
                            onRetryDetails = { vm.loadDetail(task.id) },
                            retrying = task.id in state.loadingDetails,
                        )
                    }
                }
                detail?.cursor?.let { cursor ->
                    item {
                        OutlinedButton(
                            { vm.loadDetail(task.id, cursor) },
                            enabled = task.id !in state.loadingDetails && state.connected,
                        ) {
                            Text("加载更早回合")
                        }
                    }
                }
            } else {
                item {
                    Text(
                        "发送到当前 Codex 会话。发送失败时草稿会保留，不会自动重复执行。",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (!state.connected)
                    item { Text("连接不可用，草稿保留，恢复连接后可发送。", color = MaterialTheme.colorScheme.error) }
                item {
                    OutlinedTextField(
                        draft,
                        { draft = it },
                        Modifier.fillMaxWidth(),
                        label = { Text("消息") },
                        minLines = 3,
                        maxLines = 8,
                        supportingText = { Text("${draft.length} / 20000") },
                        isError = draft.length > 20000,
                    )
                }
                item { TextButton({ draft = "" }, enabled = draft.isNotEmpty()) { Text("清空草稿") } }
                item {
                    Button(
                        {
                            val id = vm.send(task.id, draft)
                            if (id != null) {
                                sentRequestId = id
                                submittedDraft = draft
                            }
                        },
                        enabled =
                            state.connected &&
                                task.id !in state.sending &&
                                draft.trim().length in 1..20000,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (task.id in state.sending) {
                            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                            Text("正在发送到工作站")
                        } else {
                            Text("发送消息")
                        }
                    }
                }
                result?.let {
                    item {
                        Text(
                            sendReceiptLabel(it.status, it.error),
                            color =
                                if (it.status == "failed") MaterialTheme.colorScheme.error
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private fun readableTurn(turn: JsonElement): String {
    val obj = turn as? JsonObject ?: return "此内容请在工作站查看"
    val status = (obj["status"] as? JsonPrimitive)?.contentOrNull
    fun textValue(value: JsonElement?): String? {
        when (value) {
            is JsonPrimitive -> return value.contentOrNull?.takeIf { it.isNotBlank() }
            is JsonArray -> return value.mapNotNull(::textValue).joinToString("\n").ifBlank { null }
            is JsonObject -> {
                textValue(value["text"])?.let {
                    return it
                }
                textValue(value["content"])?.let {
                    return it
                }
                textValue(value["summary"])?.let {
                    return it
                }
                textValue(value["body"])?.let {
                    return it
                }
                textValue(value["message"])?.let {
                    return it
                }
            }
            else -> Unit
        }
        return null
    }
    val attachmentNames = mediaForTurn(turn).map { it.name }
    val content =
        (obj["items"] as? JsonArray)
            ?.mapNotNull { item ->
                val o = item as? JsonObject
                if (
                    (o?.get("type") as? JsonPrimitive)?.contentOrNull in
                        listOf(
                            "userMessage",
                            "agentMessage",
                            "assistantMessage",
                            "user_message",
                            "agent_message",
                            "assistant_message",
                        )
                ) {
                    textValue(o?.get("text")) ?: textValue(o?.get("content"))
                } else null
            }
            ?.joinToString("\n\n")
            ?.let { stripAttachmentEnvelope(it, attachmentNames) }
    return listOfNotNull(
            status?.let {
                mapOf(
                    "inProgress" to "进行中",
                    "completed" to "回合完成",
                    "interrupted" to "回合中断",
                    "failed" to "回合失败",
                )[it] ?: it
            },
            content?.takeIf { it.isNotBlank() } ?: "此内容请在工作站查看",
        )
        .joinToString("\n")
}

/** 从该回合的数据投影中取出媒体，不把其他回合的附件误挂到当前正文。 */
internal fun mediaForTurn(turn: JsonElement): List<MediaAttachment> =
    ((turn as? JsonObject)?.get("mobileMedia") as? JsonArray).orEmpty().mapNotNull { value ->
        val item = value as? JsonObject ?: return@mapNotNull null
        val name = (item["name"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
        val status = (item["status"] as? JsonPrimitive)?.contentOrNull ?: return@mapNotNull null
        MediaAttachment(
            id = (item["id"] as? JsonPrimitive)?.contentOrNull,
            name = name,
            mimeType = (item["mimeType"] as? JsonPrimitive)?.contentOrNull,
            byteLength = (item["byteLength"] as? JsonPrimitive)?.longOrNull,
            expiresAt = (item["expiresAt"] as? JsonPrimitive)?.contentOrNull,
            status = status,
            reason = (item["reason"] as? JsonPrimitive)?.contentOrNull,
            errorCode = (item["errorCode"] as? JsonPrimitive)?.contentOrNull,
        )
    }

internal fun mediaKey(media: MediaAttachment): String =
    media.id?.let { "id:$it" }
        ?: "unavailable:${media.name}:${media.reason.orEmpty()}:${media.mimeType.orEmpty()}:${media.byteLength ?: ""}"

private fun freshnessLabel(value: String) =
    mapOf("fresh" to "近期采集", "stale" to "缓存", "unavailable" to "无法采集")[value] ?: value

@Composable
private fun StatusPill(label: String, color: Color) {
    Surface(
        color = color.copy(alpha = 0.12f),
        contentColor = color,
        shape = RoundedCornerShape(8.dp),
    ) {
        Row(
            Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(7.dp).background(color, RoundedCornerShape(50)))
            Text(label, style = MaterialTheme.typography.labelMedium)
        }
    }
}

@Composable
private fun taskStatusColor(status: String): Color {
    val dark = isSystemInDarkTheme()
    return when (status) {
        "running" -> MaterialTheme.colorScheme.primary
        "needs_action" -> if (dark) Color(0xFFFFCC80) else Color(0xFF8A4B08)
        "completed" -> if (dark) Color(0xFF6CE9A6) else Color(0xFF067647)
        "failed" -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
}

@Composable
private fun freshnessColor(freshness: String): Color {
    val dark = isSystemInDarkTheme()
    return when (freshness) {
        "fresh" -> if (dark) Color(0xFF6CE9A6) else Color(0xFF067647)
        "stale" -> if (dark) Color(0xFFFFCC80) else Color(0xFF8A4B08)
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
}

private class CodexViewModelFactory(private val application: CodexAssistantApplication) :
    androidx.lifecycle.ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T =
        CodexViewModel(application.sync) as T
}
