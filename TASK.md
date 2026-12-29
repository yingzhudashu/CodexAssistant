# CodexAssistant 成品审查、优化与发布

## 目标与授权

完成前后端体验优化、Trace 与数据链路审查、记录生命周期、媒体中继、文档整理、性能/稳定性测试和发布验收。用户已明确授权：整理服务器超过 30 天的历史数据、部署服务、更新服务器安装包、更新本机 Windows 桌面端，并在验收通过后推送本地仓库。真实生产业务写入仅限用户指定的“测试会话”；不自动重发消息，不生成替代 Android 签名。

## 当前绑定对象

- 工作副本：`D:\AIhub\CodexAssistant`
- 服务器 SSH 别名：本机 SSH 配置中的 `robotclaw-server`
- 协议：`codex-assistant.v4`
- SQLite schema：`7`
- Windows：`2.0.28`
- Android：`2.0.26` / `versionCode=29`

## 本轮已完成

- 修复 Codex Desktop 管道发现：识别当前 `codex-app-tools-<UUID>`，校验 `codex_app/send_message_to_thread`，短暂启动窗口内只重试只读发现，不重放消息写入；调用携带 `callerSource=codex`、`hostId=local`。
- 手机发送失败提示改为区分工作站控制器未就绪、Desktop 拒绝和结果未确认；失败保留草稿，禁止自动重复发送。
- 桌面与 Android 详情页突出回合正文和当前进展，收缩重复标题/控制项；桌面支持搜索命中高亮、结果数和无匹配原因。
- 小附件通过工作站中继到服务端短时缓存；桌面在详情加载后保存为本地 Blob，Android 对可见附件保存到应用缓存文件后再渲染。图片内联预览，视频/音频原生播放，其它文件交系统应用打开。
- Android Markdown 链接和裸 URL 使用 `LinkMovementMethod`/`LinkifyCompat` 可点击；桌面链接通过安全 IPC 在系统浏览器打开。普通网页 URL 不进行任意网络抓取，只有明确类型化的媒体附件进入本地缓存。
- 服务器 schema6→7 一次性历史整理、删除抑制、30 天活动保留、30 天内归档恢复、手机/服务器记录独立管理和 Trace 链路均已实现。

## 验收证据

- Node：28 个测试文件、110 项通过；`npm run build` 通过。
- 格式/文档/隐私/设计：`npm run check:format`、`check:docs`、`check:privacy`、`check:design` 和 `python docs/frontend-design/validate.py` 通过（13 屏、31 动作、59 图、`issues=[]`）。
- Electron smoke：`errors=[]`；消息接受/失败草稿保护、连接代次隔离、搜索、Markdown 安全渲染、媒体自动本地 Blob、预览、离开详情清理、1000 条列表（约 91 ms）和窄窗布局均通过。
- Android：`checkKotlinFormat`、40 项 `testDebugUnitTest`、`assembleDebug`、`lintDebug` 通过；Release `assembleRelease` 与 `apksigner verify` 通过，历史签名证书一致。
- 性能短测：ingest p95 `1.11 ms`，并发 p95 `15.63 ms`，查询 p95 `1.68 ms`，事件循环 p95 `28.02 ms`，RSS 增量约 `50.87 MiB`，单核 CPU `67.80%`，脚本 `passed=true`。
- 服务器：release `20261229011145-f87f66bf562f` 已部署；systemd `active`、`NRestarts=0`、schema `7`、SQLite `integrity=ok`；公网 health、认证、任务快照、Trace、参数校验和订阅释放只读验收通过。
- 服务器下载清单已同步 Windows `2.0.28` 和 Android `2.0.26/code29`；已完成公网完整下载、大小、缓存和 SHA-256 校验。已用用户授权的“测试会话”验证 Desktop 管道发送，收到 `HOST_SEND_ACCEPTED`。
- 本机 Windows 桌面端覆盖安装退出码 `0`，安装版本 `2.0.28.0`，路径为 `C:\Users\16785\AppData\Local\Programs\CodexAssistant\CodexAssistant.exe`。

## 清理与限制

- `%TEMP%\codexassistant-frontend-acceptance` 已删除并复核不存在；仓库不保留测试安装包、Token、私钥、数据库或过程日志。
- 物理 Android/OEM、息屏/电池/移动网络及真实设备媒体编解码仍没有可连接设备，已通过专用 AVD/自动化验收但不能把模拟器结果写成真机结果。
- 普通外部网页链接按安全设计交系统浏览器打开；本地缓存展示范围是服务端明确类型化且不超过大小上限的图片/音频/视频/文件附件。

## 状态

代码、文档、构建和部署验收已完成；本轮改动已提交到本地 Git 仓库。除真实设备条件外没有可安全继续的工程遗留项。
