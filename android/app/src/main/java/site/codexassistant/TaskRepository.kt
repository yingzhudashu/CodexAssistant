package site.codexassistant

import android.os.SystemClock
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody

/** 拒绝空正文、错误数量及未知字段；保留原队列等待后续上传，不假定 2xx 已落盘。 */
internal fun isTraceReceipt(body: String, count: Int): Boolean = runCatching {
    val receipt = wireJson.decodeFromString<TraceSpanReceipt>(body)
    receipt.accepted && receipt.count == count && count in 1..100
}
    .getOrDefault(false)

data class TaskState(
    val connectionEpoch: Long = 0,
    val networkAvailable: Boolean? = null,
    val backgroundSyncStatus: String = "stopped",
    val connected: Boolean = false,
    val connectionStatus: String = "connecting",
    val cursor: Long = 0,
    val tasks: List<TaskSnapshot> = emptyList(),
    val localRecords: List<TaskSnapshot> = emptyList(),
    val localArchive: List<LocalArchivedRecord> = emptyList(),
    val serverArchive: List<ServerArchivedRecord> = emptyList(),
    val serverArchiveCursor: String? = null,
    val serverArchiveLoaded: Boolean = false,
    val recordLoading: Boolean = false,
    val recordError: String? = null,
    val localRecordError: String? = null,
    val taskChanges: Map<String, TaskChange> = emptyMap(),
    val error: String? = null,
    val retryAttempt: Int = 0,
    val retryAtEpochMs: Long? = null,
    val lastConnectedAtEpochMs: Long? = null,
    val lastStateReceivedAtEpochMs: Long? = null,
    val lastTraceId: String? = null,
    val details: Map<String, DetailMessage> = emptyMap(),
    val sending: Map<String, String> = emptyMap(),
    val results: Map<String, ResultMessage> = emptyMap(),
    val loadingDetails: Set<String> = emptySet(),
    val detailErrors: Map<String, String> = emptyMap(),
    val interactions: Map<String, InteractionRequest> = emptyMap(),
    val interactionResults: Map<String, InteractionResult> = emptyMap(),
    val submittingInteractions: Set<String> = emptySet(),
    val isRefreshing: Boolean = false,
    val refreshError: String? = null,
)

/** 连接生命周期串行化；网络与 Activity 信号统一由 SyncCoordinator 驱动。 */
class TaskRepository
internal constructor(
    private val token: () -> String?,
    private val baseUrl: () -> String,
    private val saveCursor: (Long) -> Unit,
    private val initialState: TaskState,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
    private val client: OkHttpClient =
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .build(),
    private val traceLogger: TraceLogger = TraceLogger(),
    private val sockets: WebSocket.Factory = client,
    private val notificationBaseline: NotificationBaseline? = null,
    private val saveNotificationBaseline: (NotificationBaseline) -> Unit = {},
) {
    constructor(
        credentials: CredentialStore,
        initial: TaskState,
        traceLogger: TraceLogger = TraceLogger(),
    ) : this(
        credentials::token,
        credentials::serverBaseUrl,
        credentials::saveCursor,
        initial,
        traceLogger = traceLogger,
        notificationBaseline = credentials.notificationBaseline(),
        saveNotificationBaseline = credentials::saveNotificationBaseline,
    )

    private val lock = Any()
    private var activeSocket: WebSocket? = null
    private var recovery: ((Boolean, Boolean, Boolean) -> Unit)? = null
    private var shutdown: (() -> Unit)? = null
    private var traceUpload: (() -> Unit)? = null
    private var acknowledgeChange: ((String, Long) -> Unit)? = null
    private var available = initialState.networkAvailable == true
    private var closed = false
    private val json = wireJson
    private val traceClient =
        client
            .newBuilder()
            .callTimeout(15, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()

    fun recover(
        networkAvailable: Boolean,
        foreground: Boolean = false,
        networkChanged: Boolean = false,
    ) =
        synchronized(lock) {
            available = networkAvailable
            recovery?.invoke(networkAvailable, foreground, networkChanged)
        }

    /** 手动刷新复用当前认证上下文和唯一连接生命周期。 */
    fun refreshNow(): Boolean =
        synchronized(lock) {
            val callback = recovery ?: return@synchronized false
            callback(available, true, true)
            true
        }

    fun stop() =
        synchronized(lock) {
            closed = true
            shutdown?.invoke()
        }

    internal fun uploadTrace() = synchronized(lock) { traceUpload?.invoke() }

    internal fun acknowledgeNotification(id: String, revision: Long) =
        synchronized(lock) {
            acknowledgeChange?.invoke(id, revision)
        }

    private fun send(payload: String): Boolean =
        synchronized(lock) { !closed && activeSocket?.send(payload) == true }

    fun requestDetail(threadId: String, cursor: String? = null): String {
        val id = java.util.UUID.randomUUID().toString()
        check(
            send(
                json.encodeToString(
                    ClientDetailMessage(requestId = id, threadId = threadId, cursor = cursor)
                )
            )
        ) {
            "连接不可用"
        }
        return id
    }

    fun sendMessage(threadId: String, text: String): String {
        require(text.trim().length in 1..20000) { "MESSAGE_INVALID" }
        val id = java.util.UUID.randomUUID().toString()
        check(
            send(
                json.encodeToString(
                    ClientSendMessage(requestId = id, threadId = threadId, text = text.trim())
                )
            )
        ) {
            "连接不可用"
        }
        return id
    }

    fun submitInteraction(requestId: String, threadId: String, value: JsonElement): Boolean =
        send(
            json.encodeToString(
                InteractionSubmit(requestId = requestId, threadId = threadId, value = value)
            )
        )

    fun stream(): Flow<TaskState> = callbackFlow {
        var state = initialState.copy(connected = false, details = emptyMap(), results = emptyMap())
        val taskChanges =
            TaskChangeTracker(initialState, notificationBaseline, saveNotificationBaseline)
        var socket: WebSocket? = null
        var generation = 0L
        var retryAttempt = 0
        var retryJob: Job? = null
        var deadlineJob: Job? = null
        var deadline = 0L
        var permanentFailure = false
        var refreshRequested = false
        var traceUploadRunning = false
        lateinit var connect: () -> Unit

        fun invalidate() {
            generation++
            activeSocket = null
            deadlineJob?.cancel()
            deadlineJob = null
            socket?.cancel()
            socket = null
        }
        fun publish() {
            trySend(state)
        }
        fun scheduleTraceUpload() {
            if (traceUploadRunning || closed) return
            traceUploadRunning = true
            launch(Dispatchers.IO) {
                try {
                    delay(500) // 合并握手与突发事件的诊断，复用同一个上传任务。
                    val accessToken = token() ?: return@launch
                    val spans = traceLogger.pending()
                    if (spans.isEmpty()) return@launch
                    val body =
                        json
                            .encodeToString(TraceSpanBatch(spans = spans))
                            .toRequestBody("application/json".toMediaType())
                    val request =
                        Request.Builder()
                            .url("${baseUrl()}/codex-assistant/api/v4/traces/spans")
                            .header("Authorization", "Bearer $accessToken")
                            .post(body)
                            .build()
                    try {
                        traceClient.newCall(request).execute().use {
                            if (
                                it.isSuccessful &&
                                    isTraceReceipt(it.body?.string().orEmpty(), spans.size)
                            )
                                traceLogger.acknowledge(spans.map { span -> span.spanId }.toSet())
                        }
                    } catch (_: java.io.IOException) {}
                } finally {
                    synchronized(lock) { traceUploadRunning = false }
                }
            }
        }
        fun disconnected(reason: String) {
            invalidate()
            state =
                state.copy(
                    connected = false,
                    connectionStatus = if (available) "reconnecting" else "offline",
                    error = reason,
                    networkAvailable = available,
                    retryAtEpochMs = null,
                    isRefreshing = if (refreshRequested) false else state.isRefreshing,
                    refreshError = if (refreshRequested) reason else state.refreshError,
                )
            refreshRequested = false
            retryJob?.cancel()
            retryJob = null
            if (available && !permanentFailure && !closed) {
                val wait = (++retryAttempt).coerceAtMost(6) * 1000L
                val attemptGeneration = generation
                state =
                    state.copy(
                        retryAttempt = retryAttempt,
                        retryAtEpochMs = System.currentTimeMillis() + wait,
                    )
                retryJob = launch {
                    delay(wait)
                    synchronized(lock) {
                        if (
                            !closed &&
                                attemptGeneration == generation &&
                                available &&
                                !permanentFailure
                        ) {
                            retryJob = null
                            connect()
                        }
                    }
                }
            }
            publish()
        }
        fun armDeadline(at: Long) {
            deadlineJob?.cancel()
            deadline = at
            val attemptGeneration = generation
            deadlineJob = launch {
                delay((at - elapsed()).coerceAtLeast(0))
                synchronized(lock) {
                    if (
                        !closed &&
                            generation == attemptGeneration &&
                            !state.connected &&
                            !permanentFailure
                    )
                        disconnected("连接握手超时，正在恢复")
                }
            }
        }
        connect = connect@{
            if (closed || permanentFailure) return@connect
            retryJob?.cancel()
            retryJob = null
            invalidate()
            if (!available) {
                state =
                    state.copy(
                        connected = false,
                        networkAvailable = false,
                        connectionStatus = "offline",
                        error = "等待网络恢复",
                        retryAtEpochMs = null,
                    )
                publish()
                return@connect
            }
            val accessToken = token()
            if (accessToken == null) {
                permanentFailure = true
                state =
                    state.copy(
                        connected = false,
                        connectionStatus = "not_configured",
                        error = "请先配置访问 Token",
                        retryAtEpochMs = null,
                    )
                publish()
                return@connect
            }
            val attemptGeneration = generation
            val connectionTraceId = traceLogger.newTraceId()
            traceLogger.event("android.sync.connect", connectionTraceId)
            state =
                state.copy(
                    connected = false,
                    networkAvailable = true,
                    connectionStatus = "connecting",
                    error = null,
                    retryAtEpochMs = null,
                )
            publish()
            armDeadline(elapsed() + 25_000)
            val request =
                Request.Builder()
                    .url(
                        baseUrl().replaceFirst(Regex("^http"), "ws") +
                            "/codex-assistant/api/v4/stream"
                    )
                    .build()
            socket =
                sockets.newWebSocket(
                    request,
                    object : WebSocketListener() {
                        fun valid(ws: WebSocket) =
                            !closed && generation == attemptGeneration && socket === ws

                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            synchronized(lock) {
                                if (!valid(webSocket)) return@synchronized
                                armDeadline(minOf(deadline, elapsed() + 15_000))
                                state =
                                    state.copy(connectionStatus = "authenticating", error = null)
                                publish()
                                traceLogger.event("android.sync.authenticate", connectionTraceId)
                                if (
                                    !webSocket.send(
                                        json.encodeToString(ClientAuthMessage(token = accessToken))
                                    )
                                )
                                    disconnected("认证发送失败")
                            }
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            synchronized(lock) {
                                if (!valid(webSocket) || permanentFailure) return@synchronized
                                try {
                                    val messageObject = json.parseToJsonElement(text).jsonObject
                                    val messageType = messageObject["type"]?.jsonPrimitive?.content
                                    val messageVersion =
                                        messageObject["protocolVersion"]?.jsonPrimitive?.content
                                    if (messageVersion != PROTOCOL_VERSION) {
                                        permanentFailure = true
                                        state =
                                            state.copy(
                                                connected = false,
                                                connectionStatus = "protocol_error",
                                                error = "协议版本不受支持",
                                                retryAtEpochMs = null,
                                            )
                                        trySend(state)
                                        invalidate()
                                        return@synchronized
                                    }
                                    when (messageType) {
                                        "authenticated" -> {
                                            check(state.connectionStatus == "authenticating")
                                            traceLogger.event(
                                                "android.sync.authenticate",
                                                connectionTraceId,
                                            )
                                            scheduleTraceUpload()
                                            state =
                                                state.copy(
                                                    connectionStatus = "subscribing",
                                                    error = null,
                                                )
                                            trySend(state)
                                            webSocket.send(
                                                json.encodeToString(
                                                    ClientSubscribeMessage(after = state.cursor)
                                                )
                                            )
                                            traceLogger.event(
                                                "android.sync.subscribe",
                                                connectionTraceId,
                                            )
                                            scheduleTraceUpload()
                                        }
                                        "event" -> {
                                            val event =
                                                json.decodeFromString<EventMessage>(text).event
                                            if (event.sequence <= state.cursor) return@synchronized
                                            if (state.connected)
                                                taskChanges.event(
                                                    event.task,
                                                    event.trace.traceId,
                                                    elapsed(),
                                                )
                                            // 连接 span 只解释握手；事件 reducer 接续工作站上传的业务父节点。
                                            state =
                                                traceLogger.span(
                                                    "android.sync.event",
                                                    event.trace.traceId,
                                                    event.trace.spanId,
                                                ) {
                                                    state.copy(
                                                        cursor = event.sequence,
                                                        tasks = upsert(state.tasks, event.task),
                                                        taskChanges = taskChanges.changes,
                                                        error = null,
                                                        lastStateReceivedAtEpochMs =
                                                            System.currentTimeMillis(),
                                                        lastTraceId = event.trace.traceId,
                                                    )
                                                }
                                            scheduleTraceUpload()
                                            saveCursor(state.cursor)
                                            trySend(state)
                                        }
                                        "snapshot" -> {
                                            // 服务器会在记录删除/恢复后推送完整快照；
                                            // 已连接状态也必须接受它，不能把服务端清理误当成协议错误。
                                            check(
                                                state.connectionStatus == "subscribing" ||
                                                    state.connected
                                            )
                                            deadlineJob?.cancel()
                                            deadlineJob = null
                                            retryAttempt = 0
                                            activeSocket = webSocket
                                            val snapshot =
                                                json.decodeFromString<SnapshotMessage>(text)
                                            // 回放不会改动通知基线；用最终快照一次补齐断线期间的变化。
                                            taskChanges.snapshot(
                                                snapshot.tasks,
                                                connectionTraceId,
                                                elapsed(),
                                            )
                                            state =
                                                traceLogger.span(
                                                    "android.sync.snapshot",
                                                    connectionTraceId,
                                                ) {
                                                    state.copy(
                                                        connected = true,
                                                        connectionStatus = "connected",
                                                        retryAttempt = 0,
                                                        retryAtEpochMs = null,
                                                        interactions = emptyMap(),
                                                        interactionResults = emptyMap(),
                                                        cursor = snapshot.cursor,
                                                        taskChanges = taskChanges.changes,
                                                        tasks =
                                                            snapshot.tasks.sortedByDescending {
                                                                it.updatedAt
                                                            },
                                                        error = null,
                                                        lastConnectedAtEpochMs =
                                                            System.currentTimeMillis(),
                                                        lastStateReceivedAtEpochMs =
                                                            System.currentTimeMillis(),
                                                        isRefreshing = false,
                                                        refreshError = null,
                                                    )
                                                }
                                            refreshRequested = false
                                            scheduleTraceUpload()
                                            saveCursor(state.cursor)
                                            trySend(state)
                                        }
                                        "detail" -> {
                                            val detail = json.decodeFromString<DetailMessage>(text)
                                            // 仅保留最近 20 个单页回执，完整分页历史由可见详情拥有。
                                            state =
                                                state.copy(
                                                    details =
                                                        (state.details - detail.threadId +
                                                                (detail.threadId to detail))
                                                            .entries
                                                            .toList()
                                                            .takeLast(20)
                                                            .associate { it.toPair() }
                                                )
                                            trySend(state)
                                        }
                                        "result" -> {
                                            val result = json.decodeFromString<ResultMessage>(text)
                                            // StateFlow 允许合并相邻状态；回执必须积累到状态中，不能只存“最后一条”。
                                            state =
                                                state.copy(
                                                    results =
                                                        (state.results +
                                                                (result.requestId to result))
                                                            .entries
                                                            .toList()
                                                            .takeLast(1000)
                                                            .associate { it.toPair() }
                                                )
                                            trySend(state)
                                        }
                                        "interaction.request" -> {
                                            val interaction =
                                                json.decodeFromString<InteractionRequest>(text)
                                            state =
                                                state.copy(
                                                    interactions =
                                                        state.interactions +
                                                            (interaction.requestId to interaction)
                                                )
                                            trySend(state)
                                        }
                                        "interaction.result" -> {
                                            val result =
                                                json.decodeFromString<InteractionResult>(text)
                                            state =
                                                state.copy(
                                                    interactions =
                                                        if (result.status == "failed")
                                                            state.interactions
                                                        else state.interactions - result.requestId,
                                                    interactionResults =
                                                        (state.interactionResults +
                                                                (result.requestId to result))
                                                            .entries
                                                            .toList()
                                                            .takeLast(1000)
                                                            .associate { it.toPair() },
                                                )
                                            trySend(state)
                                        }
                                        "error" -> {
                                            val message = json.decodeFromString<ErrorMessage>(text)
                                            permanentFailure = true
                                            state =
                                                state.copy(
                                                    connected = false,
                                                    connectionStatus =
                                                        if (message.code == "auth_required")
                                                            "auth_failed"
                                                        else "protocol_error",
                                                    error = message.message,
                                                    retryAtEpochMs = null,
                                                )
                                            trySend(state)
                                            invalidate()
                                        }
                                        else -> throw IllegalArgumentException("未知协议消息")
                                    }
                                } catch (error: Exception) {
                                    permanentFailure = true
                                    state =
                                        state.copy(
                                            connected = false,
                                            connectionStatus = "protocol_error",
                                            error = error.message ?: "协议错误",
                                            retryAtEpochMs = null,
                                        )
                                    trySend(state)
                                    invalidate()
                                }
                            }
                        }

                        override fun onFailure(
                            webSocket: WebSocket,
                            t: Throwable,
                            response: Response?,
                        ) {
                            synchronized(lock) {
                                if (!valid(webSocket) || permanentFailure) return@synchronized
                                if (response?.code == 401 || response?.code == 403) {
                                    permanentFailure = true
                                    invalidate()
                                    state =
                                        state.copy(
                                            connected = false,
                                            connectionStatus = "auth_failed",
                                            error = "认证失败，请编辑连接",
                                            retryAtEpochMs = null,
                                        )
                                    publish()
                                } else disconnected("网络连接已断开")
                            }
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            synchronized(lock) {
                                if (valid(webSocket) && !permanentFailure)
                                    disconnected("服务连接已关闭，正在恢复")
                            }
                        }

                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                            synchronized(lock) {
                                if (valid(webSocket) && !permanentFailure)
                                    disconnected("服务连接已关闭，正在恢复")
                            }
                        }
                    },
                )
        }
        synchronized(lock) {
            check(shutdown == null) { "Repository already collected" }
            shutdown = {
                invalidate()
                retryJob?.cancel()
                retryJob = null
                recovery = null
                traceUpload = null
                acknowledgeChange = null
                client.dispatcher.cancelAll()
                client.connectionPool.evictAll()
                client.dispatcher.executorService.shutdown()
            }
            traceUpload = ::scheduleTraceUpload
            acknowledgeChange = { id, revision ->
                taskChanges.acknowledge(id, revision)
                state = state.copy(taskChanges = taskChanges.changes)
                publish()
            }
            recovery = { network, foreground, networkChanged ->
                val changed = state.networkAvailable != network
                state = state.copy(networkAvailable = network)
                if (!permanentFailure && !closed) {
                    if (foreground && networkChanged) {
                        refreshRequested = true
                        state = state.copy(isRefreshing = true, refreshError = null)
                        if (!network) disconnected("等待网络恢复") else connect()
                    } else if (!network) disconnected("等待网络恢复")
                    else if (
                        changed ||
                            networkChanged ||
                            foreground &&
                                (state.connected || socket == null || elapsed() >= deadline)
                    )
                        connect()
                }
                publish()
            }
            if (!closed) connect()
        }
        awaitClose {
            synchronized(lock) {
                closed = true
                shutdown?.invoke()
                shutdown = null
            }
        }
    }
        .conflate()

    /** 已排序列表中只移动变化项，避免每个事件对千条快照重新排序。 */
    private fun upsert(tasks: List<TaskSnapshot>, next: TaskSnapshot): List<TaskSnapshot> {
        val previous = tasks.indexOfFirst { it.id == next.id }
        if (previous >= 0 && tasks[previous] == next) return tasks
        val updated = tasks.toMutableList()
        if (previous >= 0) updated.removeAt(previous)
        var low = 0
        var high = updated.size
        while (low < high) {
            val middle = (low + high) ushr 1
            if (updated[middle].updatedAt >= next.updatedAt) low = middle + 1 else high = middle
        }
        updated.add(low, next)
        return updated
    }
}
