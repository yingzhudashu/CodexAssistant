# 当前审查与验收

## 结论

截至 2026-12-28，本工作副本的功能代码、文档、自动化测试、服务端 schema7、本机 Windows 安装和 Android Release 包已完成复核。Node 全量测试、Android 单测/Debug/Release 构建/lint、Electron renderer、媒体内联、性能短测、Trace/记录生命周期和服务器只读健康检查均有新证据。服务器已发布 Windows `2.0.26` 与 Android `2.0.24/code27`；Android Release 使用历史签名材料，证书指纹与旧版一致。专用 Android 模拟器已完成连接、交互、摘要、图片内联、消息发送和草稿保留验收。物理 Android/OEM、息屏/电池/移动网络及真实设备控制链路仍需设备条件，不能把模拟器结果写成真机验收。

本页只记录可复核事实。合成服务、模拟器和本机性能不等同于生产 SLA；指定的“测试会话”验收只证明本机 Codex app-tools 写入，不代替手机链路。

## 版本与范围

| 组件 | 当前源码/服务状态 | 结果 |
|---|---|---|
| 协议 | `codex-assistant.v4` | 严格版本切换，旧 v3 请求按设计返回 404 |
| 服务端 | SQLite schema `7` | schema6→7 一次性历史整理、活动记录 30 天保留、归档 30 天恢复窗口 |
| Windows | `2.0.26` | 安装器已构建并覆盖安装到本机，服务器下载站已发布，载荷/大小/缓存核对通过 |
| Android | `2.0.24` / `versionCode=27` | Release 构建、`apksigner` 证书核对、服务器发布与公网完整下载校验通过；专用模拟器验收通过 |

## 功能验收矩阵

| 范围 | 已实现和已核对内容 | 证据 |
|---|---|---|
| 手机消息到桌面 | 发现当前 `codex-app-tools-<UUID>`，调用 `codex_app/send_message_to_thread` 时传入 `callerSource=codex`、`hostId=local` | 宿主单测、指定“测试会话”单次授权写入并收到完成回执 |
| 本地/服务器记录 | Android 本地记录与服务器记录独立；各自支持删除、清空、回收站恢复和永久清空 | Android 交互测试、服务器 API/数据库测试 |
| 服务器保留 | 活动任务按接收时间保留 30 天；删除内容进入独立归档，30 天内可恢复，过期清理正文 | schema6→7 隔离迁移、归档期限与删除抑制测试 |
| 快照同步 | 服务器删除/恢复后向在线客户端推送完整快照；Android 正确移除或恢复记录 | 服务器快照回归与 Android 网络恢复测试 |
| 媒体 | 工作站小附件中继：单项 8 MiB、详情 24 MiB；图片在 Android 内联预览，其它媒体交系统应用打开 | Node/Android 媒体 API 与客户端测试 |
| Trace | 父子链、失败分类、上传/导出失败计数、严格批次确认和离线历史摘要 | Trace 单测、服务器健康指标与离线分析结果 |

## 本地质量门

以下命令在本候选上重新执行：

| 检查 | 结果 |
|---|---|
| `npm run build` | 通过 |
| `npm test` | 28 个文件、108 项通过 |
| `npm run check:format` | 通过 |
| `npm run check:docs` | 16 个 Markdown；链接、版本、协议、schema 一致 |
| `npm run check:privacy` | 210 个索引文件通过；二进制和未知秘密格式仍需人工复核 |
| `npm run check:design` | 通过 |
| `python docs/frontend-design/validate.py` | 13 屏、31 动作、59 图，issues=[] |
| `npm audit --omit=dev` | 0 项漏洞 |
| `npm audit` | 0 项漏洞 |
| `npm run test:ui` | 通过，`errors=[]`，1000 条列表刷新约 90 ms；媒体 Blob 预览与关闭清理通过 |
| `electron-builder --win nsis` | `2.0.26` 构建通过，明确未签名；SHA-256 `be19c81b997a8514caaca37d406da5ef0e4795f559361ac218ccabad01f651c4` |
| Android Gradle 质量门 | Kotlin 格式、39 项单测、Debug APK、lint 均通过；lint 0 error、2 warning |
| Android Release | `2.0.24` / `versionCode=27`，APK v2 签名；SHA-256 `2269b19b38de692695820948fd34fa3bfbff211c03c430f6f8888506f92d69e5`；历史证书 SHA-256 `70583e1c9f036ded3d63227b1b354218a0bb47d9fb6cbc3f88841078dad45cda` |

## 性能与稳定性

`npm run perf:server` 本机短测结果：单任务 ingest p95 `1.11 ms`，20 并发 ingest p95 `15.63 ms`，任务查询 p95 `1.68 ms`，事件循环 p95 `28.02 ms`，单核 CPU `67.80%`，RSS 增量约 `50.87 MiB`；脚本报告 `passed=true`。这些值低于当前脚本预算，但不构成生产容量承诺。

此前已完成的 30 分钟 HTTP/WS 耐久证据仍保留：1000 任务、4500 事件、5 次重连、7 次快照、最终 cursor 一致，稳定阶段 RSS 未持续增长。此次仅修改文档、部署脚本清理和启动等待策略，没有改变业务实现；无需重复执行无关的 30 分钟负载。

## Trace 历史分析

历史 Trace 离线摘要包含 27,568 条有效记录、0 条坏行、0 个未解析父节点。旧 `app_server.*` span 缺少 `outcome`，因此不能把“没有 error”推断为成功；新代码要求结果、耗时和失败分类显式记录。线上当前 health 指标 `traceFailedExports=0`、`traceUploadFailures=0`。

## 服务器与数据验收

- 生产 SQLite 一致备份已完成，备份 `integrity=ok`；schema6→7 副本迁移演练通过，未直接用空库替换原库。
- 当前服务器 `systemd` 服务为 `active`，回环和公网 `/codex-assistant/health` 均返回 `codex-assistant.v4`。
- 服务器联合下载清单已原子切换到 Windows `2.0.26` 与 Android `2.0.24/code27`；公网完整下载、大小、缓存和 SHA-256 校验均通过，Android 没有使用替代签名包。
- 当前线上指标（2026-12-28 14:14 UTC 复核）：活动任务 `83`、期内归档 `0`、事件 `344,933`、Trace span `100,010`、`traceFailedExports=0`、`traceUploadFailures=0`；systemd `active`、`NRestarts=0`。
- 当前数据库 schema=`7`，表集合为 `devices`、`record_archive`、`record_archive_events`、`record_suppressions`、`task_events`、`tasks`、`trace_spans`，`integrity_check=ok`。
- 部署脚本现在会在切换前备份主库/WAL/SHM，先做离线迁移演练；健康检查最多等待 120 秒，失败时输出 systemd/journal，并清理 SQLite 主文件及 WAL/SHM 侧车。

## 发布与剩余门槛

| 门槛 | 当前状态 | 处理方式 |
|---|---|---|
| 高危依赖 | 已处理；官方 npm 全量审计 0 项 | 已升级到当前可验证的打包链；后续优先升级稳定修复，不回退到含公告旧版 |
| Windows 包 | 已构建、哈希和载荷核对，本机已安装并发布服务器 | 安装器明确未签名，正式分发前需按组织签名要求处理 |
| Android Release | 已通过 | 历史签名材料已找到；`apksigner` 证书与旧 APK 一致，安装包已发布并完成公网完整下载校验 |
| 服务器服务 | 已部署候选并健康 | 后续部署脚本可重复执行；保留不可变 release 和备份用于回滚 |
| 物理设备 | 当前环境未提供可用设备 | 需要真实 Android/OEM、息屏/电池/移动网络和真实媒体样本；不能伪造为已验收 |
| 手机→Desktop真实链路 | 未覆盖 | 需要手机端、反代、在线 Desktop 和明确测试会话同时在线；不自动重发 |
| Git 提交/推送 | 待本轮最终提交 | 代码、文档、验收脚本和发布记录已完成本地复核；提交前需再检查最终 diff |

## 资源清理与文档核对

本轮已清理确认无用途的审计 JSON 和部署迁移测试 SQLite 侧车；保留最终验收材料、安装包、数据库备份和回滚证据。README、架构、协议、Trace、性能、运维、发布、记录管理和前端设计文档已按当前源码重新核对；`check:docs` 会阻止版本、协议、schema 或发布状态漂移。

## 复现入口

- 质量门：见[发布说明](release.zh-CN.md#质量门)。
- 数据记录生命周期：见[记录管理](record-management.zh-CN.md)。
- 消息路由：见[桌面消息路由](desktop-message-routing.zh-CN.md)。
- Trace：见[Trace 说明](trace.zh-CN.md)。
- 生产只读检查：见 [`scripts/acceptance/production-readonly.mjs`](../scripts/acceptance/production-readonly.mjs)。
