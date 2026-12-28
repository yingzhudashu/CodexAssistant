package site.codexassistant

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val recordTime =
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.systemDefault())

private fun recordTime(value: String): String = runCatching {
    recordTime.format(Instant.parse(value))
}
    .getOrDefault(value)

@Composable
internal fun RecordManagementPage(
    vm: CodexViewModel,
    state: TaskState,
    modifier: Modifier = Modifier,
) {
    var tab by rememberSaveable { mutableStateOf("phone") }
    var pending by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        if (!state.serverArchiveLoaded && !state.recordLoading) vm.loadServerArchive(reset = true)
    }

    val localTab = tab == "phone" || tab == "phone-bin"
    val description =
        when (tab) {
            "phone" -> "仅管理这台手机保存的副本；不删除服务器或工作站记录。"
            "phone-bin" -> "手机回收站可恢复30天；清空后不可恢复。"
            "server" -> "仅管理服务器副本；不删除手机已有副本或工作站原会话。"
            else -> "服务器回收站可恢复至剩余期限结束；清空后不可恢复。"
        }

    Column(
        modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("记录管理", style = MaterialTheme.typography.headlineSmall)
        Text(
            description,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf(
                    "phone" to "手机",
                    "phone-bin" to "手机回收站",
                    "server" to "服务器",
                    "server-bin" to "服务器回收站",
                )
                .forEach { (id, title) ->
                    FilterChip(
                        selected = tab == id,
                        onClick = { tab = id },
                        label = { Text(title) },
                    )
                }
        }

        val activeCount = if (localTab) state.localRecords.size else state.tasks.size
        val archiveCount =
            if (tab == "phone-bin") state.localArchive.size else state.serverArchive.size
        val destructiveAction =
            when (tab) {
                "phone" -> "local-clear"
                "phone-bin" -> "local-bin-clear"
                "server" -> "server-clear"
                else -> "server-bin-clear"
            }
        val canClear = if (tab.endsWith("-bin")) archiveCount > 0 else activeCount > 0
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(if (tab.endsWith("-bin")) "$archiveCount 条" else "$activeCount 条")
            TextButton(onClick = { pending = destructiveAction }, enabled = canClear) {
                Text(if (tab.endsWith("-bin")) "清空回收站" else "清空记录")
            }
        }
        state.localRecordError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        state.recordError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (state.recordLoading && tab == "server-bin") Text("正在读取服务器回收站…")

        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when (tab) {
                "phone" -> {
                    if (state.localRecords.isEmpty()) item { Text("手机本地没有活动记录。") }
                    items(state.localRecords, key = { "phone-${it.id}" }) { task ->
                        RecordCard(
                            task,
                            "手机本地",
                            actions = {
                                TextButton(onClick = { pending = "local-delete:${task.id}" }) {
                                    Text("移入手机回收站")
                                }
                            },
                        )
                    }
                }
                "phone-bin" -> {
                    if (state.localArchive.isEmpty()) item { Text("手机回收站为空。") }
                    items(state.localArchive, key = { "phone-archive-${it.id}" }) { row ->
                        RecordCard(
                            row.task,
                            "手机回收站 · 恢复截止 ${row.expiresAt.let(::recordTime)}",
                            actions = {
                                TextButton(onClick = { vm.restoreLocalRecord(row.id) }) {
                                    Text("恢复到手机")
                                }
                            },
                        )
                    }
                }
                "server" -> {
                    if (state.tasks.isEmpty()) item { Text("服务器没有活动记录。") }
                    items(state.tasks, key = { "server-${it.id}" }) { task ->
                        RecordCard(
                            task,
                            "服务器活动副本",
                            actions = {
                                TextButton(onClick = { pending = "server-delete:${task.id}" }) {
                                    Text("移入服务器回收站")
                                }
                            },
                        )
                    }
                }
                else -> {
                    if (state.serverArchive.isEmpty() && !state.recordLoading)
                        item { Text("服务器回收站为空。") }
                    items(state.serverArchive, key = { "server-archive-${it.id}" }) { row ->
                        val why = if (row.reason == "retention") "自动保留到期" else "手动删除"
                        RecordCard(
                            row.task,
                            "服务器回收站 · $why · 恢复截止 ${row.expiresAt.let(::recordTime)}",
                            actions = {
                                TextButton(onClick = { vm.restoreServerRecord(row.id) }) {
                                    Text("恢复到服务器")
                                }
                            },
                        )
                    }
                    if (state.serverArchiveCursor != null)
                        item {
                            OutlinedButton(
                                onClick = { vm.loadServerArchive() },
                                enabled = !state.recordLoading,
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(if (state.recordLoading) "加载中…" else "加载更多服务器记录")
                            }
                        }
                    if (state.recordError != null && !state.recordLoading)
                        item {
                            TextButton(onClick = { vm.loadServerArchive(reset = true) }) {
                                Text("重试读取")
                            }
                        }
                }
            }
        }
    }

    pending?.let { action ->
        val permanent = action == "local-bin-clear" || action == "server-bin-clear"
        val title = if (permanent) "永久清空回收站？" else "清空记录？"
        val scope = if (action.startsWith("local")) "仅手机本地" else "仅服务器"
        val text =
            when {
                action.startsWith("local-delete:") -> "将这条记录移入手机回收站，服务器副本保持不变。"
                action.startsWith("server-delete:") -> "将这条记录移入服务器回收站；手机本地副本和工作站会话保持不变。"
                permanent -> "$scope 回收站中的记录将永久删除，无法恢复。"
                else -> "$scope 活动记录将进入各自30天回收站，可在期限内恢复。"
            }
        AlertDialog(
            onDismissRequest = { pending = null },
            title = { Text(if (action.contains(":") && !permanent) "删除单条记录？" else title) },
            text = { Text(text) },
            confirmButton = {
                Button(
                    onClick = {
                        when {
                            action.startsWith("local-delete:") ->
                                vm.deleteLocalRecord(action.removePrefix("local-delete:"))
                            action.startsWith("server-delete:") ->
                                vm.deleteServerRecord(action.removePrefix("server-delete:"))
                            action == "local-clear" -> vm.clearLocalRecords()
                            action == "local-bin-clear" -> vm.clearLocalArchive()
                            action == "server-clear" -> vm.clearServerRecords()
                            action == "server-bin-clear" -> vm.clearServerArchive()
                        }
                        pending = null
                    }
                ) {
                    Text(if (permanent) "永久删除" else "确认")
                }
            },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun RecordCard(task: TaskSnapshot, scope: String, actions: @Composable () -> Unit) {
    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
        Column(
            Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(task.title, style = MaterialTheme.typography.titleMedium)
            task.projectName?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            Text(
                scope,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "${task.status} · 更新于 ${recordTime(task.updatedAt)}",
                style = MaterialTheme.typography.bodySmall,
            )
            HorizontalDivider()
            actions()
        }
    }
}
