# 安全边界

## 凭据和传输

Windows Token 用 Electron safeStorage 加密；Android 用 Keystore AES-GCM。保存的 Token 不由 connection.get 回填 renderer；输入框仍会暂时持有用户本次输入。Token 长度 16–4096，客户端只接受 HTTPS 根地址或回环 HTTP，拒绝 userinfo、API 子路径、query 和 fragment。Android Release 禁用明文，Debug 默认 127.0.0.1，模拟器用 adb reverse。

服务器默认回环监听，生产由 Nginx 终止 TLS。任务、Trace 与 WebSocket 必须认证；health 公开资源计数，不含业务正文。共享 Bearer Token 持有者同权，工作站角色不是另一套权限。部署面向单工作站个人使用，不提供多租户隔离。

## 信任边界

Electron 使用 contextIsolation、sandbox、关闭 nodeIntegration；IPC 同时校验当前窗口 webContents 和精确本地页面 URL。禁止窗口导航与 window.open。只通过窄 preload API 调用功能；更新下载仅打开 HTTPS。Markdown 使用禁用 HTML 的解析器，原文不能产生 script；受 CSP 和禁止外部导航共同约束。

服务端严格校验协议对象、字段长度、HTTP/WS 载荷大小；控制响应关联请求所属工作站、requestId、threadId。只有一个在线控制器，重复请求和非法所有权拒绝。动态交互的答案仍由工作站按原始官方 schema 校验。

自动快照只上传脱敏标题、项目名、计划、状态、动作类型、时间和公开 Goal。sanitizeText 移除常见路径、密钥形状、多余空白并截断，不保证识别所有业务秘密。主动消息、主动详情、审批上下文和回答是用户要求传输的内容，不能把“自动同步脱敏”扩展成它们不含正文的承诺。服务端只中转控制正文，不将完整历史存入任务库。

Trace 直接上传、exporter 和桌面本地日志均按同一白名单投影，普通错误文本替换为安全代码。Android日志不保存正文。诊断数据仍包含关联ID，分享前需审查。rollout的文件时间只是可修改的观测证据，不是可信的进程证明。

服务端任务快照和关联任务事件保存在SQLite；schema7将v6历史快照与事件移入带30天恢复期的独立归档表。归档列表/恢复/永久清空均需共享Bearer Token；该Token无单设备隔离，因此持有者可以查看或修改全部服务器任务及恢复数据。任务库不保存完整Codex回合正文、媒体文件或原始文件路径；媒体仅在服务内存短时中继，Android与桌面端再保存到各自本地缓存，不进入任务库。客户端本地记录与服务器记录独立管理。

## 发布和工作区

不提交Token、私钥、keystore、密码、本地配置、数据库、安装包或过程日志。私人服务器域名/IP、SSH别名、个人账号/邮箱、本机绝对路径、真实业务计数及部署标识也属于非公开信息，文档、测试、应用默认值和脚本均不得硬编码。示例使用保留域名 `server.example.com`、合成账号及 `<release-id>`；操作人员通过脚本必填参数传入真实目标，个人部署配置保存在仓库外。Android正式版首次启动由用户填写服务地址。

提交前执行 `npm run check:privacy`，检查Git索引内容中的非示例地址、个人路径、常见凭据和私有文件；命中只输出文件、行号和规则，不回显原文。忽略规则和模式检查不能替代人工审查，图片和新第三方链接仍需核实。测试使用合成标识，不记录真实会话正文、个人身份或路径。

普通删除提交不能清除Git历史、旧安装包或第三方克隆。发现历史暴露后，先停止继续写入真实信息，在仓库外保存受限备份并核实范围；涉及凭据时撤销或轮换。历史重写会改变提交ID并影响协作者，须明确授权后处理相关远端引用；远端缓存及第三方副本还需单独清理，不能承诺通过一次推送彻底撤回。

Android 更新需要原 release keystore；Windows 构建默认未签名，不能声称可信发布者。下载由浏览器执行，两端不自动校验下载字节哈希，发布端必须完整下载后比对 SHA-256。

清理脚本仅删除固定的生成路径，验证目录边界并拒绝目录链接；不修改业务状态或仓库外签名材料。旧协议直接拒绝，损坏 outbox 保留现场，不以静默重置掩盖错误。

## 当前依赖审计

历史结果：2026-10-23 的锁文件通过官方 npm 安全审计，生产与开发依赖报告漏洞均为 0；此结论只代表当时已知公告。

2026-12-28 当前锁文件复核：直接依赖为 Electron `44.13.3`、electron-builder `27.0.0-alpha.18`、ws `8.23.4`、semver `7.8.6`。对官方 npm registry 执行 `npm audit --omit=dev` 与完整 `npm audit` 均报告 0 项漏洞；Windows NSIS 构建已验证。此前 `electron-builder 26.18.1` 锁文件的构建依赖审计结果已被更新后的锁文件取代，不代表当前状态。builder 27 当前仍是预发布版本，选用理由与后续升级规则见[发布说明](release.zh-CN.md)；不会为规避审计降级到已知含漏洞的旧版本。审计只反映运行时查询到的公告与锁文件，不代表不存在未披露问题。

Android 当前 `targetSdk=35`，安装包由自托管下载站和 GitHub 直接分发，不通过 Google Play。Google Play 从2026-08-31起要求新应用及更新以 API 36 或更高为目标；若将来切换到 Play 分发，必须先升级目标 SDK并验收其新运行行为（见[Google Play 目标 API 要求](https://developer.android.com/google/play/requirements/target-sdk)）。`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 是为用户主动开启息屏及时同步保留的功能；Android lint会提示该权限涉及 Play 政策。Play仅在 Doze/待机限制确实妨碍应用核心功能时允许申请直接豁免，因此渠道切换前需按正式分发说明重新审查，不能以忽略 lint 代替政策判定（见[Doze/电池豁免政策](https://developer.android.com/training/monitoring-device-state/doze-standby)）。

审计结果只反映该时点公告和锁文件，不保证没有未披露漏洞；不以关闭校验、降级运行时或降低CSP作为规避方式。
