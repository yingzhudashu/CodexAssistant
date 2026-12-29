/* 统一回合内容阅读器：正文、状态和媒体使用同一套视觉语义。 */
const contentStatus = {
  inProgress: "进行中",
  completed: "回合完成",
  interrupted: "回合中断",
  failed: "回合失败",
};

const escContent = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

function textValue(value) {
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) {
    const text = value.map(textValue).filter(Boolean).join("\n");
    return text || null;
  }
  if (!value || typeof value !== "object") return null;
  const object = value;
  for (const key of ["text", "content", "summary", "body", "message"]) {
    const text = textValue(object[key]);
    if (text) return text;
  }
  return null;
}

function cleanAttachmentEnvelope(text, media) {
  const names = new Set(
    (Array.isArray(media) ? media : [])
      .map((item) => String(item?.name || "").toLowerCase())
      .filter(Boolean),
  );
  const lines = String(text || "").split(/\r?\n/);
  const hidden = new Set();
  let matched = false;
  const header = /^\s{0,3}#{1,6}\s+files mentioned by the user:\s*$/i;
  const imageFlag = /^\s*image attachment:\s*true\s*$/i;
  const heading = /^\s{0,3}#{1,6}\s+/;
  for (let index = 0; index < lines.length; index++) {
    const file =
      /^\s{0,3}#{1,6}\s+(.+?):\s*((?:[a-z]:[\\/]|file:\/\/|\/).+?)\s*$/i.exec(
        lines[index] || "",
      );
    if (!file) continue;
    const encodedName = String(file[2] || "")
      .split(/[\\/]/)
      .pop();
    const pathName = encodedName
      ? (() => {
          try {
            return decodeURIComponent(
              encodedName.replace(/\+/g, "%2B"),
            ).toLowerCase();
          } catch {
            return encodedName.toLowerCase();
          }
        })()
      : undefined;
    let imageFlagIndex = -1;
    for (
      let next = index + 1;
      next < Math.min(lines.length, index + 4);
      next++
    ) {
      if (imageFlag.test(lines[next] || "")) {
        imageFlagIndex = next;
        break;
      }
      if ((lines[next] || "").trim() && !heading.test(lines[next] || "")) break;
    }
    if (!pathName || (!names.has(pathName) && imageFlagIndex < 0)) continue;
    matched = true;
    hidden.add(index);
    if (imageFlagIndex >= 0) hidden.add(imageFlagIndex);
    for (let prior = index - 1; prior >= Math.max(0, index - 4); prior--) {
      if (header.test(lines[prior] || "")) {
        hidden.add(prior);
        break;
      }
    }
    for (
      let next = index + 1;
      next < Math.min(lines.length, index + 5);
      next++
    ) {
      if (imageFlag.test(lines[next] || "")) {
        hidden.add(next);
        break;
      }
      if ((lines[next] || "").trim() && !/^\s*$/.test(lines[next] || "")) break;
    }
  }
  if (!matched) return text;
  return lines
    .filter((_, index) => !hidden.has(index))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractText(turn) {
  if (!turn || typeof turn !== "object") return "";
  const object = turn;
  const items = Array.isArray(object.items) ? object.items : [object];
  const body = items
    .filter((item) => {
      if (!item || typeof item !== "object") return false;
      const type = String(item.type || "");
      return !type || /(?:user|assistant|agent).*message/i.test(type);
    })
    .map(textValue)
    .filter(Boolean)
    .join("\n\n");
  return cleanAttachmentEnvelope(body, object.mobileMedia);
}

function formatTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "short",
        timeStyle: "short",
      }).format(date)
    : "";
}

function mediaKind(media) {
  const type = String(media?.mimeType || "").toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  return "file";
}

function mediaReason(media) {
  if (media?.errorCode === "relay_auth")
    return "服务器拒绝了附件中继认证，请重新连接后刷新摘要";
  if (media?.errorCode === "relay_rejected")
    return "服务器未接受此附件，请检查格式或大小后刷新摘要";
  if (media?.errorCode === "relay_unavailable")
    return "附件中继暂时不可用，请刷新摘要重试";
  return (
    {
      too_large: "文件超过预览上限",
      unsupported: "此格式暂不支持内联预览",
      source_missing: "工作站已无法读取此附件",
      transfer_failed: "附件中继失败，请重新读取摘要",
    }[media?.reason] || "附件暂时不可用"
  );
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "大小未知";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function renderMedia(media, source, loading = false) {
  const name = escContent(media?.name || "附件");
  if (media?.status !== "ready" || !media?.id)
    return `<div class="media-unavailable"><strong>${name}</strong><span>${escContent(mediaReason(media))}</span></div>`;
  if (!source)
    return `<button class="media-load" data-media-id="${escContent(media.id)}" aria-label="加载附件 ${name}" ${loading ? 'disabled aria-busy="true"' : ""}><span class="media-kind">${mediaKind(media)}</span><strong>${name}</strong><small>${loading ? "正在保存到本机…" : `准备本机预览 · ${escContent(media.mimeType || "附件")} · ${formatBytes(media.byteLength)}`}</small></button>`;
  const kind = mediaKind(media);
  if (kind === "image")
    return `<figure class="media-figure"><img loading="lazy" src="${escContent(source)}" alt="${name}"><figcaption>${name} · ${formatBytes(media.byteLength)}</figcaption></figure>`;
  if (kind === "video")
    return `<figure class="media-figure"><video controls preload="metadata" src="${escContent(source)}"></video><figcaption>${name}</figcaption></figure>`;
  if (kind === "audio")
    return `<figure class="media-audio"><audio controls preload="metadata" src="${escContent(source)}"></audio><figcaption>${name}</figcaption></figure>`;
  return `<a class="media-file" href="${escContent(source)}" download="${name}"><span class="media-kind">文件</span><strong>${name}</strong><small>下载附件 · ${escContent(media.mimeType || "附件")}</small></a>`;
}

function renderTurn(turn, options = {}) {
  const status = String(turn?.status || "");
  const body = extractText(turn);
  const title = contentStatus[status] || status || "回合内容";
  const time = formatTime(
    turn?.completedAt || turn?.startedAt || turn?.createdAt,
  );
  return `<article class="turn-document" data-turn-id="${escContent(turn?.id || "")}"><header class="turn-document-head"><div><span class="eyebrow">${escContent(title)}</span>${time ? `<time>${escContent(time)}</time>` : ""}</div><button class="quiet-button" data-copy-turn type="button">复制本回合</button></header><div class="turn-content">${body ? window.renderRichText(body) : '<p class="muted">此回合没有可读文本。</p>'}</div>${options.media?.length ? `<div class="turn-media-grid">${options.media.map((media) => renderMedia(media, options.mediaSources?.get(media.id), options.mediaLoading?.has(media.id))).join("")}</div>` : ""}</article>`;
}

function renderMediaShelf(media, sources = new Map(), loading = new Set()) {
  if (!media?.length) return "";
  return `<section class="media-shelf"><div class="section-heading"><div><span class="eyebrow">附件</span><h3>其他附件</h3></div><small>${media.length} 个</small></div><div class="media-grid">${media.map((item) => renderMedia(item, sources.get(item.id), loading.has(item.id))).join("")}</div></section>`;
}

window.contentRenderer = {
  extractText,
  renderTurn,
  renderMedia,
  renderMediaShelf,
  mediaKind,
};
