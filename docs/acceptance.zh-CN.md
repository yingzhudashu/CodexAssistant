# 当前审查与验收

## 结论

截至 2026-12-29，本轮功能改动、文档、自动化测试、客户端发布和服务端部署均已完成验收。Node 28 个测试文件/119 项、Android 50 项单测均通过；服务器与客户端已发布 Windows `2.0.30`、Android `2.0.29/code32`。Android Release 证书与历史版本一致，Windows 安装器未签名。物理 Android/OEM、息屏/电池/移动网络仍需设备条件，不能把模拟器结果写成真机验收。

本页只记录可复核事实。合成服务、模拟器和本机性能不等同于生产 SLA；指定的“测试会话”验收只证明本机 Codex app-tools 写入，不代替手机链路。

## 版本与范围

| 组件 | 当前源码/服务状态 | 结果 |
|---|---|---|
| 协议 | `codex-assistant.v4` | 严格版本切换，旧 v3 请求按设计返回 404 |
| 服务端 | SQLite schema `7` | schema6→7 一次性历史整理、活动记录 30 天保留、归档 30 天恢复窗口 |
| Windows | `2.0.30` | 安装器构建、服务器公网下载、SHA-256 和本机覆盖安装通过；未签名 |
| Android | `2.0.29` / `versionCode=32` | Release 签名/历史证书核对、服务器公网下载与 AVD 原位升级通过；Debug 合成 smoke 9 项全通过 |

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
| `npm test` | 28 个文件、119 项通过 |
| `npm run check:format` | 通过 |
| `npm run check:docs` | 16 个 Markdown；链接、版本、协议、schema 一致 |
| `npm run check:privacy` | 通过；检查 236 个索引文件。二进制资产和未知秘密格式仍需人工复核 |
| `npm run check:design` | 通过 |
| `python docs/frontend-design/validate.py` | 13 屏、31 动作、59 图，issues=[] |
| `npm audit --omit=dev` | 0 项漏洞 |
| `npm audit` | 0 项漏洞 |
| `npm run test:ui` | 通过，`errors=[]`；搜索命中高亮/空结果、发送接受/失败草稿保留、附件自动本地缓存/预览/清理均通过；1000 条列表刷新约 `86.54 ms`（不是输入延迟或真实设备指标） |
| `electron-builder --win nsis` | `2.0.30` 构建通过、未签名；121,466,761 B；SHA-256 `e1d0dd44f261711ec25b2a9d57966a9b22531336f01fe521148b26ad362445bc` |
| Android Gradle 质量门 | Kotlin 格式、50 项单测（0 失败）、Debug APK、lint 均通过 |
| Android Release | `2.0.29` / `versionCode=32`，APK v2 签名；2,397,045 B；SHA-256 `729fc36b336ede3171fba7c37dd75ea19467a752c644be7ad1523c99e3e7ce74`；历史证书 SHA-256 `70583e1c9f036ded3d63227b1b354218a0bb47d9fb6cbc3f88841078dad45cda` |

## 性能与稳定性

`npm run perf:server` 本机短测结果：单任务 ingest p95 `1.11 ms`，20 并发 ingest p95 `15.63 ms`，任务查询 p95 `1.68 ms`，事件循环 p95 `28.02 ms`，单核 CPU `67.80%`，RSS 增量约 `50.87 MiB`；脚本报告 `passed=true`。这些值低于当前脚本预算，但不构成生产容量承诺。

本轮再次完成 30 分钟 HTTP/WS 耐久：1000 任务、4461 事件、5 次重连、7 次快照、最终 cursor 一致；稳定阶段 RSS 在约 112–120 MB 间波动，单核 CPU 约 0.93–1.29%，ingest p95 约 10.1–12.3 ms。合成 AVD 网络恢复 20 次前后台切换和 3 次断网恢复均通过，服务端断开后约 1.16 秒恢复，写入数保持 0。

## Trace 历史分析

历史 Trace 离线摘要包含 27,568 条有效记录、0 条坏行、0 个未解析父节点。旧 `app_server.*` span 缺少 `outcome`，因此不能把“没有 error”推断为成功；新代码要求结果、耗时和失败分类显式记录。线上当前 health 指标 `traceFailedExports=0`、`traceUploadFailures=0`。

## 服务器与数据验收

- 生产 SQLite 一致备份已完成，备份 `integrity=ok`；schema6→7 副本迁移演练通过，未直接用空库替换原库。
- 当前服务器 `systemd` 服务为 `active`，回环和公网 `/codex-assistant/health` 均返回 `codex-assistant.v4`。
- 服务器联合下载清单已原子切换到 Windows `2.0.30` 与 Android `2.0.29/code32`；发布脚本对两份文件执行服务器端 SHA/大小验证、公网完整下载校验和清单原子替换，Android 没有使用替代签名包。
- 上一轮发布后的 SSH 只读复核（2026-12-29）：活动任务 `82`、期内归档 `1`、事件 `344,852`、Trace span `100,003`、游标 `657,411`、`traceFailedExports=0`、`traceUploadFailures=0`；本轮更新后指标以部署验收为准。
- 当前数据库 schema=`7`，表集合为 `devices`、`record_archive`、`record_archive_events`、`record_suppressions`、`task_events`、`tasks`、`trace_spans`，`integrity_check=ok`。
- 本轮生产 release 为 `20261229104223-efde6348bb13`，备份位于服务器 `/var/backups/codex-assistant/20261229104223-efde6348bb13`；切换前 SQLite 快照 `integrity=ok/schema=7`（83 tasks、346,576 events、100,406 spans）。部署后 systemd `active`；公网只读 health、认证、任务快照、Trace、参数校验和 WebSocket 订阅释放均通过，业务写入数保持 `0`。
- 2026-12-29 最终生产只读复验：health、认证、快照、Trace 父子链、参数校验、订阅释放全部通过；`businessWrites=0`、`taskCount=83`、`cursor=659478`、`memoryRssBytes=89907200`。
- 部署脚本在切换前备份主库/WAL/SHM并做离线迁移演练；健康检查最多等待 120 秒，失败时输出 systemd/journal，并清理 SQLite 主文件及 WAL/SHM 侧车。

## 发布与剩余门槛

| 门槛 | 当前状态 | 处理方式 |
|---|---|---|
| 高危依赖 | 已处理；官方 npm 全量审计 0 项 | 已升级到当前可验证的打包链；后续优先升级稳定修复，不回退到含公告旧版 |
| Windows 包 | `2.0.30` 已构建、哈希校验、公网发布和本机安装 | 安装器明确未签名，正式分发前需按组织签名要求处理 |
| Android Release | `2.0.29/code32` 已通过 | 历史签名证书一致，安装包已发布并完成公网完整下载校验 |
| 服务器服务 | 已部署候选并健康 | 后续部署脚本可重复执行；保留不可变 release 和备份用于回滚 |
| 物理设备 | 当前环境未提供可用设备 | 需要真实 Android/OEM、息屏/电池/移动网络和真实媒体样本；不能伪造为已验收 |
| 手机→Desktop 测试会话 | 已通过 | AVD 向明确指定的“测试会话”只发送 1 条授权验收消息；工作站接受并回执 `started`，草稿清空，无自动重发 |
| Git 仓库 | 待最终提交/推送 | 完成最终质量门后推送到 `origin/master` 并核对远端提交 |

## 资源清理与文档核对

本轮已清理确认无用途的审计 JSON 和部署迁移测试 SQLite 侧车；保留最终验收材料、安装包、数据库备份和回滚证据。README、架构、协议、Trace、性能、运维、发布、记录管理和前端设计文档已按当前源码重新核对；`check:docs` 会阻止版本、协议、schema 或发布状态漂移。

## 2026-12-29 本轮前端与中继修复验收

- 桌面端新增搜索结果数量、空结果原因和标题/项目/状态的安全文本高亮；详情打开后将小附件保存为本地 Blob 再预览。Electron smoke 的 `searchResults`、`mediaAutoLocal`、`mediaPreview`、`mediaCleanup` 均为 `true`，消息回执/超时草稿保护及 1000 项渲染也通过。
- Android 媒体卡片显示名称、类型、大小，并在可见详情中自动保存图片/视频/音频/轻量文本到应用缓存后再渲染；Markdown/裸 URL 按类型交系统浏览器、邮件/拨号应用或本地附件查看器。发送回执区分工作站接受与任务完成，未确认时保留草稿并提示核实摘要。50 项 Android 单测、Kotlin 格式、Debug/Release 基线构建和 lint 通过。
- Android 合成 AVD smoke 已复跑通过：`interaction/detail/externalLink/mediaPreview/attachmentRetry/sendAccepted/draft/staleSelectionNavigation/completed` 全部为 `true`；160×90 彩色图片截图证明手机端展示的是实际可见图像，文本预览保留换行。已覆盖安装 Android `2.0.29/code32`，从 `2.0.27/code30` 直接升级且签名证书一致。
- `npm test` 为 28 个测试文件/119 项通过；Electron smoke `errors=[]`、消息/搜索/媒体/清理与窄窗检查通过。`npm run build`、format/docs/privacy/design、13 屏/31 动作/59 图设计规格校验通过；privacy 检查 236 个索引文件。Windows 安装器 `2.0.30` 覆盖本机并启动成功；服务器已发布两个新客户端包，公网完整下载哈希核验通过。
- 测试生成的旧临时签名 APK 与 manifest 已从 `%TEMP%\codexassistant-frontend-acceptance` 删除并复核不存在。本轮没有“100 倍”量化依据，也未声称物理设备/OEM 测试已完成。

## 本次已发布前端与中继修复

- 已按截图修复：隐藏与已中继附件完全匹配的 `Files mentioned by the user`/本机路径/`Image attachment` 包装，保留真正的用户正文。
- 扩展媒体投影：识别 `file://` 和 `input_image/input_audio/input_video/input_file` 的本机小附件，安全中继到手机；服务端对重复同内容媒体复用短时引用，避免刷新后缓存耗尽。
- 链接按类型处理：HTTP(S) 交系统浏览器；`mailto:` 交邮件应用；`tel:` 交拨号应用；文件路径只允许匹配同回合已中继附件后保存到本地并交系统查看器；危险 scheme 拒绝。
- 删除服务器端合成任务后，Android 自动返回主导航；前端截图与独立 AVD UI smoke 验证通过。Android 网络恢复测试覆盖 20 次前后台切换、3 次断网恢复和服务重启/断开，写入计数保持 0。
- 已完成 Node 119 项、Android 50 项、Android Debug/Release 构建、lint、APK 历史签名核对、服务部署、安装包发布和 Windows 本机更新。

## 复现入口

- 质量门：见[发布说明](release.zh-CN.md#质量门)。
- 数据记录生命周期：见[记录管理](record-management.zh-CN.md)。
- 消息路由：见[桌面消息路由](desktop-message-routing.zh-CN.md)。
- Trace：见[Trace 说明](trace.zh-CN.md)。
- 生产只读检查：见 [`scripts/acceptance/production-readonly.mjs`](../scripts/acceptance/production-readonly.mjs)。
