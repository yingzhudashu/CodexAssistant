# 隔离验收脚本

本地命令在仓库根目录执行。合成测试使用临时 SQLite、占位 Token 和明确指定的专用 Android 模拟器；设置 `ANDROID_SERIAL` 后脚本只对该设备运行，不连接生产、不操作其他手机。生产只读检查单独列在下方，不进入默认测试命令。可再生报告写入 artifacts/acceptance（网络脚本使用 artifacts/network-recovery）；运行 npm run clean 会清理列明的报告和历史过程目录，但保留混有发行解包与私有交付材料的 artifacts 主验收目录。

## 自动质量检查

```powershell
npm run build
npm test
npm run check:format
npm run check:docs
npm run check:privacy
npm run check:design
python docs/frontend-design/render.py
python docs/frontend-design/validate.py
npm run test:ui
npm run perf:server
npm run test:endurance
```

Node测试包含真实本地HTTP/SQLite/WS与Monitor的完整往返，只有官方进程和消息宿主使用合成夹具。Electron真实renderer使用合成IPC验证，不向真实Desktop写消息；覆盖连接切换后的旧回执隔离与放弃编辑清除临时Token。持续同步30分钟使用真实HTTP/WS、1000个任务、每5分钟重连，只有completed=true且游标/任务数匹配及RSS增长门槛通过才算完成；不是完整历史内容一致性或生产SLA验证。

设计静态检查仅需Python标准库；可选 `validate.py --visual` 需要Playwright、Pillow和本机Edge，执行所有SVG越界/HTML图片及锚点检查，报告输出到 artifacts/acceptance/design，禁止写回设计源目录。

## Android模拟器

先构建Debug APK（包名 `site.codexassistant.debug`，与正式包隔离应用数据，可安全并装）。启动独立AVD并设置`ANDROID_SERIAL`为本次设备序列号；所有ADB命令必须带该序列号。脚本不猜测设备名，不会默认操作已连接设备。端口33241供ui-server、network-recovery-server、official-android互斥使用。

```powershell
python -m venv "$env:TEMP\codexassistant-acceptance-venv"
& "$env:TEMP\codexassistant-acceptance-venv\Scripts\python.exe" -m pip install -r scripts/acceptance/requirements.txt
node --import tsx scripts/acceptance/ui-server.ts
```

另开终端安装Debug APK并执行 `adb -s $env:ANDROID_SERIAL reverse tcp:33241 tcp:33241`，然后直接运行虚拟环境Python的 `scripts/acceptance/android-smoke.py`。脚本会在首次连接或已有配置下填写根地址 `http://127.0.0.1:33241` 和占位Token `synthetic-acceptance-token`，保存后继续验收。它提交合成多选/文本、读详情、发合成消息并验证草稿和主题；ui-server不调用真实Codex。首次安装出现通知权限提示时，先在专用AVD内选择允许或拒绝，再运行脚本。AVD若显示 System UI 无响应，只选择 Wait 并等待系统恢复；脚本不会自动关闭应用或忽略该对话框。

停止ui-server后启动 `node --import tsx scripts/acceptance/network-recovery-server.ts`，保持应用已配置隔离地址并运行 `android-network-recovery.py`。脚本检查20次前后台新快照、3次断网恢复、服务端关闭恢复和writes不增长。恢复原先启用的网络接口，finally恢复测试前设置；没有连接Wi-Fi的AVD不能靠只启用Wi-Fi恢复蜂窝网络。

`android-ui.py` 提供dump/tap/fill/screenshot/back，用可访问性树定位。测试后关闭本轮启动的模拟器和本地服务器。物理设备、OEM电池策略、读屏、真实锁屏声音仍需独立验收。

## 真实Codex边界

`official-smoke.ts` 会创建临时官方线程并驱动选项交互；`official-android.ts` 会通过官方线程完成手机回答；`desktop-message.ts <threadId>` 会向指定现有Desktop会话发送消息。这些脚本可能调用模型或写真实会话，**默认质量命令不执行**，必须先明确授权验收目标。只读启动/list/Goal验证不等于真实消息发送验证。本轮仅在用户指定的“测试会话”发送了 1 条明确授权的手机链路验收消息；其他真实会话未触碰。

## 生产部署后只读检查

完成目标服务器部署后，将 `production-readonly.mjs` 复制到该服务器临时目录，再运行 `/opt/node-v22.23.2-linux-x64/bin/node /tmp/production-readonly.mjs https://server.example.com`。HTTPS根地址为必填参数，执行前替换为自己的目标，不在脚本中保存私人域名。执行用户需能读取 `/etc/codex-assistant/codex-assistant.env`；脚本复用当前release的ws依赖。执行结束删除本次上传的脚本，包含真实计数的输出仅保存在仓库外。

检查范围包括公网 health、未授权请求401、授权任务快照、WSS鉴权/订阅/释放、HTTP Trace父节点及非法查询422。脚本不发送业务事件或控制消息，凭据不离开服务器；诊断请求仍会产生正常Trace记录。输出仅为布尔结果与数量，不包含真实任务正文或标识。为可靠比较HTTP/WS计数和业务事件数，选择业务上传空闲窗口；并发业务变更可能使一致性断言失败，需核实原因，不能自动重置数据。

## Android后台通知

停止其他33241端口夹具，运行 `node --import tsx scripts/acceptance/notifications-server.ts`，在专用模拟器安装Debug包并配置回环地址与合成Token；显式设置 `ANDROID_SERIAL` 为该设备序列号后执行 `python scripts/acceptance/android-notifications.py`。脚本等待实际前台服务及初始快照，再检查系统活动通知记录中的最新标题，覆盖12次后台变化、重连补报、40次突发事件、授予电池豁免后的强制休眠、唤醒恢复和短时CPU锁释放。记录总耗时包含ADB轮询，不等于纯应用耗时；Trace只测到系统API调用结束。

仅对专用模拟器临时改变deviceidle白名单、休眠和电池状态，finally恢复；不操作物理手机。通知声音以构造参数和系统状态检查为主，实际音量/勿扰/厂商行为需要真机确认。Release包另外检查首次启动、连接表单、设置和specialUse服务启动；业务通知链路在合成Debug环境测试。
