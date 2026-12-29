"""指定 Android 模拟器的合成界面验收；需先启动 ui-server.ts。"""
import json, pathlib, time
import os
import urllib.request
import uiautomator2 as u2
out = pathlib.Path(__file__).resolve().parents[2] / 'artifacts/acceptance'
out.mkdir(parents=True, exist_ok=True)
SERIAL = os.environ.get('ANDROID_SERIAL')
PACKAGE = 'site.codexassistant.debug'
if not SERIAL:
    raise RuntimeError('Set ANDROID_SERIAL to the dedicated acceptance emulator.')
d = u2.connect(SERIAL)
report = {}

def dismiss_system_dialog():
    """专用 AVD 启动时偶发系统 UI 对话框；等待系统恢复后再验收。"""
    if d(text='Wait').exists:
        d(text='Wait').click()
        assert d(text='Wait').wait_gone(timeout=20), 'System UI did not recover'
    if d(text='Close app').exists:
        raise AssertionError('System UI is not responding; refusing to close it automatically')
    # Android 13+ 首次安装会弹出通知权限对话框；验收脚本只授予测试所需的通知权限，
    # 不跳过系统权限流程，也不把权限弹窗误判为应用内容。
    if d(text='Allow').exists:
        d(text='Allow').click()
        assert d(text='Allow').wait_gone(timeout=10), 'Notification permission dialog did not close'
def click(text):
    target = d(text=text)
    if not target.wait(timeout=5):
        # Compose 的无障碍节点在键盘收起/滚动后可能带有不可见的尾部节点；
        # 仅在唯一包含匹配时使用文本包含，避免点击同名的错误控件。
        target = d(textContains=text)
    assert target.wait(timeout=10), text
    assert target.count == 1, f'ambiguous accessibility label: {text}'
    target.click()

def click_occurrence(text, index):
    """点击同名控件中的指定项；用于详情页的标签、标题和提交按钮同名场景。"""
    deadline = time.time() + 15
    target = d(text=text)
    while time.time() < deadline:
        if target.count > index:
            break
        target = d(textContains=text)
        if target.count > index:
            break
        # TurnContent uses one native TextView for the status prefix and the
        # linked label; allow a short recompose window before declaring it absent.
        target = d(textContains=f"回合完成 {text}")
        if target.count > index:
            break
        time.sleep(.25)
    assert target.count > index, f'missing accessibility occurrence {index}: {text}'
    target[index].click()
def contains(text):
    assert d(textContains=text).wait(timeout=10), text

def scroll_to(text):
    """只滚动详情列表寻找控件，避免把页面级 Back 误用为收起输入法。"""
    deadline = time.time() + 20
    while time.time() < deadline:
        target = d(textContains=text)
        if target.count:
            return
        d.swipe_ext('up', scale=.4)
        time.sleep(.25)
    assert d(textContains=text).count, text
def edit_connection():
    """将当前应用指向本轮 UI 合成服务；兼容首次安装和已有配置。"""
    if d(text='保存并连接').exists or d(className='android.widget.EditText').exists:
        return
    if d(text='继续编辑').exists:
        click('继续编辑')
    if d(text='首次连接').exists:
        return
    if d(text='‹ 返回').exists:
        click('‹ 返回')
    # 已有配置时，先从任务页进入设置，再进入连接诊断编辑页。
    if not d(textContains='连接与诊断').exists and d(text='任务').exists:
        click('设置')
    # 设置根页使用完整可访问标签；只按子串点击会命中不可点击的 Text 节点，
    # 在部分 Compose/UiAutomator 版本中不会触发外层卡片的点击事件。
    diagnostic = d(text='查看连接与诊断  ›')
    if not diagnostic.exists:
        diagnostic = d(textContains='连接与诊断')
    if diagnostic.wait(timeout=10):
        # 入口卡片的 click 语义放在父节点；点击可见文字中心触发父级。
        bounds = diagnostic.info['bounds']
        d.click((bounds['left'] + bounds['right']) // 2, (bounds['top'] + bounds['bottom']) // 2)
    if d(text='编辑连接').wait(timeout=10):
        # Compose 将可点击语义放在外层卡片，Text 节点本身不可点击；
        # 以可访问文本的中心坐标触发其父级点击区域，兼容不同 UiAutomator 版本。
        target = d(text='编辑连接')
        bounds = target.info['bounds']
        d.click((bounds['left'] + bounds['right']) // 2, (bounds['top'] + bounds['bottom']) // 2)
    assert d(className='android.widget.EditText').wait(timeout=10) or d(text='首次连接').wait(timeout=10)
def configure_connection():
    edit_connection()
    fields = d(className='android.widget.EditText')
    # 标题会先于 Compose 输入节点出现，等待实际表单可访问后再填写。
    assert fields.wait(timeout=10), 'connection form fields'
    d(className='android.widget.EditText', instance=0).set_text('http://127.0.0.1:33241')
    d(className='android.widget.EditText', instance=1).set_text('synthetic-acceptance-token')
    click('保存并连接')
    assert d(text='移动端验收任务').wait(timeout=15), 'synthetic task should be available after connection'
try:
    dismiss_system_dialog()
    if d.app_current()['package'] != PACKAGE:
        d.app_start(PACKAGE)
    for _ in range(20):
        if d.app_current()['package'] == PACKAGE:
            break
        time.sleep(.5)
    dismiss_system_dialog()
    assert d.app_current()['package'] == PACKAGE
    configure_connection()
    # 服务首次同步后显示合成任务；点击任务卡进入详情页。
    contains('移动端验收任务')
    click('移动端验收任务')
    # 交互请求位于执行计划页；文本输入控件可能因列表滚动暂时不可见。
    d.swipe_ext('up', scale=.4)
    fields = d(className='android.widget.EditText')
    assert fields.exists, 'interaction form field'
    d(className='android.widget.EditText', instance=0).set_text('synthetic UI acceptance')
    if d.info.get('currentPackageName') != PACKAGE: raise AssertionError('wrong application')
    # Back 在 IME 未显示时会按页面返回关闭详情；只在系统确实显示 IME 时收起键盘。
    ime = d.shell('dumpsys input_method').output
    if 'mInputShown=true' in ime or 'mShowRequested=true' in ime:
        d.press('back')
        assert d(text='移动端验收任务').wait(timeout=5), 'detail page closed while hiding IME'
    scroll_to('提交全部回答')
    click('提交全部回答')
    assert d(text='选择本次验证范围').wait_gone(timeout=10)
    report['interaction'] = True
    click('回合摘要'); click('刷新摘要'); scroll_to('合成验收摘要')
    click('复制摘要'); contains('合成验收摘要')
    report['detail'] = True
    scroll_to('打开测试页面')
    click_occurrence('打开测试页面', 0)
    external_package = None
    for _ in range(50):
        current = d.app_current()['package']
        if current != PACKAGE:
            external_package = current
            break
        time.sleep(.2)
    assert external_package, 'HTTP(S) link must open outside the Android app'
    # The system browser can keep a blank tab after back on an AVD; foreground
    # the app explicitly instead of treating browser task-stack behavior as a
    # product failure.
    d.app_start(PACKAGE)
    time.sleep(.5)
    assert d.app_current()['package'] == PACKAGE, 'app must remain launchable after external link'
    report['externalLink'] = True
    scroll_to('验收图片.png')
    assert d(textStartsWith='image/png ·').exists, 'inline media metadata'
    image = d(description='验收图片.png')
    assert image.wait(timeout=10), 'inline image preview'
    bounds = image.info['bounds']
    assert bounds['right'] - bounds['left'] >= 100 and bounds['bottom'] - bounds['top'] >= 50, 'image preview must have a visible rendered area'
    assert d(textContains='本地文本附件预览成功。').wait(timeout=10), 'local text attachment preview'
    assert not d(text='已保存到本机缓存，可离线查看。').exists, 'redundant cache status must stay hidden'
    assert d(text='重试附件').wait(timeout=10), 'failed relay must expose a retry action'
    click('重试附件')
    assert d(text='重试附件').wait(timeout=10), 'refreshing the detail must keep the retry path available'
    assert not d(text='其他附件').exists, 'attached media must not be repeated in the shelf'
    d.screenshot(str(out/'android-media.png'))
    report['mediaPreview'] = True
    report['attachmentRetry'] = True
    # “发送消息”同时是标签、区块标题和提交按钮，按层级顺序选中标签。
    click_occurrence('发送消息', 0)
    fields = d(className='android.widget.EditText')
    assert fields.count >= 1, 'message composer field'
    message = fields[-1]
    message.set_text('synthetic-message')
    # 消息输入框位于详情滚动区域底部；按 Compose 可访问按钮的唯一文字匹配提交。
    # 页面顶部也有“发送消息”标签；先把详情滚动到编辑器底部，
    # 否则无障碍树会命中标题而不是实际发送按钮。先收起输入法，避免按钮被键盘遮挡。
    ime = d.shell('dumpsys input_method').output
    if 'mInputShown=true' in ime or 'mShowRequested=true' in ime:
        d.press('back')
        assert d(text='‹ 返回').wait(timeout=5), 'detail page closed while hiding IME'
    d(scrollable=True)[-1].scroll.toEnd(max_swipes=20)
    send_buttons = d(text='发送消息')
    assert send_buttons.count >= 2, 'message send action'
    # Compose/Android 无障碍树会随滚动位置改变同名 Text 节点数量；
    # 发送按钮文字位于详情列表底部，点击其可见中心触发父级按钮，不依赖固定序号。
    bounds = send_buttons[-1].info['bounds']
    d.click((bounds['left'] + bounds['right']) // 2, (bounds['top'] + bounds['bottom']) // 2)
    scroll_to('工作站已接受消息')
    assert d(className='android.widget.EditText')[-1].get_text() == ''
    report['sendAccepted'] = True
    d(className='android.widget.EditText')[-1].set_text('retained-draft')
    click('‹ 返回'); click('移动端验收任务')
    click_occurrence('发送消息', 0)
    assert d(className='android.widget.EditText')[-1].get_text() == 'retained-draft'
    click('清空草稿')
    assert d(className='android.widget.EditText')[-1].get_text() == ''
    report['draft'] = True
    d.screenshot(str(out/'android-message.png'))
    click('‹ 返回'); click('设置'); click('外观'); click('深色')
    assert d(text='深色').right(text='已应用').wait(timeout=5)
    time.sleep(.5)  # 等待Compose重组和系统栏绘制，截图不能取上一帧。
    d.screenshot(str(out/'android-settings-dark.png'))
    click('‹  返回设置'); click('任务')
    click('移动端验收任务')
    request = urllib.request.Request('http://127.0.0.1:33241/acceptance/task', data=b'{}', headers={'Content-Type': 'application/json'}, method='DELETE')
    with urllib.request.urlopen(request, timeout=5) as response:
        assert json.load(response).get('removed') is True
    assert d(text='设置').wait(timeout=10), 'primary navigation must return after the selected task is removed'
    report['staleSelectionNavigation'] = True
    report['completed'] = True
finally:
    (out/'android-smoke.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n',encoding='utf-8')
print(json.dumps(report,ensure_ascii=False))
