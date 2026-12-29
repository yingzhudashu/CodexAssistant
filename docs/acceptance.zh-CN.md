# 当前审查与验收

## 结论

截至 2026-12-29，本工作副本的功能代码、文档、自动化测试、服务端 schema7、本机 Windows 安装和 Android Release 包已完成复核。Node 全量测试、Android 单测/Debug/Release 构建/lint、Electron renderer、媒体内联、性能短测、Trace/记录生命周期和服务器只读健康检查均有新证据。服务器已发布 Windows `2.0.28` 与 Android `2.0.26/code29`；Android Release 使用历史签名材料，证书指纹与旧版一致。专用 Android 模拟器已完成连接、交互、摘要、媒体自动本地预览、消息发送和草稿保留验收。物理 Android/OEM、息屏/电池/移动网络及真实设备控制链路仍需设备条件，不能把模拟器结果写成真机验收。

本页只记录可复核事实。合成服务、模拟器和本机性能不等同于生产 SLA；指定的“测试会话”验收只证明本机 Codex app-tools 写入，不代替手机链路。

## 版本与范围

| 组件 | 当前源码/服务状态 | 结果 |
|---|---|---|
| 协议 | `codex-assistant.v4` | 严格版本切换，旧 v3 请求按设计返回 404 |
| 服务端 | SQLite schema `7` | schema6→7 一次性历史整理、活动记录 30 天保留、归档 30 天恢复窗口 |
| Windows | `2.0.28` | 安装器已构建并覆盖安装到本机，服务器下载站已发布，载荷/大小/缓存核对通过 |
| Android | `2.0.26` / `versionCode=29` | Release 构建、`apksigner` 证书核对、服务器发布与公网完整下载校验通过；AVD 中从 `2.0.24/code27` 原位升级并保留应用数据 |

## 功能验收矩阵

| 范围 | 已实现和已核对内容 | 证据 |
|---|---|---|
| 手机消息到桌面 | 发现当前 `codex-app-tools-<UUID>`，调用 `codex_app/send_message_to_thread` 时传入 `callerSource=codex`、`hostId=local` | 宿主单测、指定“测试会话”单次授权写入并收到完成回执 |
| 本地/服务器记录 | Android 本地记录与服务器记录独立；各自支持删除、清空、回收站恢复和永久清空 | Android 交互测试、服务器 API/数据库测试 |
| 服务器保留 | 活动任务按接收时间保留 30 天；删除内容进入独立归档，30 天内可恢复，过期清理正文 | schema6→7 隔离迁移、归档期限与删除抑制测试 |
| 快照同步 | 服务器删除/恢复后向在线客户端推送完整快照；Android 正确移除或恢复记录 | 服务器快照回归与 Android 网络恢复测试 |
| 媒体 | 工作站小附件中继：单项 8 MiB、详情 24 MiB；桌面和 Android 先显示附件元信息，详情打开后自动保存到本机缓存再渲染；失败可单项重试；图片内联预览、视频/音频原生播放，其它文件交系统应用打开 | Electron smoke 与专用 AVD UI smoke 均验证详情打开后本地缓存再预览、离开详情释放资源；Android 客户端测试 |
| Trace | 父子链、失败分类、上传/导出失败计数、严格批次确认和离线历史摘要 | Trace 单测、服务器健康指标与离线分析结果 |

## 本地质量门

以下命令在本候选上重新执行：

| 检查 | 结果 |
|---|---|
| `npm run build` | 通过 |
| `npm test` | 28 个文件、110 项通过 |
| `npm run check:format` | 通过 |
| `npm run check:docs` | 16 个 Markdown；链接、版本、协议、schema 一致 |
| `npm run check:privacy` | 通过；检查当前工作树的 231 个受跟踪文件。二进制资产和未知秘密格式仍需人工复核 |
| `npm run check:design` | 通过 |
| `python docs/frontend-design/validate.py` | 13 屏、31 动作、59 图，issues=[] |
| `npm audit --omit=dev` | 0 项漏洞 |
| `npm audit` | 0 项漏洞 |
| `npm run test:ui` | 通过，`errors=[]`；搜索命中高亮/空结果、发送接受/失败草稿保留、附件自动本地缓存/预览/清理均通过；1000 条列表刷新约 `91.17 ms`（不是输入延迟或真实设备指标） |
| `electron-builder --win nsis` | `2.0.28` 构建通过，明确未签名；SHA-256 `6112f34511ae471ca5667153fb37ca12382da7bed561ffe1a42e653238bc1557` |
| Android Gradle 质量门 | Kotlin 格式、40 项单测（0 失败）、Debug APK、lint 均通过；本轮 Release APK 也通过构建与签名校验 |
| Android Release | `2.0.26` / `versionCode=29`，APK v2 签名；SHA-256 `5a7f15f0bd0ac7e68fb64fd375ad683988b359abf1b8b4b2debd1ee3587fb2d`；历史证书 SHA-256 `70583e1c9f036ded3d63227b1b354218a0bb47d9fb6cbc3f88841078dad45cda` |

## 性能与稳定性

`npm run perf:server` 本机短测结果：单任务 ingest p95 `1.11 ms`，20 并发 ingest p95 `15.63 ms`，任务查询 p95 `1.68 ms`，事件循环 p95 `28.02 ms`，单核 CPU `67.80%`，RSS 增量约 `50.87 MiB`；脚本报告 `passed=true`。这些值低于当前脚本预算，但不构成生产容量承诺。

此前已完成的 30 分钟 HTTP/WS 耐久证据仍保留：1000 任务、4500 事件、5 次重连、7 次快照、最终 cursor 一致，稳定阶段 RSS 未持续增长。此次仅修改文档、部署脚本清理和启动等待策略，没有改变业务实现；无需重复执行无关的 30 分钟负载。

## Trace 历史分析

历史 Trace 离线摘要包含 27,568 条有效记录、0 条坏行、0 个未解析父节点。旧 `app_server.*` span 缺少 `outcome`，因此不能把“没有 error”推断为成功；新代码要求结果、耗时和失败分类显式记录。线上当前 health 指标 `traceFailedExports=0`、`traceUploadFailures=0`。

## 服务器与数据验收

- 生产 SQLite 一致备份已完成，备份 `integrity=ok`；schema6→7 副本迁移演练通过，未直接用空库替换原库。
- 当前服务器 `systemd` 服务为 `active`，回环和公网 `/codex-assistant/health` 均返回 `codex-assistant.v4`。
- 服务器联合下载清单已原子切换到 Windows `2.0.28` 与 Android `2.0.26/code29`；公网完整下载、大小、缓存和 SHA-256 校验均通过，Android 没有使用替代签名包。
- 当前线上指标（2026-12-29 SSH 只读复核）：活动任务 `82`、期内归档 `1`、事件 `344,852`、Trace span `100,003`、游标 `657,411`、`traceFailedExports=0`、`traceUploadFailures=0`；systemd `active`、`NRestarts=0`。
- 当前数据库 schema=`7`，表集合为 `devices`、`record_archive`、`record_archive_events`、`record_suppressions`、`task_events`、`tasks`、`trace_spans`，`integrity_check=ok`。
- 本次生产 release 为 `20261229011145-f87f66bf562f`，备份已建立；切换前 SQLite 快照 `integrity=ok/schema=7`。部署后公网只读验收的 health、认证、任务快照、Trace、参数校验和 WebSocket 订阅释放均通过，业务事件写入数为 `0`。
- 部署脚本在切换前备份主库/WAL/SHM并做离线迁移演练；健康检查最多等待 120 秒，失败时输出 systemd/journal，并清理 SQLite 主文件及 WAL/SHM 侧车。

## 发布与剩余门槛

| 门槛 | 当前状态 | 处理方式 |
|---|---|---|
| 高危依赖 | 已处理；官方 npm 全量审计 0 项 | 已升级到当前可验证的打包链；后续优先升级稳定修复，不回退到含公告旧版 |
| Windows 包 | 已构建、哈希和载荷核对，本机已安装并发布服务器 | 安装器明确未签名，正式分发前需按组织签名要求处理 |
| Android Release | 已通过 | 历史签名材料已找到；`apksigner` 证书与旧 APK 一致，安装包已发布并完成公网完整下载校验 |
| 服务器服务 | 已部署候选并健康 | 后续部署脚本可重复执行；保留不可变 release 和备份用于回滚 |
| 物理设备 | 当前环境未提供可用设备 | 需要真实 Android/OEM、息屏/电池/移动网络和真实媒体样本；不能伪造为已验收 |
| 手机→Desktop真实链路 | 未覆盖 | 需要手机端、反代、在线 Desktop 和明确测试会话同时在线；不自动重发 |
| Git 本地仓库 | 已提交 | 29 个文件、509 行新增/278 行删除；工作树干净，未进行远程仓库推送 |

## 资源清理与文档核对

本轮已清理确认无用途的审计 JSON 和部署迁移测试 SQLite 侧车；保留最终验收材料、安装包、数据库备份和回滚证据。README、架构、协议、Trace、性能、运维、发布、记录管理和前端设计文档已按当前源码重新核对；`check:docs` 会阻止版本、协议、schema 或发布状态漂移。

## 2026-12-29 前端体验增量验收

- 桌面端新增搜索结果数量、空结果原因和标题/项目/状态的安全文本高亮；详情打开后将小附件保存为本地 Blob 再预览。Electron smoke 的 `searchResults`、`mediaAutoLocal`、`mediaPreview`、`mediaCleanup` 均为 `true`，消息回执/超时草稿保护及 1000 项渲染也通过。
- Android 媒体卡片显示名称、类型、大小，并在可见详情中自动保存图片/视频/音频到应用缓存后再渲染；发送回执区分工作站接受与任务完成，未确认时提示保留草稿并先核实摘要。40 项 Android 单测、Kotlin 格式、Debug 构建、lint 和 Release 签名构建通过。
- Android 全链路模拟器验收现已通过：隔离 Debug 包 `site.codexassistant.debug` 验证交互、摘要、自动缓存后图片预览、消息发送和草稿保留，`completed=true`。Debug 包已卸载、ADB 反向端口与合成服务已关闭。已将签名 Release APK 从 `2.0.24/code27` 原位升级到 `2.0.26/code29` 并验证版本，未卸载或清除应用数据；该 AVD 先前保存的合成连接配置仍离线，未注入生产凭据或发送生产消息。
- `npm run check:privacy` 检查 231 个受跟踪文件通过。生产服务已部署 release `20261229011145-f87f66bf562f`，Windows/Android 新包已发布并完成公网完整下载及 SHA-256 验证；本机桌面安装从 `2.0.26` 覆盖更新至 `2.0.28`，退出码为 0。
- 测试生成的旧临时签名 APK 与 manifest 已从 `%TEMP%\codexassistant-frontend-acceptance` 删除并复核不存在。本轮没有“100 倍”量化依据，也未声称物理设备/OEM 测试已完成。

## 复现入口

- 质量门：见[发布说明](release.zh-CN.md#质量门)。
- 数据记录生命周期：见[记录管理](record-management.zh-CN.md)。
- 消息路由：见[桌面消息路由](desktop-message-routing.zh-CN.md)。
- Trace：见[Trace 说明](trace.zh-CN.md)。
- 生产只读检查：见 [`scripts/acceptance/production-readonly.mjs`](../scripts/acceptance/production-readonly.mjs)。
