# CodexAssistant 部署

创建专用 `codexassistant` system user，安装服务端使用的 Node 22，并将干净 release 发布到 `/opt/codex-assistant/releases/<release-id>`，再让 `current` 指向该 release。以 root 创建权限为 `0600` 的 `/etc/codex-assistant/codex-assistant.env`：

```text
CODEX_ASSISTANT_ACCESS_TOKEN=<随机 bearer token>
```

创建并授权 `/var/lib/codex-assistant`，安装 `codex-assistant.service`，然后执行：

```bash
systemctl daemon-reload
systemctl enable --now codex-assistant.service
curl -fsS http://127.0.0.1:3240/codex-assistant/health
systemctl status codex-assistant.service --no-pager
nginx -t && systemctl reload nginx
```

公网反向代理必须保留 `/codex-assistant/` 前缀，并将 `/api/v4/stream` 升级为 WebSocket。`codex-assistant-staging.service` 使用端口 `3241`、状态目录 `/var/lib/codex-assistant-staging`、发布目录 `/opt/codex-assistant-staging/current` 和独立环境文件，发布到 `staging.example.com`；生产和 staging 不得复用状态文件或 Token。

当前候选 schema 为版本 7，包含任务事件、任务快照、Trace 及可恢复记录归档。v6→v7 只允许执行一次历史归档整理；部署脚本先对一致 SQLite 快照做离线迁移演练，核对 schema、表集合和 `integrity_check`，成功后才切换服务并让服务在原库上执行同一前向迁移。其他未知版本或表集合必须中止；禁止移动原库并新建空库。health 接口包含活动记录与归档计数。故障排查和回滚规则见 [`../docs/operations.zh-CN.md`](../docs/operations.zh-CN.md)。

## 配置对应关系

- 生产 unit：`codex-assistant.service`，端口 3240，内存硬限制 320M，CPUQuota 25%。
- staging unit：`codex-assistant-staging.service`，端口 3241，内存硬限制 256M，CPUQuota 15%。
- 两个 unit 的 Node 路径均为 `/opt/node-v22.23.2-linux-x64/bin/node`；其他主机部署需调整为真实安装路径。
- `nginx-codex-assistant.locations.conf` 必须包含在已有 HTTPS server 块中；精确 stream location 设置 Upgrade、Connection、3600 秒读超时并关闭代理缓冲。
- 更新清单单独使用 `no-store`，版本化下载文件使用一年 immutable 缓存，因此不能覆盖已发布版本文件。

从 Windows 工作区运行以下命令发布服务，参数均为示例，执行前替换为自己的目标：

```powershell
.\scripts\deploy-production.ps1 -Server deployment-host -PublicOrigin https://server.example.com -NginxConfig /etc/nginx/sites-available/codex-assistant.conf
```

三个参数均必填，没有私人服务器默认值。SSH别名只配置在用户的SSH配置文件中，真实参数及部署报告保存在仓库外。脚本依赖scp、sudo权限和已存在的HTTPS站点配置；在目标HTTPS server块内配置 `include /etc/nginx/snippets/codex-assistant.locations.conf;`。自动插入仅适用于能够唯一定位既有 `/assets/` location的站点，否则直接报错，需手工配置include后再执行。服务健康检查最多等待120秒，失败会打印 systemd/journal 证据并保留回滚点。它发布服务 release，不负责构建和上传客户端安装包；客户端步骤见[发布文档](../docs/release.zh-CN.md)。

staging unit 只是配置模板，现有生产脚本不会替你发布 staging；需独立准备 release、环境文件和反向代理。生产脚本备份 systemd、Nginx 配置并使用 SQLite backup API 取得一致备份，遇到不兼容 schema 即退出，恢复范围见[回滚说明](../docs/release.zh-CN.md#服务端与回滚)。修改 include 文件前也应核对既有 HTTPS server 的位置，不能将本文件作为完整主站 Nginx 配置覆盖安装。
