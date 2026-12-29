# 项目上下文

CodexAssistant 是单工作站、共享 Token 的 Windows Electron → Fastify/SQLite → Android 工具。项目入口为 README.md，设计与维护文档索引为 docs/README.md；当前任务与授权边界记录在 TASK.md。

- 当前发布版本：Windows `2.0.29`，Android `2.0.27` / `versionCode=30`；唯一在线协议 `codex-assistant.v4`，SQLite schema=`7`。
- 工作区使用 npm workspaces，Node ≥22.22.2；Android 使用 JDK17、SDK35、Gradle Wrapper。
- 官方 app-server 仅用于读取和交互；Desktop 本机 `codex-app-tools-<UUID>` 管道负责手机消息写入。发送调用必须包含 `callerSource=codex`、`hostId=local`；发现阶段可以短暂重试，写入阶段不自动重放。
- 媒体只处理 app-server 明确类型化的 data URI/本地附件，通过服务端短时中继；桌面 Blob 和 Android 应用缓存均为本地展示来源。普通外部 URL 只通过安全 IPC/系统浏览器打开，不做任意网络抓取。
- Android 本地记录与服务器记录独立；服务器活动记录保留 30 天，归档在期限内可恢复；schema6→7 只有一次前向历史整理，不保留旧协议兼容层、fallback 或迁移兼容代码。
- 先运行 `npm run build`、`npm test`，再按 docs/acceptance.zh-CN.md 选择 UI、Android、性能和耐久验收；测试/构建不等于生产上线。
- 前端规格源为 `docs/frontend-design/spec.json`；通过 `render.py` 生成 Markdown/HTML/SVG，不只编辑生成文件。
- 凭据、用户日志、数据库、构建产物和原始测试记录不进入 Git。生产部署需要明确授权；部署参数不硬编码私人坐标。
