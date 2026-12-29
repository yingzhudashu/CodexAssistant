const root = document.querySelector("#app");
const labels = {
  running: "进行中",
  completed: "已完成",
  failed: "失败",
  needs_action: "待确认",
};
const steps = {
  pending: "待开始",
  in_progress: "执行中",
  completed: "完成",
  failed: "失败",
};
const fresh = { fresh: "近期数据", stale: "缓存数据", unavailable: "无法采集" };
const turns = {
  inProgress: "进行中",
  completed: "回合完成",
  interrupted: "回合中断",
  failed: "回合失败",
};
const s = {
  interactions: [],
  tasks: [],
  connection: null,
  sync: "connecting",
  ready: false,
  desktopControlConnected: false,
  loaded: false,
  page: "tasks",
  selected: null,
  tab: "plan",
  detail: null,
  cursor: null,
  epoch: 0,
  connectionEpoch: 0,
  loading: false,
  error: "",
  detailError: "",
  notice: "",
  lastSync: null,
  query: "",
  filter: "all",
  theme: localStorage.getItem("ca.theme") || "system",
  draft: new Map(),
  pending: new Set(),
  sent: new Map(),
  form: null,
  saving: false,
  reveal: false,
  discard: false,
  update: null,
  checking: false,
  menu: false,
  mediaSources: new Map(),
  mediaLoading: new Set(),
  mediaEpoch: 0,
};
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
// 搜索项只按字面文本匹配；转义原文片段，避免输入进入HTML解释。
const escapeRegExp = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const highlight = (value, query) => {
  const text = String(value ?? "");
  const needle = String(query ?? "").trim();
  if (!needle) return esc(text);
  const matcher = new RegExp(`(${escapeRegExp(needle)})`, "gi");
  let output = "";
  let cursor = 0;
  text.replace(matcher, (match, _group, offset) => {
    output += esc(text.slice(cursor, offset));
    output += `<mark>${esc(match)}</mark>`;
    cursor = offset + match.length;
    return match;
  });
  return output + esc(text.slice(cursor));
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short",
  timeStyle: "long",
});
const fmt = (v) =>
  v && Number.isFinite(new Date(v).getTime())
    ? dateFormat.format(new Date(v))
    : "未提供";
const paths = {
  tasks: "M4 5h16v15H4z M8 3v4 M16 3v4 M8 12h8 M8 16h5",
  connection: "M8 12h8 M9 7H6a5 5 0 000 10h3 M15 7h3a5 5 0 010 10h-3",
  appearance: "M12 3a9 9 0 109 9h-9z",
  about: "M12 8v.1 M12 11v6 M21 12a9 9 0 11-18 0 9 9 0 0118 0",
  back: "M14 5l-7 7 7 7",
  menu: "M4 6h16 M4 12h16 M4 18h16",
  search: "M21 21l-5-5 M18 10a8 8 0 11-16 0 8 8 0 0116 0",
};
const icon = (n) =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[n] || paths.tasks}"/></svg>`;
const status = () =>
  !s.connection?.configured
    ? "未配置"
    : {
        connecting: "连接中",
        syncing: "同步中",
        connected: "已连接",
        offline: "离线",
      }[s.sync] || "未提供";
const card = (title, body) =>
  `<section class="surface"><h2>${title}</h2>${body}</section>`;
const pair = (name, value) =>
  `<div><dt>${name}</dt><dd>${esc(value ?? "未提供")}</dd></div>`;
function theme() {
  document.documentElement.dataset.theme =
    s.theme === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : s.theme;
}
function auth() {
  const d = s.form || { apiUrl: s.connection?.apiUrl || "", token: "" };
  return `<section class="connection-page" data-screen="CA-01 CA-02"><div class="brand">${icon("connection")}<strong>CodexAssistant</strong></div><div class="surface auth-card"><span class="eyebrow">连接工作站</span><h1>${s.connection?.configured ? "编辑连接" : "让进度随时可见"}</h1><p class="muted">连接你的服务，查看 Codex 任务进度与回合摘要。</p><form id="connect"><label for="api-url">服务地址</label><input id="api-url" name="apiUrl" type="url" value="${esc(d.apiUrl)}" placeholder="https://your-server.example" required><small>使用 HTTPS 站点根地址。本机调试支持回环 HTTP。</small><label for="token">访问令牌</label><div class="secret-field"><input id="token" name="token" type="${s.reveal ? "text" : "password"}" value="${esc(d.token)}" minlength="16" maxlength="4096" required autocomplete="off"><button type="button" data-reveal>${s.reveal ? "隐藏" : "显示"}</button></div><small>已有令牌不会回填，请重新输入。</small>${s.error ? `<p class="error" role="alert">${esc(s.error)}</p>` : ""}<div class="actions"><button class="primary" ${s.saving ? "disabled" : ""}>${s.saving ? "保存中…" : s.connection?.configured ? "保存并重连" : "保存并连接"}</button>${s.connection?.configured ? '<button type="button" data-cancel>取消</button>' : ""}</div></form></div><p class="muted">Windows 工作站 · Android 手机和平板</p></section>`;
}
function list() {
  const q = s.query.trim().toLocaleLowerCase();
  const tasks = s.tasks.filter(
    (t) =>
      (s.filter === "all" || t.status === s.filter) &&
      (!q ||
        `${t.title} ${t.projectName || ""} ${labels[t.status] || ""}`
          .toLocaleLowerCase()
          .includes(q)),
  );
  const resultCount =
    tasks.length === s.tasks.length
      ? `${tasks.length} 项`
      : `${tasks.length} / ${s.tasks.length} 项`;
  const emptyTitle =
    !s.tasks.length && !s.lastSync ? "等待首次同步" : "暂无符合条件的任务";
  const emptyDescription =
    tasks.length || (!s.query && s.filter === "all")
      ? "任务采集后会显示在这里，可调整搜索与筛选条件。"
      : `没有匹配“${esc(s.query.trim() || labels[s.filter] || "当前筛选")}”的任务。`;
  return `<section class="task-list" data-screen="CA-03 CA-13"><div class="list-tools"><label class="search">${icon("search")}<input id="search" type="search" value="${esc(s.query)}" placeholder="搜索任务、项目或状态" aria-label="搜索任务"></label><select id="filter" aria-label="筛选任务状态">${["all", ...Object.keys(labels)].map((v) => `<option value="${v}" ${s.filter === v ? "selected" : ""}>${v === "all" ? "全部状态" : labels[v]}</option>`).join("")}</select>${s.query || s.filter !== "all" ? '<button data-clear-filters aria-label="清除搜索和状态筛选">清除筛选</button>' : ""}</div><div class="section-heading"><h2>任务列表</h2><small>${resultCount}</small></div><div class="task-scroll" data-scroll="list">${
    !s.loaded
      ? '<p class="skeleton" role="status">正在读取任务…</p>'
      : tasks.length
        ? tasks
            .map((t) => {
              const p = t.plan || [];
              const done = p.filter((x) => x.status === "completed").length;
              return `<button class="task-card ${s.selected === t.id ? "selected" : ""}" data-task="${esc(t.id)}" aria-pressed="${s.selected === t.id}"><span class="card-top"><small>${highlight(t.projectName || "Codex 工作站", s.query)}</small><span class="status ${esc(t.status)}">${highlight(labels[t.status] || t.status, s.query)}</span></span><strong>${highlight(t.title, s.query)}</strong>${p.length ? `<small>${done} / ${p.length} 步骤完成</small><progress max="${p.length}" value="${done}" aria-label="执行计划进度"></progress>` : ""}<small class="task-updated">任务更新于 ${fmt(t.updatedAt)}</small><small class="freshness ${esc(t.freshness)}"><i aria-hidden="true"></i>${fresh[t.freshness] || "未提供"}</small></button>`;
            })
            .join("")
        : `<div class="empty">${icon("tasks")}<h3>${emptyTitle}</h3><p>${emptyDescription}</p></div>`
  }</div></section>`;
}
function readable(turn) {
  return window.contentRenderer.extractText(turn) || "此内容请在工作站查看";
}
function mediaKey(media) {
  return media?.id
    ? `id:${media.id}`
    : `unavailable:${media?.name || ""}:${media?.reason || ""}:${media?.mimeType || ""}:${media?.byteLength ?? ""}`;
}
function detailV2() {
  const t = s.tasks.find((task) => task.id === s.selected);
  if (!t) return "";
  const turns = s.detail?.turns || [];
  const media = s.detail?.media || [];
  const attachedKeys = new Set(
    turns.flatMap((turn) =>
      Array.isArray(turn?.mobileMedia) ? turn.mobileMedia.map(mediaKey) : [],
    ),
  );
  const unattachedMedia = media.filter(
    (item) => !attachedKeys.has(mediaKey(item)),
  );
  const historyHtml = turns.length
    ? turns
        .map((turn) =>
          window.contentRenderer.renderTurn(turn, {
            media: Array.isArray(turn?.mobileMedia) ? turn.mobileMedia : [],
            mediaSources: s.mediaSources,
            mediaLoading: s.mediaLoading,
          }),
        )
        .join("")
    : '<div class="empty"><h3>暂无回合摘要</h3><p>工作站连接后可手动刷新。</p></div>';
  return `<section class="task-detail" data-screen="CA-04 CA-05 CA-06 CA-07"><div class="detail-heading"><button class="icon" data-close aria-label="返回任务列表">${icon("back")}</button><div><span class="eyebrow">任务详情</span><h2>${esc(t.title)}</h2><p class="detail-subtitle">${esc(t.projectName || "Codex 工作站")}</p></div></div><div class="detail-meta"><span class="status ${esc(t.status)}">${labels[t.status] || esc(t.status)}</span><small class="freshness ${esc(t.freshness)}"><i aria-hidden="true"></i>${fresh[t.freshness] || "未提供"}</small><small class="detail-meta-time">更新于 ${fmt(t.updatedAt)}</small></div><nav class="tabs" aria-label="任务详情分区">${[
    ["plan", "概览"],
    ["history", "回合与附件"],
    ["message", "发送消息"],
  ]
    .map(
      ([id, label]) =>
        `<button data-tab="${id}" aria-current="${s.tab === id ? "page" : "false"}">${label}</button>`,
    )
    .join(
      "",
    )}</nav><div class="detail-scroll" data-scroll="detail">${window.interactionForms.render(
    s.interactions.filter((r) => r.threadId === t.id),
    s.ready,
  )}${t.error ? `<p class="error" role="alert">${esc(t.error.message)}</p>` : ""}${t.activeFlags?.includes("waitingOnApproval") ? '<p class="notice">请在工作站处理审批</p>' : ""}${s.tab === "plan" ? `<section class="focus-summary"><span class="eyebrow">当前目标</span><h3>${esc(t.goal?.objective || "未提供目标说明")}</h3>${t.goal ? `<div class="summary-metrics"><span><strong>${esc(t.goal.tokensUsed)}</strong><small>已使用 Token</small></span><span><strong>${esc(t.goal.timeUsedSeconds)} 秒</strong><small>运行时长</small></span></div>` : ""}</section><section class="content-section"><div class="section-heading"><div><span class="eyebrow">执行计划</span><h3>推进进度</h3></div><small>${t.plan.length ? `${t.plan.filter((p) => p.status === "completed").length}/${t.plan.length} 已完成` : "无计划"}</small></div>${t.plan.length ? `<ol class="plan-list">${t.plan.map((p, i) => `<li><span class="step-number ${p.status}">${p.status === "completed" ? "✓" : i + 1}</span><div><strong>${esc(p.title)}</strong><small>${steps[p.status] || esc(p.status)}</small></div></li>`).join("")}</ol>` : '<p class="muted">此任务未提供执行计划。</p>'}</section>` : ""}${s.tab === "history" ? `<div class="history-toolbar"><div><span class="eyebrow">阅读模式</span><h3>回合与附件</h3></div><div class="actions"><button data-copy-summary>复制全文</button><button data-refresh-detail ${s.loading ? "disabled" : ""}>刷新</button></div></div>${s.detailError ? `<p class="error" role="alert">${esc(s.detailError)}</p>` : ""}${s.loading && !s.detail ? '<p role="status" class="skeleton">正在读取回合…</p>' : historyHtml}${window.contentRenderer.renderMediaShelf(unattachedMedia, s.mediaSources, s.mediaLoading)}${s.cursor ? `<button data-history ${s.loading ? "disabled" : ""}>${s.loading ? "加载中…" : "加载更早回合"}</button>` : ""}` : ""}${s.tab === "message" ? card("向工作站发送消息", `<p class="muted">Enter 发送，Shift+Enter 换行。消息不会自动重发。</p>${s.sent.has(t.id) ? `<p class="notice" role="status">${esc(s.sent.get(t.id))}</p>` : ""}<form id="message-form"><label for="message">消息正文</label><textarea id="message" rows="5" maxlength="20000" placeholder="补充需求或继续当前任务…">${esc(s.draft.get(t.id) || "")}</textarea><div class="actions"><small id="count">${(s.draft.get(t.id) || "").length} / 20000</small><button type="button" data-clear-draft>清空草稿</button><button id="send" class="primary" ${!s.ready || s.pending.has(t.id) || !s.draft.get(t.id)?.trim() ? "disabled" : ""}>发送消息</button></div>${!s.ready ? '<p class="notice">本机 Codex 服务尚未就绪。草稿已保留，就绪后请手动发送。</p>' : ""}</form>`) : ""}</div></section>`;
}

function content() {
  if (s.page === "tasks")
    return `<div class="tasks-workspace ${s.selected ? "with-detail" : ""}">${list()}${detailV2()}</div>`;
  if (s.page === "connection")
    return `<section class="page-content" data-screen="CA-12">${card("连接状态", `<dl>${pair("数据同步", status())}${pair("手机消息转发", s.desktopControlConnected ? "工作站控制通道已连接" : "工作站控制通道未连接")}${pair("服务地址", s.connection?.apiUrl)}${pair("最近采集", fmt(s.lastSync))}</dl><div class="actions"><button class="primary" data-refresh-state>重新读取状态</button><button data-edit>编辑连接</button></div>`)}${card("Windows 工作站", `<p>关闭窗口后继续在托盘运行。双击托盘图标恢复窗口，右键菜单选择“退出”停止采集。</p><details><summary>诊断详情</summary><p>设备 ${esc(s.connection?.deviceId || "未提供")}</p><p>协议 codex-assistant.v4</p></details>`)}</section>`;
  if (s.page === "appearance")
    return `<section class="page-content" data-screen="CA-09">${card(
      "外观",
      `<p class="muted">仅保存此电脑的显示偏好。</p><fieldset><legend>颜色主题</legend><div class="theme-options">${[
        ["light", "浅色"],
        ["dark", "深色"],
        ["system", "跟随系统"],
      ]
        .map(
          ([id, label]) =>
            `<label><span class="theme-preview ${id}"></span><input type="radio" name="theme" value="${id}" ${s.theme === id ? "checked" : ""}>${label}</label>`,
        )
        .join("")}</div></fieldset>`,
    )}</section>`;
  return `<section class="page-content" data-screen="CA-11 CA-08">${card("关于与更新", `<div class="brand">${icon("tasks")}<strong>CodexAssistant</strong></div><p class="muted">Windows 工作站与 Android 任务进度助手</p><dl>${pair("当前 Windows 版本", s.update?.currentVersion || "检查更新以读取版本")}${pair("协议版本", "codex-assistant.v4")}</dl><button class="primary" data-update ${s.checking ? "disabled" : ""}>${s.checking ? "检查中…" : "检查更新"}</button>${s.update ? `<p class="notice">${s.update.available ? `发现版本 ${esc(s.update.latestVersion)}` : "当前没有可用更新"}</p><div class="actions">${s.update.windowsUrl ? '<button data-download="windows">下载 Windows 版本</button>' : ""}${s.update.androidUrl ? '<button data-download="android">下载 Android 版本</button>' : ""}</div><p class="muted">下载在系统浏览器中打开，安装需手动完成。</p>` : ""}`)}</section>`;
}
function render() {
  theme();
  const focus = document.activeElement;
  const id = focus?.id;
  const selection =
    (focus instanceof HTMLInputElement ||
      focus instanceof HTMLTextAreaElement) &&
    ["search", "text", "password", "textarea"].includes(focus.type)
      ? [focus.selectionStart, focus.selectionEnd]
      : null;
  const scroll = new Map(
    [...root.querySelectorAll("[data-scroll]")].map((e) => [
      e.dataset.scroll,
      e.scrollTop,
    ]),
  );
  root.innerHTML =
    !s.connection?.configured || s.page === "edit"
      ? auth()
      : `<div class="app-shell"><aside class="sidebar ${s.menu ? "open" : ""}"><div class="brand">${icon("tasks")}<strong>CodexAssistant</strong></div><nav aria-label="主导航">${[
          ["tasks", "任务"],
          ["connection", "连接状态"],
          ["appearance", "外观"],
          ["about", "关于"],
        ]
          .map(
            ([id, label]) =>
              `<button data-page="${id}" title="${label}" aria-current="${s.page === id ? "page" : "false"}">${icon(id)}<span>${label}</span></button>`,
          )
          .join(
            "",
          )}</nav><div class="sidebar-foot"><i class="connection-dot ${s.sync}"></i><span>${status()}</span></div></aside>${s.menu ? '<button class="nav-backdrop" data-menu aria-label="关闭导航"></button>' : ""}<main class="main-workspace"><header class="app-header"><button class="icon mobile-menu" data-menu aria-label="打开导航">${icon("menu")}</button><h1>${{ tasks: "任务工作台", connection: "连接与诊断", appearance: "设置与外观", about: "关于与更新" }[s.page]}</h1><span class="connection"><i class="connection-dot ${s.sync}"></i>${status()}</span></header>${s.error ? `<p class="error global-error" role="alert">${esc(s.error)}</p>` : ""}${content()}<footer>${s.lastSync ? `上次采集 ${fmt(s.lastSync)}` : "等待首次同步"}</footer></main></div>`;
  if (s.notice)
    root.insertAdjacentHTML(
      "beforeend",
      `<output class="toast" role="status">${esc(s.notice)}<button data-dismiss aria-label="关闭提示">×</button></output>`,
    );
  if (s.discard)
    root.insertAdjacentHTML(
      "beforeend",
      '<dialog open aria-labelledby="discard-title"><h2 id="discard-title">放弃未保存内容？</h2><p>离开后，本次未保存的修改将丢失。</p><div class="actions"><button data-keep>继续编辑</button><button data-discard class="danger">放弃并离开</button></div></dialog><div class="modal-backdrop"></div>',
    );
  bind();
  root.querySelectorAll("[data-scroll]").forEach((e) => {
    if (scroll.has(e.dataset.scroll))
      e.scrollTop = scroll.get(e.dataset.scroll);
  });
  if (id) {
    const next = document.getElementById(id);
    next?.focus({ preventScroll: true });
    if (selection && selection[0] !== null && next?.setSelectionRange)
      next.setSelectionRange(...selection);
  }
}
function closeDetail() {
  s.mediaEpoch++;
  for (const source of s.mediaSources.values()) URL.revokeObjectURL(source);
  s.mediaSources.clear();
  s.mediaLoading.clear();
  s.selected = null;
  s.detail = null;
  s.cursor = null;
  s.detailError = "";
  s.loading = false;
  s.epoch++;
  render();
}
async function load(more = false) {
  if (!s.selected || s.loading) return;
  const id = s.selected;
  const epoch = s.epoch;
  s.loading = true;
  s.detailError = "";
  render();
  try {
    const result = await window.codexAssistant.getTaskDetail({
      threadId: id,
      ...(more && s.cursor ? { cursor: s.cursor } : {}),
    });
    if (s.selected !== id || s.epoch !== epoch) return;
    const all = more
      ? [...(s.detail?.turns || []), ...(result.turns || [])]
      : result.turns || [];
    const seen = new Set();
    s.detail = {
      turns: all.filter((t) => {
        if (!t?.id) return true;
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      }),
      media: more
        ? [...(s.detail?.media || []), ...(result.media || [])].filter(
            (item, index, items) =>
              items.findIndex(
                (candidate) => mediaKey(candidate) === mediaKey(item),
              ) === index,
          )
        : result.media || [],
    };
    s.cursor = result.cursor;
  } catch (e) {
    if (s.epoch === epoch) s.detailError = e.message || "读取失败";
  } finally {
    if (s.epoch === epoch) {
      s.loading = false;
      render();
      // 详情打开后立即把小附件读入本地 Blob，正文不再依赖远端链接；
      // 按详情顺序串行读取，避免同时打开多个大文件造成内存尖峰。
      void preloadMedia();
    }
  }
}
async function loadMedia(mediaId) {
  if (!mediaId || s.mediaSources.has(mediaId) || s.mediaLoading.has(mediaId))
    return;
  const media =
    (s.detail?.media || []).find((item) => item.id === mediaId) ||
    (s.detail?.turns || [])
      .flatMap((turn) =>
        Array.isArray(turn?.mobileMedia) ? turn.mobileMedia : [],
      )
      .find((item) => item.id === mediaId);
  if (!media || media.status !== "ready") return;
  const epoch = s.mediaEpoch;
  s.mediaLoading.add(mediaId);
  render();
  try {
    const result = await window.codexAssistant.downloadMedia({ mediaId });
    const url = URL.createObjectURL(
      new Blob([result.bytes], { type: result.mimeType }),
    );
    if (epoch !== s.mediaEpoch) {
      URL.revokeObjectURL(url);
      return;
    }
    s.mediaSources.set(mediaId, url);
  } catch (error) {
    if (epoch === s.mediaEpoch) s.notice = error?.message || "媒体读取失败";
  } finally {
    if (epoch === s.mediaEpoch) {
      s.mediaLoading.delete(mediaId);
      render();
    }
  }
}
async function preloadMedia() {
  const ids = [
    ...(s.detail?.media || []),
    ...(s.detail?.turns || []).flatMap((turn) =>
      Array.isArray(turn?.mobileMedia) ? turn.mobileMedia : [],
    ),
  ]
    .filter((item) => item?.status === "ready" && typeof item.id === "string")
    .map((item) => item.id);
  for (const id of [...new Set(ids)]) {
    if (s.selected === null) return;
    await loadMedia(id);
  }
}
function bind() {
  window.interactionForms.bind(root, async (request, value) => {
    const result = await window.codexAssistant.submitInteraction({
      requestId: request.requestId,
      threadId: request.threadId,
      value,
    });
    s.interactions = await window.codexAssistant.getInteractions();
    render();
    return result;
  });
  const on = (sel, event, fn) =>
    root.querySelectorAll(sel).forEach((e) => e.addEventListener(event, fn));
  on("[data-page]", "click", (e) => {
    s.page = e.currentTarget.dataset.page;
    s.menu = false;
    s.error = "";
    if (s.page !== "tasks") closeDetail();
    else render();
  });
  on("[data-menu]", "click", () => {
    s.menu = !s.menu;
    render();
  });
  on("#search", "input", (e) => {
    s.query = e.currentTarget.value;
    render();
  });
  on("#filter", "change", (e) => {
    s.filter = e.currentTarget.value;
    render();
  });
  on("[data-task]", "click", (e) => {
    s.mediaEpoch++;
    for (const source of s.mediaSources.values()) URL.revokeObjectURL(source);
    s.mediaSources.clear();
    s.mediaLoading.clear();
    s.selected = e.currentTarget.dataset.task;
    s.tab = "plan";
    s.detail = null;
    s.cursor = null;
    s.epoch++;
    s.loading = false;
    render();
    void load();
  });
  on("[data-close]", "click", closeDetail);
  on("[data-tab]", "click", (e) => {
    s.tab = e.currentTarget.dataset.tab;
    render();
  });
  on("[data-refresh-detail]", "click", () => void load());
  on("[data-clear-filters]", "click", () => {
    s.query = "";
    s.filter = "all";
    render();
  });
  on("[data-clear-draft]", "click", () => {
    s.draft.delete(s.selected);
    render();
  });
  on("[data-copy-summary]", "click", async () => {
    try {
      const text = (s.detail?.turns || []).map(readable).join("\n\n");
      if (!text) {
        s.notice = "暂无可复制摘要";
        render();
        return;
      }
      await navigator.clipboard.writeText(text);
      s.notice = "摘要已复制";
    } catch {
      s.notice = "无法访问剪贴板，请选择正文复制";
    }
    render();
  });
  on("[data-copy-turn]", "click", async (event) => {
    const turnId =
      event.currentTarget.closest("[data-turn-id]")?.dataset.turnId;
    const turn = (s.detail?.turns || []).find((item) => item?.id === turnId);
    const text = readable(turn);
    try {
      await navigator.clipboard.writeText(text);
      s.notice = "本回合已复制";
    } catch {
      s.notice = "无法访问剪贴板，请选择正文复制";
    }
    render();
  });
  on(".rich-text a[data-external-link]", "click", async (event) => {
    event.preventDefault();
    const href = event.currentTarget.href;
    try {
      await window.codexAssistant.openExternalLink(href);
    } catch (error) {
      s.notice = error?.message || "无法打开链接";
      render();
    }
  });
  on("[data-media-id]", "click", async (event) => {
    const mediaId = event.currentTarget.dataset.mediaId;
    void loadMedia(mediaId);
  });
  on("[data-history]", "click", () => void load(true));
  on("#message", "input", (e) => {
    const value = e.currentTarget.value;
    s.draft.set(s.selected, value);
    root.querySelector("#count").textContent = `${value.length} / 20000`;
    root.querySelector("#send").disabled =
      !s.ready || s.pending.has(s.selected) || !value.trim();
  });
  on("#message", "keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      root.querySelector("#message-form")?.requestSubmit();
    }
  });
  on("#message-form", "submit", async (e) => {
    e.preventDefault();
    const id = s.selected;
    const connectionEpoch = s.connectionEpoch;
    const text = s.draft.get(id)?.trim();
    if (!text || text.length > 20000 || !s.ready || s.pending.has(id)) return;
    s.pending.add(id);
    s.sent.set(id, "正在发送到工作站；请等待接收回执。");
    render();
    try {
      const r = await window.codexAssistant.sendTaskMessage({
        threadId: id,
        text,
      });
      if (connectionEpoch !== s.connectionEpoch) return;
      if (r.status === "started" && s.draft.get(id)?.trim() === text)
        s.draft.delete(id);
      s.sent.set(
        id,
        r.status === "started"
          ? "工作站已接受消息；任务状态不会由发送回执自动更新，请查看回合摘要。"
          : "工作站未确认是否收到。草稿已保留；请先刷新回合摘要核实，避免重复发送。",
      );
    } catch (e) {
      if (connectionEpoch !== s.connectionEpoch) return;
      s.sent.set(
        id,
        `${e.message || "发送结果尚未确认"}；草稿已保留，请先刷新回合摘要核实，避免重复发送。`,
      );
    } finally {
      if (connectionEpoch === s.connectionEpoch) {
        s.pending.delete(id);
        render();
      }
    }
  });
  on("[data-edit]", "click", () => {
    s.page = "edit";
    s.form = { apiUrl: s.connection?.apiUrl || "", token: "" };
    s.error = "";
    render();
  });
  on("#connect input", "input", () => {
    s.form = {
      apiUrl: root.querySelector("#api-url").value,
      token: root.querySelector("#token").value,
    };
  });
  on("[data-reveal]", "click", () => {
    s.reveal = !s.reveal;
    render();
  });
  on("#connect", "submit", async (e) => {
    e.preventDefault();
    if (s.saving) return;
    const data = new FormData(e.currentTarget);
    const apiUrl = String(data.get("apiUrl")).trim();
    const token = String(data.get("token")).trim();
    try {
      const u = new URL(apiUrl);
      if (
        u.protocol !== "https:" &&
        !(
          u.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
        )
      )
        throw new Error("服务地址必须使用 HTTPS 或本机回环 HTTP。");
      if (token.length < 16 || token.length > 4096)
        throw new Error("访问令牌长度应为 16–4096。");
      s.saving = true;
      s.error = "";
      render();
      await window.codexAssistant.saveConnection({ apiUrl, token });
      // 连接保存成功即撤销旧连接所有异步回执的写权限，不能等新状态读取结束。
      s.connectionEpoch++;
      s.epoch++;
      s.pending.clear();
      s.update = null;
      s.checking = false;
      s.connection = await window.codexAssistant.getConnection();
      s.page = "tasks";
      s.form = null;
      s.reveal = false;
      s.draft.clear();
      s.sent.clear();
      closeDetail();
    } catch (e) {
      s.error = e.message || "保存失败";
    } finally {
      s.saving = false;
      render();
    }
  });
  on("[data-cancel]", "click", () => {
    if (s.form?.token || s.form?.apiUrl !== s.connection?.apiUrl) {
      s.discard = true;
      render();
      root.querySelector("[data-keep]")?.focus();
    } else {
      s.form = null;
      s.reveal = false;
      s.page = "connection";
      render();
    }
  });
  on("[data-keep]", "click", () => {
    s.discard = false;
    render();
  });
  on("[data-discard]", "click", () => {
    s.discard = false;
    s.form = null;
    s.reveal = false;
    s.page = "connection";
    s.error = "";
    render();
  });
  on("[name=theme]", "change", (e) => {
    s.theme = e.currentTarget.value;
    localStorage.setItem("ca.theme", s.theme);
    render();
  });
  on("[data-refresh-state]", "click", async () => {
    try {
      s.sync = await window.codexAssistant.getSyncStatus();
      const workstation = await window.codexAssistant.getWorkstationStatus();
      s.ready = workstation.ready;
      s.desktopControlConnected = workstation.desktopControlConnected;
      s.notice = "已重新读取本机同步状态";
    } catch (e) {
      s.error = e.message;
    }
    render();
  });
  on("[data-update]", "click", async () => {
    if (s.checking) return;
    const connectionEpoch = s.connectionEpoch;
    s.checking = true;
    s.error = "";
    render();
    try {
      const update = await window.codexAssistant.checkUpdate();
      if (connectionEpoch === s.connectionEpoch) s.update = update;
    } catch (e) {
      if (connectionEpoch === s.connectionEpoch)
        s.error = e.message || "检查失败";
    } finally {
      if (connectionEpoch === s.connectionEpoch) {
        s.checking = false;
        render();
      }
    }
  });
  on("[data-download]", "click", async (e) => {
    try {
      const r = await window.codexAssistant.downloadUpdate(
        e.currentTarget.dataset.download,
      );
      if (r.opened) s.notice = "已在系统浏览器打开下载";
    } catch (e) {
      s.error = e.message;
    }
    render();
  });
  on("[data-dismiss]", "click", () => {
    s.notice = "";
    render();
  });
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (s.discard) {
      s.discard = false;
      render();
    } else if (s.menu) {
      s.menu = false;
      render();
    } else if (s.selected) closeDetail();
  }
  if (e.key === "Tab" && s.discard) {
    const b = [...root.querySelectorAll("dialog button")];
    if (e.shiftKey && document.activeElement === b[0]) {
      e.preventDefault();
      b.at(-1).focus();
    } else if (!e.shiftKey && document.activeElement === b.at(-1)) {
      e.preventDefault();
      b[0].focus();
    }
  }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);
// 周期性同步只更新状态区域；未变化的列表不替换 DOM，保留滚动、输入法和表单焦点。
function renderConnection() {
  root
    .querySelectorAll(".sidebar-foot,.app-header .connection")
    .forEach((element) => {
      element.innerHTML = `<i class="connection-dot ${s.sync}"></i><span>${status()}</span>`;
    });
  root.querySelectorAll("footer").forEach((element) => {
    element.textContent = s.lastSync
      ? `上次采集 ${fmt(s.lastSync)}`
      : "等待首次同步";
  });
  if (s.page === "connection") render();
}
async function boot() {
  try {
    if (!window.codexAssistant)
      throw new Error("桌面桥接未加载，请重启 CodexAssistant");
    s.connection = await window.codexAssistant.getConnection();
    s.tasks = await window.codexAssistant.getTasks();
    s.interactions = await window.codexAssistant.getInteractions();
    s.sync = await window.codexAssistant.getSyncStatus();
    const workstation = await window.codexAssistant.getWorkstationStatus();
    s.ready = workstation.ready;
    s.desktopControlConnected = workstation.desktopControlConnected;
    s.loaded = true;
    let taskSignature = JSON.stringify(s.tasks);

    let statusEpoch = 0;
    window.codexAssistant.onTasks((tasks) => {
      const signature = JSON.stringify(tasks);
      s.loaded = true;
      s.lastSync = Date.now();
      if (signature === taskSignature) {
        renderConnection();
        return;
      }
      taskSignature = signature;
      s.tasks = tasks;
      if (s.selected && !tasks.some((t) => t.id === s.selected)) closeDetail();
      else render();
    });
    window.codexAssistant.onSyncStatus(async (status) => {
      const epoch = ++statusEpoch;
      s.sync = status;
      try {
        const [interactions, workstation] = await Promise.all([
          window.codexAssistant.getInteractions(),
          window.codexAssistant.getWorkstationStatus(),
        ]);
        if (epoch !== statusEpoch) return;
        const signature = JSON.stringify(interactions);
        const changed =
          signature !== JSON.stringify(s.interactions) ||
          s.ready !== workstation.ready ||
          s.desktopControlConnected !== workstation.desktopControlConnected;
        s.interactions = interactions;

        s.ready = workstation.ready;
        s.desktopControlConnected = workstation.desktopControlConnected;
        if (changed) render();
        else renderConnection();
      } catch {
        if (epoch === statusEpoch) {
          s.ready = false;
          render();
        }
      }
    });
    window.codexAssistant.onMobileRelayStatus((connected) => {
      s.desktopControlConnected = connected;
      if (s.page === "connection") render();
    });
  } catch (e) {
    s.error = e.message || "初始化失败";
  }
  render();
}
void boot();
window.addEventListener("interactions-updated", render);
