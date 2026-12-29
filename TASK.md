# CodexAssistant 成品审查、优化与发布

## 目标与授权

完成前后端体验优化、Trace 与数据链路审查、记录生命周期、媒体中继、文档整理、性能/稳定性测试和发布验收。用户已明确授权：整理服务器超过 30 天的历史数据、部署服务、更新服务器安装包、更新本机 Windows 桌面端，并在验收通过后推送本地仓库。真实生产业务写入仅限用户指定的“测试会话”；不自动重发消息，不生成替代 Android 签名。

## 当前绑定对象

- 工作副本：`D:\AIhub\CodexAssistant`
- 服务器 SSH 别名：本机 SSH 配置中的 `robotclaw-server`
- 协议：`codex-assistant.v4`
- SQLite schema：`7`
- Windows：`2.0.30`
- Android：`2.0.29` / `versionCode=32`

## 本轮已完成

- 修复 Codex Desktop 管道发现：识别当前 `codex-app-tools-<UUID>`，校验 `codex_app/send_message_to_thread`，短暂启动窗口内只重试只读发现，不重放消息写入；调用携带 `callerSource=codex`、`hostId=local`。
- 手机发送失败提示改为区分工作站控制器未就绪、Desktop 拒绝和结果未确认；失败保留草稿，禁止自动重复发送。
- 桌面与 Android 详情页突出回合正文和当前进展，收缩重复标题/控制项；桌面支持搜索命中高亮、结果数和无匹配原因。
- 小附件通过工作站中继到服务端短时缓存；桌面在详情加载后保存为本地 Blob，Android 对可见附件保存到应用缓存文件后再渲染。图片内联预览，视频/音频原生播放，其它文件交系统应用打开。
- Android Markdown 链接和裸 URL 使用 `LinkMovementMethod`/`LinkifyCompat` 可点击；桌面链接通过安全 IPC 在系统浏览器打开。普通网页 URL 不进行任意网络抓取，只有明确类型化的媒体附件进入本地缓存。
- 服务器 schema6→7 一次性历史整理、删除抑制、30 天活动保留、30 天内归档恢复、手机/服务器记录独立管理和 Trace 链路均已实现。

## 本轮新增修复（已发布并验收）

- Android 合成 AVD smoke 已完整通过，结果 `artifacts/acceptance/android-smoke.json`：交互、摘要、应用内 HTTP 预览、图片/文本本地预览、附件重试、消息回执、草稿保留与设置页共 8 项全为 `true`。仅使用合成服务，不发送真实用户会话消息。
- 修复 Android acceptance 脚本的失效控件序号和旧按钮名；四个临时失败截图已清理，最终截图和结果 JSON 保留在忽略的 `artifacts/acceptance`。
- Node 全量测试 `28` 文件/`119` 项通过；构建、格式、文档、隐私、设计契约和设计规格校验通过。Android `checkKotlinFormat`、`testDebugUnitTest`、`assembleDebug`、`lintDebug` 和签名 Release 构建通过。
- Windows `2.0.30` 安装器已构建并覆盖安装到 `%LOCALAPPDATA%\Programs\CodexAssistant\CodexAssistant.exe`，文件版本 `2.0.30.0`，程序可启动。Android `2.0.29/code32` 已用历史签名证书签名、同一 AVD 原位安装验证。
- 服务器客户端清单完整发布并校验；服务端 release `20261229104223-efde6348bb13` 已上线，systemd `active`；公网只读验收通过且业务写入为 `0`。部署前 SQLite 快照 `integrity=ok/schema=7`。
- Windows SHA-256 `e1d0dd44f261711ec25b2a9d57966a9b22531336f01fe521148b26ad362445bc`（121,466,761 B，未签名）；Android SHA-256 `729fc36b336ede3171fba7c37dd75ea19467a752c644be7ad1523c99e3e7ce74`（2,397,045 B），证书 SHA-256 与历史证书一致。

## 已验收基线（上一发布）

- Node：28 个测试文件、110 项通过；`npm run build` 通过。
- 格式/文档/隐私/设计：`npm run check:format`、`check:docs`、`check:privacy`、`check:design` 和 `python docs/frontend-design/validate.py` 通过（13 屏、31 动作、59 图、`issues=[]`）。
- Electron smoke：`errors=[]`；消息接受/失败草稿保护、连接代次隔离、搜索、Markdown 安全渲染、媒体自动本地 Blob、预览、离开详情清理、1000 条列表（约 91 ms）和窄窗布局均通过。
- Android：`checkKotlinFormat`、40 项 `testDebugUnitTest`、`assembleDebug`、`lintDebug` 通过；Release `assembleRelease` 与 `apksigner verify` 通过，历史签名证书一致。
- 性能短测：ingest p95 `1.11 ms`，并发 p95 `15.63 ms`，查询 p95 `1.68 ms`，事件循环 p95 `28.02 ms`，RSS 增量约 `50.87 MiB`，单核 CPU `67.80%`，脚本 `passed=true`。
- 服务器：release `20261229011145-f87f66bf562f` 已部署；systemd `active`、`NRestarts=0`、schema `7`、SQLite `integrity=ok`；公网 health、认证、任务快照、Trace、参数校验和订阅释放只读验收通过。
- 服务器下载清单已同步 Windows `2.0.28` 和 Android `2.0.26/code29`；已完成公网完整下载、大小、缓存和 SHA-256 校验。已用用户授权的“测试会话”验证 Desktop 管道发送，收到 `HOST_SEND_ACCEPTED`。
- 本机 Windows 桌面端覆盖安装退出码 `0`，安装版本 `2.0.28`，程序位于 `%LOCALAPPDATA%\Programs\CodexAssistant\CodexAssistant.exe`。

## 清理与限制

- `%TEMP%\codexassistant-frontend-acceptance` 已删除并复核不存在；仓库不保留测试安装包、Token、私钥、数据库或过程日志。
- 物理 Android/OEM、息屏/电池/移动网络及真实设备媒体编解码仍没有可连接设备，已通过专用 AVD/自动化验收但不能把模拟器结果写成真机结果。
- 普通外部网页链接按安全设计交系统浏览器打开；本地缓存展示范围是服务端明确类型化且不超过大小上限的图片/音频/视频/文件附件。

## 状态

代码、文档、构建、客户端发布、服务部署、合成验收与本地 Git 提交均已完成。最终 GitHub push 多次因本机到 `github.com:443` 的 HTTPS 连接超时/重置失败；GitHub API 只读复核确认远端 `master` 仍为 `ed4881533ecfd603d6f957b971360387c109ace7`，验收提交 `3d8491c80258415504ff760085aa5c1e0b91cfeb` 安全保留在本地。剩余阻塞为恢复 GitHub HTTPS 连接后执行 `git push origin master`。唯一未覆盖的设备场景是当前没有连接的物理 Android/OEM（息屏、电池策略、移动网络和真实编解码），不是已验证用例的失败。

## 本轮追加验收结果

- 修复 Android 在删除所选任务后仍停留详情页的问题：快照确认任务不存在时清理选择和详情状态，主导航恢复；`android-smoke.py` 新增 `staleSelectionNavigation=true` 验收。
- AVD 可见媒体验收使用 160×90 彩色图像，截图确认真实图像已从手机缓存绘制；图片、文本预览、附件重试、系统浏览器链接路由、消息回执和草稿保护均通过。
- Android 网络恢复验收通过：20 次前后台恢复（约 1.17–1.39 秒）、3 次断网恢复（约 0.38–0.61 秒）、服务端断开恢复约 1.16 秒，写入计数保持 `0`。
- 30 分钟服务端耐久通过：1000 任务、4461 事件、5 次重连、7 次快照，最终游标和任务数一致；稳定阶段 RSS 未持续增长，CPU 约 0.93–1.29% 单核，ingest p95 约 10.1–12.3 ms。
- 最终生产只读复验通过：health、未授权拒绝、任务快照、Trace 父子链、参数校验和订阅释放均通过；业务写入为 `0`，任务数 `83`、cursor `659478`、RSS `89907200 B`。
