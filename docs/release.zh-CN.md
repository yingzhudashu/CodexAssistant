# 构建与发布

发布状态：**待发布**。当前源码候选为 Windows `2.0.25`、Android `2.0.23`（`versionCode=26`），协议 `codex-assistant.v4`，SQLite schema=`7`。服务端候选已在既有服务器完成备份、schema6→7 隔离迁移演练并运行在线 v4 健康检查；Windows `2.0.25` 已在本机完成覆盖安装，并已上传服务器下载站完成公网大小/缓存校验。Android 新包必须使用历史 Release keystore，当前工作区和已配置的仓库外路径均未找到该密钥，因此不能生成可覆盖旧包的正式 APK，也不能用新密钥替代。

本页的“待发布”不是代码未完成，而是发布凭据门未满足：Android 签名材料缺失、物理 OEM 和真实手机→服务器→Windows Desktop 全链路仍需设备验收。不得把 Debug APK、未签名 Windows 安装器或合成链路当成正式发布物。服务端当前运行的是 schema7/v4 候选，旧 v3 客户端按设计返回 404，不保留兼容层。

## 当前版本与升级边界

| 组件 | 源码候选 | 当前可交付状态 |
|---|---:|---|
| Windows | `2.0.25` | 已构建、安装到本机并发布到服务器下载站；NSIS 安装器未签名 |
| Android | `2.0.23` / `versionCode=26` | Debug 构建已验收；Release 需要历史签名密钥 |
| 服务端 | `codex-assistant.v4` / schema `7` | 已部署候选并通过回环、公网健康检查 |

Windows 升级前从托盘菜单“退出”工作站，安装后重新打开并确认连接、采集状态和 outbox；仅关闭窗口会继续在托盘运行。Android 覆盖安装必须沿用既有 Release 签名，已保存的连接地址、Token、主题和本地记录不会因升级被清空。首次使用请在设置页填写 HTTPS 根地址和 Token；地址不追加 `/api/v4`。

Android 正式包安装后检查通知权限、前台服务通知渠道和电池优化状态。需要息屏持续同步时，打开“允许后台持续连接”，并按设备厂商要求允许自启动和后台运行。普通通知延迟先按[运维手册](operations.zh-CN.md#android-生命周期)排查，不要卸载应用。

## 质量门

```powershell
npm ci
npm run build
npm test
npm run check:format
npm run check:docs
npm run check:privacy
npm run check:design
npm audit --omit=dev --registry=https://registry.npmjs.org
npm audit --registry=https://registry.npmjs.org
python docs/frontend-design/validate.py
npm run test:ui
npm run perf:server
```

当前官方 npm registry 的生产依赖和全量依赖审计均为 0 项；Electron 打包链已升级到 `electron-builder 27.0.0-alpha.18` 并完成构建验证。若后续上游稳定版提供同等修复，应优先升级到稳定版；在稳定版可验证前，不再为了“看起来稳定”降级到含已知高危公告的旧主版本。任何新的高危公告都必须先升级；没有安全升级且确认不影响产品构建时，才允许降级，并需重新跑完整构建与测试。

Android 在 `android` 目录执行：

```powershell
.\gradlew.bat checkKotlinFormat :app:testDebugUnitTest :app:assembleDebug :app:lintDebug
```

构建通过不等于真实手机验收；必须同时记录模拟器/真机、消息链路、后台生命周期和签名校验结果。

## 安装包

```powershell
.\scripts\build-windows-production.ps1
.\scripts\build-android-production.ps1 -SigningProperties C:\secure\codexassistant\android-release.properties
```

Windows 构建复用项目锁定的 Electron，输出到 `artifacts/windows`，记录大小、SHA-256 和 `signatureStatus=NotSigned`。Android Release 构建从仓库外读取 keystore 和四个签名属性，执行 R8 与 `apksigner verify`，输出到 `artifacts/android`；缺任一材料立即失败，不创建替代签名，不把 Debug APK 冒充 Release。

## 联合下载清单

服务器下载目录为 `/srv/www/codex-assistant/downloads`。版本化文件不可覆盖同名不同字节的包；先上传到独立临时目录并完整校验 SHA-256，再以无 BOM 临时文件原子替换 `manifest.json`。清单使用 `no-store`，安装包使用一年 `immutable` 缓存。

联合清单包含 `product`、`protocolVersion`、`releasedAt`、`downloads.windows` 和 `downloads.android`。平台项必须包含 `url`、`file`、`sha256`、`sizeBytes`、`versionName`；Windows 还要有 `signatureStatus`，Android 还要有递增 `versionCode`。脚本拒绝版本倒退和同名不同字节覆盖；上传失败保留旧清单和临时现场。

发布命令（主机和 HTTPS 根地址必须使用本机 SSH 配置中的真实值）：

```powershell
.\scripts\publish-clients-production.ps1 -Server deployment-host -PublicOrigin https://server.example.com
```

Android 签名材料缺失时使用 `scripts/publish-windows-production.ps1` 只发布 Windows；该脚本保留服务器上已验证的 Android `2.0.21/code24` 条目，并把联合清单协议更新为 v4。不能把旧 APK 改名成 `2.0.23`；两端联合清单必须始终反映可验证的实际文件。Android keystore 补齐后，再使用两端联合发布脚本上传并校验新 APK。

Windows 单独发布命令：

```powershell
.\scripts\publish-windows-production.ps1 -Server deployment-host -PublicOrigin https://server.example.com
```

## 服务端部署与回滚

```powershell
.\scripts\deploy-production.ps1 -Server deployment-host -PublicOrigin https://server.example.com -NginxConfig /etc/nginx/sites-available/codex-assistant.conf
```

脚本使用既有 SSH 配置、公钥认证、`scp`、`sudo` 和固定 Node 22 路径。切换前备份 systemd、Nginx 配置以及 SQLite 主库/WAL/SHM，并使用 SQLite backup API 检查 `integrity=ok`。schema6 仅允许一次性前向整理到 schema7：先在一致快照上演练并检查表集合、schema 和完整性，再切换服务；未知 schema 或表集合直接中止，原库保持原位。健康检查最多等待 120 秒，失败时输出 systemd/journal 证据并保留备份，不删除旧 release。

服务健康必须同时满足回环和公网 `/codex-assistant/health` 返回 `protocolVersion=codex-assistant.v4`；客户端消息发送还要使用明确授权的测试会话。回滚只用于部署故障恢复，不是协议兼容层或静默数据重置。

## GitHub Releases

正式发布前检查源码版本、构建 manifest、APK 证书指纹、Windows 载荷版本、大小和 SHA-256。先创建草稿 Release，上传两份已签名/校验的安装包和 `SHA256SUMS.txt`，再核对标签和附件；原始报告、私有仓库坐标、Token、SSH 信息只保存在仓库外或忽略的证据目录。

公开材料只引用本仓库 Releases 入口，不写维护者账号、私有域名或凭据。GitHub Release 与私有服务器下载清单分别管理，任何一方都不能用旧包改名冒充新版本。

需要保留交付物时先复制到工作区之外，再执行 `npm run clean -- -WhatIf` / `npm run clean`。清理不得删除数据库备份、发布回滚点或最终验收证据。
