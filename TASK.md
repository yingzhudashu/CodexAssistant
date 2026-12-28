# CodexAssistant 成品审查、优化与发布

## 目标与授权

完成前后端功能优化、Trace 与数据链路审查、记录生命周期、媒体中继、文档整理、性能/稳定性测试和发布验收。用户已明确授权：整理现有服务器超过 30 天的历史数据、部署服务、更新服务器安装包、更新本机 Windows 桌面端，并在验收通过后推送仓库。真实生产业务写入仅允许用户指定的“测试会话”；不自动重发消息，不生成替代 Android 签名。

## 当前绑定对象

- 工作副本：`D:\AIhub\CodexAssistant`
- 服务器 SSH 别名：本机 SSH 配置中的 `robotclaw-server`
- 服务入口：`https://robotclaw.site`
- 协议：`codex-assistant.v4`
- SQLite schema：`7`
- Windows：`2.0.25`
- Android：`2.0.23` / `versionCode=26`

## 已完成并有证据的结果

- 手机到桌面消息路由：发现 `codex-app-tools-<UUID>`，调用参数包含 `callerSource=codex` 和 `hostId=local`；“测试会话”按用户授权只发送一次并收到完成回执。
- Android 本地记录和服务器记录独立，分别支持删除、清空、回收站恢复和永久清空；服务器活动记录保留 30 天，归档 30 天内可恢复。
- schema6→7 一次性历史整理、删除抑制、在线完整快照同步、小附件中继和 Android 图片预览已实现。
- Node 27 个测试文件/103 项通过；`npm run build`、format、docs、privacy、design 通过。
- Electron renderer 验收通过，`errors=[]`，1000 条列表刷新约 79 ms；Windows 2.0.25 安装器已构建并覆盖安装到本机。
- Android Kotlin 格式、37 项单测、Debug 构建、lint 通过（0 error、2 warning）；专用模拟器的记录管理和快照同步验收通过。
- 性能短测通过：ingest p95 1.11 ms、并发 p95 15.63 ms、查询 p95 1.68 ms、事件循环 p95 28.02 ms、RSS 增量约 50.87 MiB、单核 CPU 67.80%。
- 官方 npm registry 生产依赖和全量依赖审计均为 0 项；打包链已升级到 electron-builder 27.0.0-alpha.18 并验证 Windows 构建。
- 服务器当前 active，回环/公网 health 均为 v4；schema7 数据库 integrity=ok，线上指标 83 个活动任务、299 个期内归档、344,933 个事件、traceFailedExports=0、traceUploadFailures=0。
- 已按授权完成一次生产部署复验，当前 release 为 `20261228044031-5ab5c6b21585`，备份存在且服务 `NRestarts=0`；服务器联合下载清单已原子切换到 Windows `2.0.25`，公网安装器大小/缓存校验通过，Android 仍保留 `2.0.21/code24`。
- 文档已按当前源码重写；`npm run check:docs` 通过。部署脚本已增加 120 秒健康等待、systemd/journal 诊断和 SQLite WAL/SHM 侧车清理。

## 仍未完成的真实门槛

1. **Android Release 签名材料缺失**：未找到历史 keystore、storePassword、keyAlias、keyPassword，不能构建可覆盖旧 APK 的正式 `2.0.23/code26`，不能用新签名替代。
2. **真实设备链路未覆盖**：未完成物理 Android/OEM 后台、息屏、电池、移动网络、真实媒体样本以及手机→服务器→Windows Desktop 真实消息写入。
3. **Git 提交/推送状态**：本地功能提交 `67477db`、最终证据提交 `a01fd91` 已完成；常规 HTTPS `git push` 三次均因 GitHub 连接被重置，随后使用已登录的 GitHub API 更新 `master`。当前远端最终提交为 `8bbdbacb412b3d461546dd52dbb1a381050d52fc`，远端树 SHA 与本地 `HEAD` 树 SHA 均为 `5e291b0607c7540c367795c5fd030b7d4407f533`。

## 下一步

只有在收到历史 Android Release keystore 及四个签名属性、并具备物理设备/真实 Desktop 链路时，才继续：

1. 构建并验证 Android Release，记录证书指纹、SHA-256 和 versionCode。
2. 重新运行 Node/Android/Electron 最小充分质量门和服务器只读验收。
3. 上传并完整下载校验 Windows/Android 安装包，原子切换服务器联合清单。
4. 使用修复后的部署脚本做一次非破坏性重复部署，核对备份、健康和回滚点。
5. 提交并推送全部修改，记录提交号和最终证据。

没有上述输入时，不再重复无效构建或无界重试；当前状态必须保持“待发布”，不得宣称无遗留或全链路完成。
