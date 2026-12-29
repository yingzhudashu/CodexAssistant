# Desktop 会话消息发送合同

本机读取和写入通道的所有权分别管理，读取到其他进程的回合不代表取得写入权。

## 数据流与责任

Android → 已认证 WebSocket → 服务端唯一工作站控制器 → Monitor → Codex Desktop 本机 app-tools 管道 → 目标 threadId。Windows 本机发送从同一 Monitor 入口进入。独立 app-server 仅用于读取、状态采集及它自己收到的交互请求，不再创建、恢复或 steer 消息回合。运行中如何排队/steer 由 Desktop 处理，不创建持久化业务队列或审批；服务端仅在工作站短暂重连期间暂存尚未派送的请求，规则见下文。

本机证据为 2026-12-27 对当前 Codex Desktop 的只读命名管道和 `tools/list` 检查：现行发送工具暴露在 `codex-app-tools-<UUID>` 管道中，namespace 为 `codex_app`，工具名为 `send_message_to_thread`，必需参数为 `threadId` 和 `prompt`。该本机接口非公开稳定 API；上线验收必须验证实际 Desktop 版本。

2026-12-29 用户指定唯一测试会话“测试会话”并明确允许测试发送。该会话通过精确标题只读匹配且唯一后，先由本机 Codex app 工具完成一次验收；随后本项目 `CodexDesktopHost` 也通过当前 app-tools 管道对该会话执行一次验收，目标回合完成并回复“已收到”。两次测试均未自动重发。项目宿主的新增 `callerSource=codex` 和 `hostId=local` 已由第二次实测覆盖。该项验证本机 Desktop Host 写入及接收，不证明手机→服务器→Windows Desktop 转发链路，也未操作物理手机。

## 本机协议

枚举当前 Windows 用户可访问的 `codex-app-tools-<UUID>` 命名管道，以 `tools/list` 检查 namespace=`codex_app`、name=`send_message_to_thread`。旧 `codex-browser-use-*` 是不同用途的管道，不作为发送宿主。匹配不依赖枚举顺序：只有一个匹配者才能发送；多个匹配者明确报错，避免发给错误实例。无匹配者会在最多 4 次、间隔 500 ms 的只读发现窗口内等待；仍无匹配者才显示“工作站已连接服务，但本机 Codex Desktop 消息通道未就绪；请保持 Codex Desktop 运行后重试”。不增加管道配置项。

帧为 4 字节小端长度加 UTF-8 JSON-RPC 2.0；单帧最多 8 MiB。连接和只读发现请求各最多 2 秒；消息调用最多 10 秒。并发请求共享连接 Promise，以数值 RPC id 关联回复，处理分片、连续帧、无效 JSON、超长响应、断开与关闭。发现完成后关闭非选中连接；停止 Monitor 关闭全部连接。

本地宿主调用包含 `namespace=codex_app`、`tool=send_message_to_thread`、受限 `arguments`、`callerSource=codex`、`hostId=local`、随机 callId/mcp-turnId 与目标 threadId。缺少 `callerSource` 的只读诊断返回 `-32602`；加入该字段后，真实唯一目标会话的单次项目发送已成功并收到完成确认。消息正文去首尾空白且最多 20000 UTF-16 代码单元。响应必须满足实际工具结果合同才可确认接受；错误正文不透传。

超时、断线或坏响应可能发生在消息已经写入之后，显示“结果尚未确认，请读取回合摘要核实。消息不会自动重发。”。立即丢弃旧连接，绝不重放该次写入；下一次用户主动发送重新发现。任何错误都不泄漏管道、内部路径、原始错误或正文。项目宿主单测和指定测试会话的本机写入均已通过；剩余链路门仅是手机→服务器→Windows Desktop，不能由本机直连测试替代。

## 控制通道就绪与状态

Desktop 完成 `auth`、`subscribe` 后发送 `role=desktop`。服务端只有在接受唯一工作站控制器登记时才返回 `desktop.ready`；收到该确认前，Windows 不把手机消息转发显示为可用。第二个控制端仍被拒绝。控制连接每15秒发送一次WebSocket心跳，10秒未收到Pong即关闭当前连接，按1–6秒退避重新认证、订阅和登记。

手机发送消息或读取详情时若服务端暂时找不到可用控制器，请求在内存中等待7秒期限，以覆盖桌面重连退避的6秒上限；共享请求管理器每1秒扫描一次，实际超时响应可能晚一个扫描周期，事件循环拥塞时还会延迟。控制端重新完成登记后，服务端只派送一次；手机连接在派送前关闭则取消请求，超时返回“工作站未连接”。等待项与已派送请求共用256项总上限。请求派送后仍按原规则等待最多30秒回执；控制端在派送后断开时，结果视为未确认，不转发给重连后的控制端，不自动重发。

采集同步状态与手机消息控制通道状态独立展示。`workstation.status.ready` 只表示本机 app-server 已初始化，不能代替 `desktop.ready`。Android 只在收到与自身 `requestId`、`threadId` 匹配的 `result` 后结束发送等待；120秒无回执只显示结果未确认，保留草稿且不自动重发。

## 回执与界面

当前协议为 codex-assistant.v4 / SQLite schema 7。result 字段固定 type、protocolVersion、requestId、threadId、status，可选 error；status 只有 started（Desktop 已接受）与 failed（未获得成功确认）。消息回执不含回复流、回合完成状态或正文。任务本身的 completed 和 latestTurn 不变，三端须同步升级，不提供兼容映射。

started 是本次发送请求的终态，不能说明任务已开始或已完成。服务端收到回执立即释放路由；Android 清除本次 sending、清空本次未更改的草稿、恢复发送按钮，显示“Codex Desktop 已接受消息，可继续发送；进展请查看回合摘要”。Windows 相同。提交期间禁止重复点击；失败保留草稿；用户在提交期间编辑的新草稿不能被旧回执清除。页面退出和断线均不自动重发写入。

Desktop 通道没有承诺返回实际 turnId 或回合事件流，因此不能用独立 app-server 的同线程通知关联本次消息，也不能以超时伪造回合失败。会话状态和回合摘要沿独立读取链路更新。服务端 30 秒路由期限后返回未确认结果；Android 另设 120 秒本地兜底期限，仅结束等待并提示结果不确定。服务端断开仅使仍未确认的请求失败，不能覆盖已经 started 的回执。

Windows workstation.status.ready 仍表示采集器 app-server 就绪，不代表 Desktop 发送通道可用；每次发送均检查通道，错误就地显示。Desktop 自己拥有的选项/审批仍需在 Desktop 回答，本次发送通道没有提供审批所有权转移能力。

## 验收门

必须覆盖：真实 Desktop 活动会话的消息接收；连续发送；无宿主与多个宿主；工具拒绝；分片/多帧/无效帧；并发连接与关闭；丢回执后无自动重发；独立 app-server 通知不得生成虚假回执；started 后手机可再次发送且断线不覆盖成功；两端失败与编辑中草稿保留。本轮未操作物理手机；厂商保活、硬件通知声音和真实移动网络切换未验证。
