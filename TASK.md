# CodexAssistant 成品审查、优化与发布

## 目标与授权

完成前后端功能优化、Trace 与数据链路审查、记录生命周期、媒体中继、文档整理、性能/稳定性测试和发布验收。用户已明确授权：整理现有服务器超过 30 天的历史数据、部署服务、更新服务器安装包、更新本机 Windows 桌面端，并在验收通过后推送仓库。真实生产业务写入仅允许用户指定的“测试会话”；不自动重发消息，不生成替代 Android 签名。

## 当前绑定对象

- 工作副本：`D:\AIhub\CodexAssistant`
- 服务器 SSH 别名：本机 SSH 配置中的 `robotclaw-server`
- 服务入口：由接收方本地连接配置提供；不在项目任务记录中保存具体地址。
- 协议：`codex-assistant.v4`
- SQLite schema：`7`
- Windows：`2.0.27`
- Android：`2.0.25` / `versionCode=28`

## 已完成并有证据的结果

- 手机到桌面消息路由：发现 `codex-app-tools-<UUID>`，调用参数包含 `callerSource=codex` 和 `hostId=local`；“测试会话”按用户授权只发送一次并收到完成回执。
- Android 本地记录和服务器记录独立，分别支持删除、清空、回收站恢复和永久清空；服务器活动记录保留 30 天，归档 30 天内可恢复。
- schema6→7 一次性历史整理、删除抑制、在线完整快照同步、小附件中继和 Android 图片预览已实现。
- Node 28 个测试文件/108 项通过；`npm run build`、format、docs、privacy、design 通过。
- Electron renderer 验收通过，`errors=[]`，1000 条列表刷新 92.30 ms；媒体 Blob 预览、清理和紧凑布局通过；Windows 2.0.27 安装器已构建并在本机覆盖更新，安装退出码 0。
- Android Kotlin 格式、40 项单测（0 失败）、Debug 构建、lint 和 Release 构建通过；专用 AVD 的交互、摘要、点按后图片预览、消息发送与草稿保留 smoke 全部通过。
- 性能短测通过：ingest p95 1.11 ms、并发 p95 15.63 ms、查询 p95 1.68 ms、事件循环 p95 28.02 ms、RSS 增量约 50.87 MiB、单核 CPU 67.80%。
- 官方 npm registry 生产依赖和全量依赖审计均为 0 项；打包链已升级到 electron-builder 27.0.0-alpha.18 并验证 Windows 构建。
- 生产服务已部署 release `20261228172149-b0768bbaaebc`，备份已建立；systemd active、NRestarts=0，回环和公网 health 均为 v4；SQLite schema7 且 `integrity=ok`。2026-12-28 17:32 UTC 指标：82 个任务、1 个归档、344,408 个事件、100,011 个 Trace span、cursor 656,967、Trace 上传/导出失败均 0。
- 服务器联合下载清单已原子切换到 Windows `2.0.27` 和 Android `2.0.25/code28`，公网完整下载与 SHA-256 校验通过；部署后只读生产验收的 health、认证、任务快照、Trace、参数校验和订阅释放通过，业务事件写入 0。
- 本轮 Android `2.0.25/code28` APK 通过 `apksigner verify`；证书 SHA-256 `70583e1c9f036ded3d63227b1b354218a0bb47d9fb6cbc3f88841078dad45cda` 与历史 APK 一致，APK SHA-256 `8089f9dc93824f83a139737f0e4c0e1dfb06a4103b73a59fbe538a0a44e5d1d9`。
- 文档已按当前源码重写；`npm run check:docs` 通过。部署脚本已增加 120 秒健康等待、systemd/journal 诊断和 SQLite WAL/SHM 侧车清理。

## 当前环境无法覆盖的真实门槛

1. **物理设备/OEM 全链路未覆盖**：本轮 UI 功能已在专用 AVD 的隔离 Debug 包通过 smoke；后台、息屏、电池、移动网络与真机媒体解码仍需要可连接的真实 Android 设备，当前不能虚构该证据。

## 本轮前端体验增量（2026-12-28）

- 桌面任务标题/项目/状态搜索显示命中高亮、筛选数量和无匹配原因；媒体显示大小并维持点按后加载。Android 图片/视频/音频改为点按后才读取；消息回执更明确地区分工作站接收与任务完成，失败/未确认保留草稿并建议先核实摘要。
- 全量 Node 测试 28 个文件/108 项通过；Electron smoke `errors=[]`，搜索/媒体按需/草稿状态及 1000 条列表（92.30 ms）通过。Android 40 项单测无失败，Kotlin 格式、lint、Debug 和 Release 构建通过。
- 隔离 Debug 包已完成 smoke 并卸载，ADB 反向端口和合成服务已关闭。专用 AVD 的 Release app 从 `2.0.24/code27` 原位升级到 `2.0.25/code28`，未清除应用数据；先前保存的合成连接配置仍离线，未注入生产凭据或发送生产消息。
- 临时正式签名 APK 与 manifest 仍在 `%TEMP%\codexassistant-frontend-acceptance`；执行环境此前拒绝了删除命令，待再次按最小范围尝试清理。正式发布目录与历史签名材料未改动。
- 设计源及生成文档已同步；`check:docs`、`check:design` 和静态设计校验通过。隔离 Debug 包名 `site.codexassistant.debug` 与正式包共存完成 Android smoke 后已卸载。
- 本轮 Windows/Android 新版、服务器服务及安装包已部署/发布，本机 Windows 桌面已更新；体验改进有针对性通过证据，但没有“100 倍”量化依据。

## 下一步

剩余项：物理设备/OEM 真机链路验收需要可连接的真实 Android 设备；临时目录清理仍受当前执行环境阻止。改动已提交本地仓库，工作树干净；不能将模拟器结果记为真机通过。
