# 运维与故障处理

## 配置

服务运行于专用 codexassistant 用户，release 目录 `/opt/codex-assistant/releases/<id>`，current 指向活动 release，状态目录 `/var/lib/codex-assistant`。环境文件 `/etc/codex-assistant/codex-assistant.env` 权限 0600；Token 不写入文档或日志。

|变量|默认值|用途|
|---|---|---|
|CODEX_ASSISTANT_HOST|127.0.0.1|监听地址|
|CODEX_ASSISTANT_PORT|3240|HTTP/WS 共用端口|
|CODEX_ASSISTANT_STATE_DIR|/var/lib/codex-assistant|独立 SQLite 目录；Windows 开发显式覆盖|
|CODEX_ASSISTANT_ACCESS_TOKEN|无|少于 16 字符拒绝启动|

Nginx 保留 /codex-assistant 前缀并升级 stream；配置模板见[部署说明](../deploy/README.md)。staging 用独立端口 3241、目录、域名和 Token。生产 unit 资源限制与开发压力进程不是同一环境。

```bash
systemctl status codex-assistant.service --no-pager
curl -fsS http://127.0.0.1:3240/codex-assistant/health
journalctl -u codex-assistant.service --since '10 minutes ago'
nginx -t
```

health 只证明服务响应；上线还须验证桌面上传、手机 snapshot 和一次明确授权的控制链路。CPU 指标是进程累计微秒，比较相邻采样；RSS 看预热后的趋势。traceFailedExports 是服务端批导出失败次数，traceUploadFailures 是客户端直传 Trace 的存储失败次数，metrics.tracePrunedSpans 是本进程累计清理数，metrics.traceSpanCount 是当前保留数量。traceDropped 属性由桌面 span 上报本地诊断队列丢弃增量；它不包括 OpenTelemetry SDK 内部无法从公开接口读取的队列丢弃。所有计数都不能推断业务事件丢失。

## 定位顺序

|现象|检查与处理|
|---|---|
|手机没有新任务|核对桌面采集、outbox、HTTP 鉴权、服务 tasks/cursor、手机连接状态；桌面 connected 不保证 outbox 已排空|
|Android 离线|区分无默认网络、握手中、重试、认证错误、协议错误及同步服务停止；不要统一重置 Token|
|Android后台通知迟到|先按[当前发布说明](release.zh-CN.md)核对安装版本，再检查通知权限、提醒渠道、电池优化和后台同步状态；按下文Trace区分接收延迟与通知提交延迟|
|GitHub已发行但客户端未提示更新|客户端只读取自己配置的服务器联合清单；GitHub附件和私人服务器清单分别发布。服务器部署也不会替用户安装客户端|
|认证/协议错误|停止无意义重连，编辑有效配置后重新认证|
|工作站未连接|服务端先给桌面控制通道7秒重连期限（按1秒周期扫描，拥塞时可能更晚）；仍失败时检查 Windows 托盘/连接诊断中的“手机消息转发”状态和唯一 `desktop.ready` 控制器。手机网络已连通不代表工作站控制器在线|
|消息超时|先读回合摘要核实。宿主 10 秒、服务路由 30 秒；未知结果不自动重发|
|历史任务看似运行|检查 freshness、官方运行态及 ACTIVE_EVIDENCE_EXPIRED；notLoaded 不是 idle，文件证据也不是进程存活证明|
|OUTBOX_INVALID|退出工作站并保留现场，从同一设备的有效当前格式备份恢复；禁止删队列后沿用旧 deviceId 从序号 1 上传|
|SCHEMA_MISMATCH|保留当前服务和原库，停止此次升级并核对匹配版本；禁止空库替换或兼容读取。仅对已备份的schema6按发布步骤执行一次v6→v7归档整理|
|频繁 WS 重连|检查证书、反代 upgrade/超时、慢消费者背压与设备网络；完整快照负责恢复当前状态|
|Trace 查不到|核对 ID、客户端待发队列、导出失败与保留窗口；等待最终上传后再查，不以诊断缺段认定业务失败|

## 备份与容量

schema 7 的表为 devices、task_events、tasks、trace_spans、record_archive、record_archive_events、record_suppressions。升级schema6前，先停服务并把 SQLite、WAL、SHM作为一个状态集合备份；恢复前保持版本匹配并再次备份现场。首次schema6→7启动会将任务快照及其事件历史原样移入恢复归档，不丢弃历史；活动记录按服务端接收/更新时间保留30天，归档和用户删除记录自归档起30天可恢复，过期后清除归档内容。普通删除只影响服务器副本；suppression只保留最小设备/任务标识，避免工作站持续采集时删除记录自动重现，用户恢复后移除。

Trace 仍按既有数量上限保留；任务归档每分钟清理，启动时也清理。Bearer API 路由和分页参数见[协议](protocol.zh-CN.md#服务端记录生命周期)。永久清空回收站不可恢复；客户端本地清理/恢复与这些服务端API隔离，尚未实现。SQLite 清理后已分配页可复用，不会自动缩小文件。

Windows userData 中 connection.json 保存加密凭据，state/outbox.json 保存序号/待发事件。两者关联设备身份，应一起备份。诊断 JSONL 可轮转丢弃，业务 outbox 不可随意删除。旧格式直接拒绝；文档不提供迁移脚本。Android 凭据无法解密时清除不可恢复 Token/cursor 并重新配置。

## Android 生命周期

Activity 和前台服务共同拥有一个连接。回前台及默认网络变化主动恢复；无网络暂停拨号，只有 snapshot 确认连接。认证/协议错误要求编辑配置。拒绝通知权限不等于订阅失败，关闭提醒渠道不等于停止同步。

持续实时通知使用声明具体用途的specialUse前台服务，由用户打开应用启动。设置→通知显示后台服务、实时连接、最近收到状态时间、任务通知渠道、Doze与电池优化状态；可主动申请后台持续连接。通知比较基线跨进程保存为不含任务正文的SHA-256指纹，重启后首个快照会补发未确认的最终变化；通知权限/渠道关闭时不确认基线，后续状态更新可重试。未豁免时息屏网络仍可能受Doze限制，厂商自启动/后台权限需按设备设置。亮屏或退出休眠会主动校准连接；用户强行停止应用后需重新打开。

通知延迟先区分事件未收到还是系统通知未更新：对照事件的android.sync.event与android.sync.notification_delivery同trace记录。断线期间变化在快照恢复后补报最新状态；通知发送按300ms间隔合并，避免系统丢弃突发更新。短时CPU锁只覆盖通知队列处理，空闲后释放。厂商锁屏、电池策略、实际声音仍须逐设备验证。

发布和失败回滚见[发布说明](release.zh-CN.md)。`npm run clean` 只清理开发生成物，不能用来恢复生产状态。
