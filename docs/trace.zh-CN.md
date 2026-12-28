# Trace 设计与排障

服务端使用 OpenTelemetry SDK 的实例级 BasicTracerProvider、W3C propagator 和 BatchSpanProcessor；不注册全局 provider/context manager，不依赖 AsyncLocalStorage 或外部 Collector。桌面与 Android 使用轻量 span 记录器，发送相同严格 v3 结构。

## 链路

每轮 desktop.poll 为根；官方 RPC 是该轮的子 span。变化事件 desktop.event 继承轮询上下文，outbox 保存该事件上下文。desktop.upload 是事件子节点，其 W3C traceparent 传给 HTTP，使 http.post 继续上传链路；server.ingest 直接以载荷中的事件作为父节点。Android 的 android.sync.event 也以收到的事件 span 为父节点。HTTP 和 reducer 是同一 trace 中的不同分支，不能按时间顺序假定它们为逐级父子。

连接生命周期（WebSocket auth/subscribe、Android connect/authenticate/snapshot）使用独立连接 trace。服务端连接根上下文可无对应实体根 span；查询不保证是一棵无缺口树。断网、队列溢出、保留清理和客户端最终上传会导致缺段。业务状态和消息接受以业务回执为准，trace 不能证明执行完成。

Android通知增加 `android.sync.notification_post`（系统通知API调用耗时）与 `android.sync.notification_delivery`（事件/补齐快照接收到调用完成的本机耗时）。实时通知继承事件traceId，重连补报关联快照连接traceId；仅记录阶段、标识和非负latencyMs。通知结束后主动调度同一有界上传器。这能区分网络接收延迟和应用内等待，但不能证明系统已绘制通知或播放声音。

## 容量与故障隔离

|位置|策略|
|---|---|
|服务器 OTel|队列 2048；每批最多 256；250 ms 调度；每批一个 SQLite 事务|
|服务端直接上传|每请求最多 100 span，同时受 128 KiB body 限制；存储失败返回错误供客户端保留队列|
|桌面本地追加|等待队列 256，批量 64；溢出丢最旧诊断并计数；写入失败不抛给业务|
|桌面文件|state/outbox.json.trace.jsonl 与 .1，各最多约 5 MiB；只轮转诊断，绝不删除 outbox|
|桌面上传|内存 100；单独一个请求，5 秒 abort；按已确认 span ID 删除，停止时取消并等待；淘汰计数随后续桌面 span 上报|
|Android|待发队列 100、父节点索引 100；500 ms 合并，单独 IO 上传，15 秒总期限；失败保留有限队列|
|SQLite|按接收顺序保留最近 100000 条，启动及每 1000 次写入清理；health 报告当前数量和本进程累计清理数量；清理间隔最多多 999 条|

OTel exporter 失败累计到 health.traceFailedExports；桌面后续可上传 span 的 traceDropped 属性报告本地待写日志和待上传缓冲自上次报告以来的丢弃数。桌面 Trace 上传错误使用 desktop.trace_upload.error，并以 phase 区分请求与响应阶段；业务事件的 desktop.upload.error 区分请求、HTTP 响应和回执校验阶段。诊断失败不改变已提交业务事件的成功结果。OpenTelemetry BatchSpanProcessor 不提供队列丢弃计数的公开 API，因此当前不宣称 health 能观测其内部队列丢弃；该队列仍有界，容量和导出失败单独披露。查询 forceFlush 当前服务实例队列，但不能等待其他设备尚未上传的数据。SQLite 清理不主动 VACUUM，也不删除业务事件；累计清理值从服务进程启动后计数，重启后归零。

## 诊断安全

三端 span 只记录标识、计数与固定阶段。服务端 exporter、直接上传和桌面文件均执行 safeTraceSpan：数值字段仅接受数字，路由仅保留固定 API 模板，taskId 限制字符集，source/phase 使用有限枚举，未知名称降为 diagnostic，普通错误文本转为 OPERATION_FAILED。不能把 Token、命令、完整路径、正文、原始 stderr 放入属性。此规则限制结构和常见内容，并非任意秘密识别器；taskId 仍是关联标识。

span 包含 traceId（32 位小写十六进制）、spanId/可选 parentSpanId（16 位）、name、startedAt、endedAt、可选字符串 attributes。上传验证开始结束时间可解析且结束不早于开始；跨设备时钟仍可能偏移。

## 查询

```text
GET /codex-assistant/api/v4/traces/<traceId>?limit=1000
Authorization: Bearer <token>
```

limit 必须为 1–1000 的整数；非法参数 422，无记录 404。结果按服务端 SQLite 的持久到达顺序返回，而不是按客户端时间排序；这样客户端时钟偏移、相同时间戳和异步批次不会改变诊断顺序。返回顺序仍不是拓扑排序，必须先按 spanId/parentSpanId 建立关系，再结合设备时钟和异步批次分析。HTTP 接收延迟、outbox 等待和设备离线是不同阶段，不要只相减两个跨设备时间。

桌面 `desktop.poll` 汇总记录线程数、rollout 路径缺失/未找到事件/读取失败/追赶中次数，以及 thread/goal/turns/items 详情 RPC 的分项失败数；只记录计数，不记录会话路径、原始错误或内容。用于区分缺少输入文件、冷启动追赶和局部详情超时。

排查顺序：任务 status/freshness/error → 当前连接与 outbox → `desktop.poll` 的 lifecycle 与详情失败计数 → 事件 traceId → poll/RPC/event/upload/http/ingest/reducer 分支。ACTIVE_EVIDENCE_EXPIRED 表示生命周期证据过期，与 Trace 存储失败无关。分享现场前检查本地业务配置和日志是否含秘密。

## RPC 故障与离线分析

app-server RPC 记录 `outcome=success/error`、单调时钟计算的 `latencyMs`。失败只使用本机固定分类（超时、进程退出、停止、启动失败、其余 RPC 错误），不上传官方错误正文；旧记录没有 outcome 时不能推断成功。初始化失败纳入轮询重试，`desktop.poll.error` 在失败轮次也通过独立上传器尝试发送。

桌面与 Android 只有收到严格的 `{accepted:true,count:本批数量}` 才移除上传队列中的对应 span。空响应、错误数量或未知字段不是确认；桌面以 `phase=receipt` 记录该故障。诊断故障仍不改变业务提交结果。

离线运行 `node scripts/analyze-trace.mjs <trace.jsonl> [trace.jsonl.1]`，输出 JSON 汇总：输入摘要、有效/坏行、每类调用次数、耗时直方图、错误及缺少 outcome 数、采集失败计数和未找到的父节点数。它只读文件，不输出任务标识、正文或原始错误；关联索引最多十万项，超过后显式标为截断。日志正在轮转时两份文件可能不属于同一时刻，严谨比较应由用户先导出稳定副本。父节点缺失也可能来自正常轮转或延迟上传，不能当成业务失败。

## 已有 Trace 证据与判断边界

已保存的离线汇总（2026-10-23）：两份轮转文件合计有效记录 27,568、坏行 0、重复 span 0、未解析父节点 0。RPC 记录中所有旧 `app_server.*` span 均缺少 `outcome`（5392 thread_read、5394 thread_items_list、5393 thread_turns_list、5394 thread_goal_get、3196 thread_list）；这些记录产生于 outcome 字段尚未落地的历史实现，因此既不能据此认定 RPC 全部成功，也不能把“没有 error”当作成功。父子完整和输入记录有效只证明该次离线汇总能解析这两份文件，不证明跨轮转日志或全链路采样无缺失。

历史样本中，单次 `thread_goal_get` 最长 2356ms，`thread_turns_list` 1783ms、`thread_items_list` 1686ms；这提示诊断/页面响应可能受较慢官方读取影响，但它们是旧轮转窗口中的单次最大值，不代表当前 p95、可复现故障或持续退化。当前代码需结合新增的固定 `outcome`、单调 `latencyMs` 和同一稳定时间窗再判断趋势。当前机器的工作目录没有可安全读取的活动用户 JSONL Trace；不接触或导出用户目录中的凭据、会话或日志来补样本。
