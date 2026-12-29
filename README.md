# CodexAssistant

Windows 工作站采集 Codex 任务进度，经过脱敏、持久化 outbox 和 HTTPS 上传，由 Fastify/SQLite 服务保存，再以 WebSocket 同步给 Android。Windows 和 Android 均支持执行计划、回合摘要、消息发送、结构化交互、连接设置及主题切换。

发布状态：**已发布**。当前版本为 Windows **2.0.29**、Android **2.0.27**（Android versionCode **30**）；服务器下载清单已同步这两个版本。协议 `codex-assistant.v4`，SQLite schema 为 **7**，根工作区、服务端、协议包仍为 2.0.0。已发布版本包含手机发送安全重发现、附件中继错误分类与重试、轻量文本附件本地预览；工作树另有尚未发布的前端候选，已将附件冗余包装清理、文件路径安全中继与按类型链接路由纳入源码和测试。物理 Android/OEM 全链路仍需要设备条件，不能用模拟器结果替代。

当前工作副本包含 Windows 依赖维护（Electron 44.13.3、electron-builder 27.0.0-alpha.18、ws 8.23.4、semver 7.8.6）、Android 记录生命周期/媒体中继/快照同步和Markwon原生Markdown/表格渲染，以及 Codex 当前 `codex-app-tools-<UUID>` 管道发现修复。官方 npm registry 的生产依赖和全量依赖审计均为 0 项；待上游稳定版可验证后继续升级打包链。

服务器下载清单已指向 Windows `2.0.29`、Android `2.0.27/code30`；两份安装包均经完整下载、大小和 SHA-256 校验。Windows 安装器未签名；Android 使用与历史版本一致的 Release 签名。升级和签名边界见[发布说明](docs/release.zh-CN.md)，当前证据见[验收记录](docs/acceptance.zh-CN.md)。

当前公开交付物：`CodexAssistant-2.0.29.exe`、`CodexAssistant-2.0.27.apk`；服务器下载清单已原子切换，仓库 Releases 仍以实际发布附件为准。

## 使用边界

- 当前部署面向一个工作站、共享 Token 的个人使用。Token 持有者具有同等访问权限，不提供多用户隔离。只允许一个在线工作站控制器，不支持多个工作站同名任务的合并。
- Windows 通过官方 `codex app-server` 读取元数据与详情，通过其明确返回的 rollout 文件补充生命周期证据。不读取 Codex 数据库。
- 普通消息经本机 Codex Desktop 的 app-tools 管道提交，必须保持 Desktop 运行。该管道不是公开稳定 API，需随 Desktop 更新验收。`started` 只表示接受消息，不表示回合完成。
- 自动同步不上传完整对话、命令正文、输出、绝对路径或隐藏推理。用户主动发送的消息、主动读取的摘要与结构化交互会经服务透传。
- Android 用前台服务、唯一 WebSocket 和系统通知同步；设备系统决定后台执行和通知权限。
- 所有端仅接受当前协议。旧 schema、未知字段、损坏 outbox 直接报错；部署必须保留原数据库和服务，不提供迁移、兼容层或静默重置。

## 开发

需要 Node.js ≥22.22.2、npm、已登录且可执行 `codex app-server` 的官方 Codex。Android 使用 JDK 17、Android SDK 35 和仓库 Gradle Wrapper，最低 API 26。Windows 脚本使用 PowerShell。`CODEX_BIN` 可指定官方可执行文件位置。

```powershell
npm ci
npm run build
npm test
npm run check:format
npm run check:docs
npm run check:privacy
npm run check:design
$env:CODEX_ASSISTANT_ACCESS_TOKEN = 'replace-with-a-long-random-token'
$env:CODEX_ASSISTANT_STATE_DIR = (Join-Path $PWD '.state')
npm run dev:server
```

服务默认监听 `127.0.0.1:3240`；另开终端运行 `npm run dev:desktop`。两端配置相同 HTTPS **根地址**及 Token，不追加 API 路径；本地调试允许回环 HTTP。关闭 Windows 窗口后托盘继续采集，托盘菜单“退出”才停止。

```powershell
cd android
.\gradlew.bat checkKotlinFormat :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

Kotlin格式化使用Gradle维护工具 `formatKotlin` / `checkKotlinFormat`（ktfmt 0.64），不进入APK；TS/JS/CSS/HTML使用Prettier。

专用模拟器通过 `adb -s $env:ANDROID_SERIAL reverse tcp:33241 tcp:33241` 访问隔离验收服务，地址 `http://127.0.0.1:33241`。先显式设置 `ANDROID_SERIAL`，不得把真实会话或用户手机作为默认自动测试目标。

## 项目结构与质量入口

|目录|职责|
|---|---|
|packages/protocol|TypeBox 协议与诊断安全规则|
|apps/server|HTTP、WebSocket 路由、SQLite、实例级 OTel|
|apps/desktop|Electron、官方读取、Desktop 消息通道、持久化队列与界面|
|android|Compose、连接协调、OkHttp、Keystore、本地通知|
|docs|当前设计、协议、运维、验收；前端规格可重新生成|
|deploy / scripts|部署模板、构建、质量检查和隔离验收|

完整入口见 [文档索引](docs/README.md)。[验收记录](docs/acceptance.zh-CN.md)区分实测、目标和限制；[性能说明](docs/performance.zh-CN.md)给出负载口径，不能把本机数据当生产 SLA。

## 构建、部署与清理

安装包构建见 [发布说明](docs/release.zh-CN.md)，服务配置见 [部署说明](deploy/README.md)和[运维手册](docs/operations.zh-CN.md)。本地构建不发布；运行 `scripts/deploy-production.ps1` 才会修改目标服务器。

停止本项目构建及调试进程后，用 `npm run clean -- -WhatIf` 预览，再运行 `npm run clean`。清理脚本列出的固定生成目录、构建缓存和报告；不会删除整个 artifacts，其中未列出的历史材料需先核对再清理。保留依赖、业务 `.state`、Gradle Wrapper、本地 SDK 配置和仓库外签名材料。需要保存的最终产物先复制到工作区外。源码仓库不保存阶段报告、历史截图或发布过程日志。
