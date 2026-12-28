# CodexAssistant 成品审查、优化与发布

## 目标与授权

完成前后端功能优化、Trace 与数据链路审查、记录生命周期、媒体中继、文档整理、性能/稳定性测试和发布验收。用户已明确授权：整理现有服务器超过 30 天的历史数据、部署服务、更新服务器安装包、更新本机 Windows 桌面端，并在验收通过后推送仓库。真实生产业务写入仅允许用户指定的“测试会话”；不自动重发消息，不生成替代 Android 签名。

## 当前绑定对象

- 工作副本：`D:\AIhub\CodexAssistant`
- 服务器 SSH 别名：本机 SSH 配置中的 `robotclaw-server`
- 服务入口：`https://robotclaw.site`
- 协议：`codex-assistant.v4`
- SQLite schema：`7`
- Windows：`2.0.26`
- Android：`2.0.24` / `versionCode=27`

## 已完成并有证据的结果

- 手机到桌面消息路由：发现 `codex-app-tools-<UUID>`，调用参数包含 `callerSource=codex` 和 `hostId=local`；“测试会话”按用户授权只发送一次并收到完成回执。
- Android 本地记录和服务器记录独立，分别支持删除、清空、回收站恢复和永久清空；服务器活动记录保留 30 天，归档 30 天内可恢复。
- schema6→7 一次性历史整理、删除抑制、在线完整快照同步、小附件中继和 Android 图片预览已实现。
- Node 28 个测试文件/108 项通过；`npm run build`、format、docs、privacy、design 通过。
- Electron renderer 验收通过，`errors=[]`，1000 条列表刷新约 90 ms；媒体 Blob 预览、清理和紧凑布局通过；Windows 2.0.26 安装器已构建并覆盖安装到本机。
- Android Kotlin 格式、39 项单测、Debug 构建、lint 通过（0 error、2 warning）；专用模拟器的连接、交互、摘要、图片内联、消息发送和草稿保留验收通过。
- 性能短测通过：ingest p95 1.11 ms、并发 p95 15.63 ms、查询 p95 1.68 ms、事件循环 p95 28.02 ms、RSS 增量约 50.87 MiB、单核 CPU 67.80%。
- 官方 npm registry 生产依赖和全量依赖审计均为 0 项；打包链已升级到 electron-builder 27.0.0-alpha.18 并验证 Windows 构建。
- 服务器当前 active，回环/公网 health 均为 v4；schema7 数据库 integrity=ok，线上指标 83 个活动任务、0 个期内归档、344,933 个事件、100,010 个 Trace span、traceFailedExports=0、traceUploadFailures=0，systemd NRestarts=0。
- 已按授权完成一次生产部署复验，当前 release 为 `20261228140318-bc2662bcecfd`，备份存在且服务 active；服务器联合下载清单已原子切换到 Windows `2.0.26` 与 Android `2.0.24/code27`，两份安装包均完成公网完整下载与 SHA-256 校验。
- 已找到仓库外历史 Android Release 签名材料；构建出的 `2.0.24/code27` 通过 `apksigner verify`，证书 SHA-256 为 `70583e1c9f036ded3d63227b1b354218a0bb47d9fb6cbc3f88841078dad45cda`，与历史 APK 一致。
- 文档已按当前源码重写；`npm run check:docs` 通过。部署脚本已增加 120 秒健康等待、systemd/journal 诊断和 SQLite WAL/SHM 侧车清理。

## 当前环境无法覆盖的真实门槛

1. **物理设备链路未覆盖**：本轮已完成专用模拟器验收；物理 Android/OEM 后台、息屏、电池、移动网络和真实设备媒体/消息链路需要一台可连接的真实设备。当前不能虚构该证据；除此之外的代码、构建、部署、安装包、服务和文档项均已完成。

## 下一步

本轮代码和文档已完成最终本地验收；生产服务、下载清单、本机 Windows 安装和 Android Release 安装启动均已核对。物理设备门槛因环境未提供设备而保留，不能把模拟器结果写成真机验收。下一步为提交并推送最终差异。
