package site.codexassistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.os.PowerManager
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

/** 应用级连接所有权：可见 Activity 和前台服务共享唯一 WebSocket。 */
class SyncCoordinator(context: Context) {
    private val appContext = context.applicationContext
    private val localRecordStore = LocalRecordStore(appContext)
    private val credentials = CredentialStore(appContext)
    private val serverRecordApi = ServerRecordApi(credentials)
    private val mediaClient = MobileMediaClient(credentials)
    private val connectivity = appContext.getSystemService(ConnectivityManager::class.java)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutableState = MutableStateFlow(TaskState())
    internal val traceLogger = TraceLogger()
    private var job: Job? = null
    @Volatile private var repository: TaskRepository? = null
    private var visible = false
    private var hasBeenForeground = false
    private var service: Any? = null
    private var background = "stopped"
    private var network: Network? = null
    private var callback: ConnectivityManager.NetworkCallback? = null
    private var wakeReceiver: BroadcastReceiver? = null

    init {
        scope.launch {
            try {
                val active = localRecordStore.active()
                val archived = localRecordStore.archived()
                synchronized(this@SyncCoordinator) {
                    mutableState.value =
                        mutableState.value.copy(localRecords = active, localArchive = archived)
                }
            } catch (error: Exception) {
                synchronized(this@SyncCoordinator) {
                    mutableState.value =
                        mutableState.value.copy(
                            localRecordError = "手机本地记录读取失败：${error.message ?: "存储不可用"}"
                        )
                }
            }
        }
    }

    fun state(): StateFlow<TaskState> = mutableState.asStateFlow()

    internal fun localDelete(taskId: String): Boolean =
        synchronized(this) {
            val changed = localRecordStore.delete(taskId)
            publishLocalRecords()
            changed
        }

    internal fun localClear(): Int =
        synchronized(this) {
            val count = localRecordStore.clear()
            publishLocalRecords()
            count
        }

    internal fun localRestore(archiveId: Long): Boolean =
        synchronized(this) {
            val changed = localRecordStore.restore(archiveId) != null
            publishLocalRecords()
            changed
        }

    internal fun localClearArchive(): Int =
        synchronized(this) {
            val count = localRecordStore.clearArchive()
            publishLocalRecords()
            count
        }

    private fun publishLocalRecords() {
        mutableState.value =
            mutableState.value.copy(
                localRecords = localRecordStore.active(),
                localArchive = localRecordStore.archived(),
                localRecordError = null,
            )
    }

    internal suspend fun loadServerArchive(beforeId: String?): ServerArchivePage =
        serverRecordApi.archive(beforeId)

    internal suspend fun deleteServerRecord(taskId: String): Int =
        serverRecordApi.deleteTask(taskId)

    internal suspend fun clearServerRecords(): Int = serverRecordApi.clearTasks()

    internal suspend fun restoreServerRecord(archiveId: Long): TaskSnapshot =
        serverRecordApi.restore(archiveId)

    internal suspend fun clearServerArchive(): Int = serverRecordApi.clearArchive()

    internal suspend fun downloadMedia(media: MediaAttachment): ByteArray =
        mediaClient.download(media)

    internal suspend fun saveMedia(media: MediaAttachment): java.io.File =
        mediaClient.saveToCache(appContext, media)

    internal fun uploadTrace() {
        repository?.uploadTrace()
    }

    @Synchronized
    internal fun acknowledgeNotification(epoch: Long, id: String, revision: Long) {
        if (mutableState.value.connectionEpoch == epoch)
            repository?.acknowledgeNotification(id, revision)
    }

    @Synchronized
    fun foreground() {
        traceLogger.event("android.lifecycle.foreground")
        val returning = hasBeenForeground && !visible
        visible = true
        hasBeenForeground = true
        start()
        refreshNetwork(returning)
    }

    @Synchronized
    fun background(changingConfiguration: Boolean) {
        if (changingConfiguration) return
        traceLogger.event("android.lifecycle.background")
        visible = false
        stopIfUnowned()
    }

    @Synchronized
    fun serviceStarted(owner: Any) {
        traceLogger.event("android.service.started")
        service = owner
        background = "running"
        mutableState.value = mutableState.value.copy(backgroundSyncStatus = background)
        start()
    }

    @Synchronized
    fun serviceStopped(owner: Any) {
        if (service !== owner) return
        traceLogger.event("android.service.stopped")
        service = null
        background = "stopped"
        mutableState.value = mutableState.value.copy(backgroundSyncStatus = background)
        stopIfUnowned()
    }

    @Synchronized
    fun serviceUnavailable() {
        if (service == null) {
            background = "unavailable"
            mutableState.value = mutableState.value.copy(backgroundSyncStatus = background)
        }
    }

    fun ensureForegroundService() {
        if (CredentialStore(appContext).token() == null) return
        try {
            ContextCompat.startForegroundService(
                appContext,
                Intent(appContext, SyncForegroundService::class.java),
            )
        } catch (_: IllegalStateException) {
            serviceUnavailable()
        } catch (_: SecurityException) {
            serviceUnavailable()
        }
    }

    private fun refreshNetwork(foreground: Boolean = false) {
        val current = currentNetwork()
        updateNetwork(current, foreground)
    }

    /**
     * activeNetwork 只代表系统选出的默认网络；在未通过外网探测、企业门户或本地回环 验收环境中，它可能暂时为空，但 allNetworks 仍会列出已经建立的链路。同步连接
     * 的可用性应由 WebSocket 实际握手决定，不能把“未验证互联网”误判成“没有网络”。
     */
    private fun currentNetwork(): Network? =
        currentOrConnectedNetwork(connectivity.activeNetwork, connectivity.allNetworks)

    private fun updateNetwork(next: Network?, foreground: Boolean = false) {
        val changed = network != next
        network = next
        mutableState.value = mutableState.value.copy(networkAvailable = next != null)
        repository?.recover(next != null, foreground, changed)
    }

    private fun start() {
        if ((!visible && service == null) || job?.isActive == true) return
        val credentials = CredentialStore(appContext)
        if (credentials.token() == null) {
            mutableState.value =
                mutableState.value.copy(connectionStatus = "not_configured", error = "请先配置访问 Token")
            return
        }
        if (callback == null) {
            val listener =
                object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(n: Network) {
                        synchronized(this@SyncCoordinator) {
                            if (callback === this) updateNetwork(n)
                        }
                    }

                    override fun onLost(n: Network) {
                        synchronized(this@SyncCoordinator) {
                            if (callback === this && network == n) updateNetwork(null)
                        }
                    }
                }
            callback = listener
            connectivity.registerDefaultNetworkCallback(listener)
        }
        if (wakeReceiver == null) {
            val listener =
                object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        synchronized(this@SyncCoordinator) {
                            // 退出休眠不一定伴随默认网络切换，主动校准可能已失效的旧TCP连接。
                            if (
                                wakeReceiver === this &&
                                    !appContext
                                        .getSystemService(PowerManager::class.java)
                                        .isDeviceIdleMode
                            ) {
                                refreshNetwork(foreground = true)
                            }
                        }
                    }
                }
            wakeReceiver = listener
            ContextCompat.registerReceiver(
                appContext,
                listener,
                IntentFilter().apply {
                    addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
                    addAction(Intent.ACTION_SCREEN_ON)
                },
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
        }
        network = currentNetwork()
        val initial =
            mutableState.value.copy(
                cursor = credentials.cursor(),
                networkAvailable = network != null,
                backgroundSyncStatus = background,
                connected = false,
            )
        mutableState.value = initial
        val next = TaskRepository(credentials, initial, traceLogger)
        repository = next
        job = scope.launch {
            next.stream().collect { incoming ->
                synchronized(this@SyncCoordinator) {
                    if (repository === next) {
                        var localError: String? = null
                        try {
                            localRecordStore.remember(incoming.tasks)
                        } catch (error: Exception) {
                            localError = "手机本地记录写入失败：${error.message ?: "存储不可用"}"
                        }
                        mutableState.value =
                            incoming.copy(
                                backgroundSyncStatus = background,
                                networkAvailable = network != null,
                                localRecords =
                                    runCatching { localRecordStore.active() }
                                        .getOrElse {
                                            localError = "手机本地记录读取失败：${it.message ?: "存储不可用"}"
                                            emptyList()
                                        },
                                localArchive =
                                    runCatching { localRecordStore.archived() }
                                        .getOrDefault(emptyList()),
                                localRecordError = localError,
                            )
                    }
                }
            }
        }
    }

    private fun stopIfUnowned() {
        if (!visible && service == null) stop()
    }

    private fun stop() {
        repository?.stop()
        repository = null
        job?.cancel()
        job = null
        callback?.let { connectivity.unregisterNetworkCallback(it) }
        callback = null
        wakeReceiver?.let { appContext.unregisterReceiver(it) }
        wakeReceiver = null
        mutableState.value =
            mutableState.value.copy(
                connected = false,
                connectionStatus = "offline",
                retryAtEpochMs = null,
                error = "同步服务已停止，打开应用后恢复",
                backgroundSyncStatus = background,
            )
    }

    @Synchronized
    fun restart() {
        stop()
        mutableState.value =
            TaskState(
                connectionEpoch = mutableState.value.connectionEpoch + 1,
                cursor = CredentialStore(appContext).cursor(),
                backgroundSyncStatus = background,
            )
        start()
    }

    fun requestDetail(threadId: String, cursor: String? = null): String =
        repository?.requestDetail(threadId, cursor) ?: error("连接不可用")

    fun sendMessage(threadId: String, text: String): String =
        repository?.sendMessage(threadId, text) ?: error("连接不可用")

    fun submitInteraction(
        requestId: String,
        threadId: String,
        value: kotlinx.serialization.json.JsonElement,
    ): Boolean = repository?.submitInteraction(requestId, threadId, value) == true

    @Synchronized
    fun refreshNow(): Boolean {
        traceLogger.event("android.refresh.manual")
        val active = repository ?: return false
        mutableState.value = mutableState.value.copy(isRefreshing = true, refreshError = null)
        val accepted = active.refreshNow()
        if (!accepted)
            mutableState.value =
                mutableState.value.copy(isRefreshing = false, refreshError = "同步尚未启动，请稍后重试")
        return accepted
    }
}
