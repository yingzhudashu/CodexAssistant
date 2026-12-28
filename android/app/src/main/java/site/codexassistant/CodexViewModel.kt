package site.codexassistant

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

internal fun projectSendReceipts(state: TaskState, incoming: Collection<ResultMessage>): TaskState {
    var next = state
    incoming
        .groupBy { it.threadId }
        .values
        .forEach { receipts ->
            val result = receipts.last()
            if (next.sending[result.threadId] == result.requestId) {
                next =
                    next.copy(
                        results = next.results + (result.threadId to result),
                        sending = next.sending - result.threadId,
                    )
            } else if (
                next.sending[result.threadId] == null ||
                    next.results[result.threadId]?.requestId == result.requestId
            ) {
                // 在途新请求存在时忽略旧 requestId；新请求的早到回执通过无 sending 状态保留。
                next = next.copy(results = next.results + (result.threadId to result))
            }
        }
    return next
}

class CodexViewModel(private val coordinator: SyncCoordinator) : ViewModel() {
    private val _state = MutableStateFlow(TaskState())
    val state = _state.asStateFlow()
    private val detailRequests = mutableMapOf<String, Pair<String, Boolean>>()

    init {
        viewModelScope.launch {
            coordinator.state().collect { incoming ->
                // 换服务或凭据时清理旧页面状态；普通重连保持当前代次和草稿。
                val changedConnection = incoming.connectionEpoch != _state.value.connectionEpoch
                if (changedConnection) detailRequests.clear()
                val old =
                    if (changedConnection) TaskState(connectionEpoch = incoming.connectionEpoch)
                    else _state.value
                var next =
                    incoming.copy(
                        details = old.details,
                        sending = old.sending,
                        results = old.results,
                        loadingDetails = old.loadingDetails,
                        detailErrors = old.detailErrors,
                        serverArchive = old.serverArchive,
                        serverArchiveCursor = old.serverArchiveCursor,
                        serverArchiveLoaded = old.serverArchiveLoaded,
                        recordLoading = old.recordLoading,
                        recordError = old.recordError,
                        submittingInteractions =
                            old.submittingInteractions -
                                incoming.interactionResults
                                    .filter { (id, result) ->
                                        old.interactionResults[id] !== result
                                    }
                                    .keys,
                    )
                incoming.details.forEach { (thread, detail) ->
                    val pending = detailRequests[thread]
                    if (pending?.first == detail.requestId) {
                        val combined =
                            if (pending.second)
                                (old.details[thread]?.turns.orEmpty() + detail.turns)
                            else detail.turns
                        val seen = mutableSetOf<String>()
                        val unique = combined.filter { value ->
                            val id =
                                ((value as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull
                            id == null || seen.add(id)
                        }
                        next =
                            next.copy(
                                details =
                                    next.details +
                                        (thread to
                                            detail.copy(
                                                turns = unique,
                                                media =
                                                    if (pending.second)
                                                        (old.details[thread]?.media.orEmpty() +
                                                                detail.media)
                                                            .distinctBy {
                                                                it.id ?: "${it.status}:${it.name}"
                                                            }
                                                    else detail.media,
                                            )),
                                loadingDetails = next.loadingDetails - thread,
                            )
                        detailRequests.remove(thread)
                    }
                }
                // Repository 有界保留多条历史回执；每个线程仅投影最新回执。
                val latestResults =
                    incoming.results.values.groupBy { it.threadId }.values.map { it.last() }
                next = projectSendReceipts(next, incoming.results.values)
                latestResults.forEach { result ->
                    val pending = detailRequests[result.threadId]
                    if (pending?.first == result.requestId && result.status == "failed") {
                        detailRequests.remove(result.threadId)
                        next =
                            next.copy(
                                loadingDetails = next.loadingDetails - result.threadId,
                                detailErrors =
                                    next.detailErrors +
                                        (result.threadId to (result.error ?: "工作站未连接")),
                            )
                    }
                }
                if (old.connected && !incoming.connected) {
                    val interrupted =
                        old.sending.mapValues { (thread, id) ->
                            ResultMessage(
                                "result",
                                PROTOCOL_VERSION,
                                id,
                                thread,
                                "failed",
                                error = "连接中断，结果尚未确认，请读取回合摘要核实。消息不会自动重发。",
                            )
                        }
                    next =
                        next.copy(
                            sending = emptyMap(),
                            results = next.results + interrupted,
                            loadingDetails = emptySet(),
                            detailErrors =
                                next.detailErrors +
                                    old.loadingDetails.associateWith { "连接中断，请重新读取" },
                            submittingInteractions = emptySet(),
                        )
                    detailRequests.clear()
                }
                _state.value = next
            }
        }
    }

    fun closeDetail(threadId: String) {
        detailRequests.remove(threadId)
        _state.value =
            _state.value.copy(
                details = _state.value.details - threadId,
                loadingDetails = _state.value.loadingDetails - threadId,
                detailErrors = _state.value.detailErrors - threadId,
            )
    }

    fun loadDetail(threadId: String, cursor: String? = null) {
        if (threadId in _state.value.loadingDetails) return
        try {
            val id = coordinator.requestDetail(threadId, cursor)
            detailRequests[threadId] = id to (cursor != null)
            _state.value =
                _state.value.copy(
                    loadingDetails = _state.value.loadingDetails + threadId,
                    detailErrors = _state.value.detailErrors - threadId,
                )
            viewModelScope.launch {
                delay(30000)
                if (detailRequests[threadId]?.first == id) {
                    detailRequests.remove(threadId)
                    _state.value =
                        _state.value.copy(
                            loadingDetails = _state.value.loadingDetails - threadId,
                            detailErrors = _state.value.detailErrors + (threadId to "工作站未响应，请重试读取"),
                        )
                }
            }
        } catch (e: Exception) {
            _state.value =
                _state.value.copy(
                    detailErrors = _state.value.detailErrors + (threadId to (e.message ?: "读取失败"))
                )
        }
    }

    fun send(threadId: String, text: String): String? {
        if (!_state.value.connected || threadId in _state.value.sending) return null
        try {
            val id = coordinator.sendMessage(threadId, text)
            _state.value =
                _state.value.copy(
                    sending =
                        if (_state.value.results[threadId]?.requestId == id) _state.value.sending
                        else _state.value.sending + (threadId to id),
                    results =
                        if (_state.value.results[threadId]?.requestId == id) _state.value.results
                        else _state.value.results - threadId,
                )
            viewModelScope.launch {
                delay(120000)
                if (_state.value.sending[threadId] == id) {
                    _state.value =
                        _state.value.copy(
                            sending = _state.value.sending - threadId,
                            results =
                                _state.value.results +
                                    (threadId to
                                        ResultMessage(
                                            "result",
                                            PROTOCOL_VERSION,
                                            id,
                                            threadId,
                                            "failed",
                                            error = "结果尚未确认，请先读取回合摘要核实。消息不会自动重发。",
                                        )),
                        )
                }
            }
            return id
        } catch (e: Exception) {
            _state.value =
                _state.value.copy(
                    results =
                        _state.value.results +
                            (threadId to
                                ResultMessage(
                                    "result",
                                    PROTOCOL_VERSION,
                                    "",
                                    threadId,
                                    "failed",
                                    error = e.message ?: "发送失败",
                                ))
                )
            return null
        }
    }

    fun submitInteraction(request: InteractionRequest, value: JsonElement) {
        if (!_state.value.connected || request.requestId in _state.value.submittingInteractions)
            return
        if (coordinator.submitInteraction(request.requestId, request.threadId, value)) {
            _state.value =
                _state.value.copy(
                    submittingInteractions = _state.value.submittingInteractions + request.requestId
                )
            viewModelScope.launch {
                delay(30000)
                if (request.requestId in _state.value.submittingInteractions) {
                    _state.value =
                        _state.value.copy(
                            submittingInteractions =
                                _state.value.submittingInteractions - request.requestId,
                            interactionResults =
                                _state.value.interactionResults +
                                    (request.requestId to
                                        InteractionResult(
                                            "interaction.result",
                                            PROTOCOL_VERSION,
                                            request.requestId,
                                            request.threadId,
                                            "failed",
                                            error = "结果尚未确认。重试使用同一请求标识，不会重复执行。",
                                        )),
                        )
                }
            }
        } else
            _state.value =
                _state.value.copy(
                    interactionResults =
                        _state.value.interactionResults +
                            (request.requestId to
                                InteractionResult(
                                    "interaction.result",
                                    PROTOCOL_VERSION,
                                    request.requestId,
                                    request.threadId,
                                    "failed",
                                    error = "连接不可用，请重连后重试",
                                ))
                )
    }

    fun refresh() {
        if (_state.value.isRefreshing) return
        if (!coordinator.refreshNow()) {
            _state.value = _state.value.copy(isRefreshing = false, refreshError = "连接不可用，请稍后重试")
        }
    }

    fun loadServerArchive(reset: Boolean = false) {
        val before = if (reset) null else _state.value.serverArchiveCursor
        if (
            _state.value.recordLoading ||
                (!reset && before == null && _state.value.serverArchiveLoaded)
        )
            return
        _state.value = _state.value.copy(recordLoading = true, recordError = null)
        viewModelScope.launch {
            try {
                val page = coordinator.loadServerArchive(before)
                val records =
                    if (before == null) page.records else _state.value.serverArchive + page.records
                _state.value =
                    _state.value.copy(
                        serverArchive = records.distinctBy { it.id },
                        serverArchiveCursor = page.nextCursor,
                        serverArchiveLoaded = true,
                        recordLoading = false,
                        recordError = null,
                    )
            } catch (error: Exception) {
                _state.value =
                    _state.value.copy(
                        recordLoading = false,
                        recordError = error.message ?: "读取服务器回收站失败",
                    )
            }
        }
    }

    fun deleteLocalRecord(taskId: String) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                coordinator.localDelete(taskId)
            } catch (error: Exception) {
                _state.value = _state.value.copy(localRecordError = error.message ?: "删除手机记录失败")
            }
        }
    }

    fun clearLocalRecords() {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                coordinator.localClear()
            } catch (error: Exception) {
                _state.value = _state.value.copy(localRecordError = error.message ?: "清空手机记录失败")
            }
        }
    }

    fun restoreLocalRecord(archiveId: Long) {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                if (!coordinator.localRestore(archiveId))
                    _state.value = _state.value.copy(localRecordError = "记录已超过恢复期限")
            } catch (error: Exception) {
                _state.value = _state.value.copy(localRecordError = error.message ?: "恢复手机记录失败")
            }
        }
    }

    fun clearLocalArchive() {
        viewModelScope.launch(Dispatchers.IO) {
            try {
                coordinator.localClearArchive()
            } catch (error: Exception) {
                _state.value = _state.value.copy(localRecordError = error.message ?: "清空手机回收站失败")
            }
        }
    }

    fun deleteServerRecord(taskId: String) {
        viewModelScope.launch {
            try {
                val deleted = coordinator.deleteServerRecord(taskId)
                _state.value =
                    _state.value.copy(
                        tasks =
                            if (deleted > 0) _state.value.tasks.filterNot { it.id == taskId }
                            else _state.value.tasks,
                        recordError = null,
                        serverArchiveLoaded = false,
                    )
                loadServerArchive(reset = true)
            } catch (error: Exception) {
                _state.value = _state.value.copy(recordError = error.message ?: "删除服务器记录失败")
            }
        }
    }

    fun clearServerRecords() {
        viewModelScope.launch {
            try {
                val deleted = coordinator.clearServerRecords()
                _state.value =
                    _state.value.copy(
                        tasks = if (deleted > 0) emptyList() else _state.value.tasks,
                        recordError = null,
                        serverArchiveLoaded = false,
                    )
                loadServerArchive(reset = true)
            } catch (error: Exception) {
                _state.value = _state.value.copy(recordError = error.message ?: "清空服务器记录失败")
            }
        }
    }

    fun restoreServerRecord(archiveId: Long) {
        viewModelScope.launch {
            try {
                val restored = coordinator.restoreServerRecord(archiveId)
                _state.value =
                    _state.value.copy(
                        tasks =
                            (_state.value.tasks.filterNot { it.id == restored.id } + restored)
                                .sortedByDescending { it.updatedAt },
                        serverArchive = _state.value.serverArchive.filterNot { it.id == archiveId },
                        recordError = null,
                    )
            } catch (error: Exception) {
                _state.value = _state.value.copy(recordError = error.message ?: "恢复服务器记录失败")
            }
        }
    }

    fun clearServerArchive() {
        viewModelScope.launch {
            try {
                coordinator.clearServerArchive()
                _state.value =
                    _state.value.copy(
                        serverArchive = emptyList(),
                        serverArchiveCursor = null,
                        serverArchiveLoaded = true,
                        recordError = null,
                    )
            } catch (error: Exception) {
                _state.value = _state.value.copy(recordError = error.message ?: "清空服务器回收站失败")
            }
        }
    }

    suspend fun downloadMedia(media: MediaAttachment): ByteArray = coordinator.downloadMedia(media)

    suspend fun saveMedia(media: MediaAttachment): java.io.File = coordinator.saveMedia(media)
}
