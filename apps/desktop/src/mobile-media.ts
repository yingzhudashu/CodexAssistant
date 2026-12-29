import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { basename, extname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { MediaAttachment } from "@codex-assistant/protocol";

const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_DETAIL_BYTES = 24 * 1024 * 1024;
const MAX_DETAIL_ITEMS = 20;
const MIME_BY_EXTENSION: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".json": "application/json",
  ".txt": "text/plain",
  ".md": "text/plain",
  ".csv": "text/csv",
};
const MIME_TYPES = new Set(
  Object.values(MIME_BY_EXTENSION).concat("application/octet-stream"),
);
const MEDIA_URL_KEYS = new Set([
  "image_url",
  "imageUrl",
  "audio_url",
  "audioUrl",
  "video_url",
  "videoUrl",
  "file_url",
  "fileUrl",
]);
const LOCAL_MEDIA_TYPES = new Set([
  "localImage",
  "localAudio",
  "localVideo",
  "localFile",
  "input_image",
  "input_audio",
  "input_video",
  "input_file",
]);

type Upload = (
  name: string,
  mimeType: string,
  bytes: Buffer,
) => Promise<MediaAttachment>;
type DetailProjection = { turns: unknown[]; media: MediaAttachment[] };
type RelayErrorCode = "relay_unavailable" | "relay_rejected" | "relay_auth";

function unavailable(
  name: string,
  statusReason:
    "too_large" | "unsupported" | "source_missing" | "transfer_failed",
  mimeType?: string,
  byteLength?: number,
  errorCode?: RelayErrorCode,
): MediaAttachment {
  return {
    name: safeName(name),
    status: "unavailable",
    reason: statusReason,
    ...(mimeType ? { mimeType } : {}),
    ...(byteLength === undefined ? {} : { byteLength }),
    ...(errorCode ? { errorCode } : {}),
  };
}

function safeName(value: string): string {
  const leaf = basename(
    value.trim().replace(/[\u0000-\u001f\u007f]/g, "_"),
  ).slice(0, 180);
  return leaf || "附件";
}

function attachmentKey(item: MediaAttachment): string {
  return "id" in item
    ? `id:${item.id}`
    : `unavailable:${item.name}:${item.reason}:${item.mimeType ?? ""}:${item.byteLength ?? ""}`;
}

function mediaType(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const type = value.toLowerCase();
  return MIME_TYPES.has(type) ? type : undefined;
}

function relayErrorCode(error: unknown): RelayErrorCode {
  const message = error instanceof Error ? error.message : "";
  if (message === "MEDIA_RELAY_AUTH") return "relay_auth";
  if (message === "MEDIA_RELAY_REJECTED") return "relay_rejected";
  return "relay_unavailable";
}

function dataUri(
  value: string,
): { mimeType: string; bytes?: Buffer; tooLarge?: boolean } | undefined {
  if (!value.startsWith("data:")) return undefined;
  const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/i.exec(value);
  if (!match) return undefined;
  const mimeType = mediaType(match[1]);
  if (!mimeType) return { mimeType: "application/octet-stream" };
  const payload = match[3] ?? "";
  if (payload.length > Math.ceil((MAX_MEDIA_BYTES * 4) / 3) + 8)
    return { mimeType, tooLarge: true };
  try {
    const bytes = match[2]
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
    return bytes.length > MAX_MEDIA_BYTES
      ? { mimeType, tooLarge: true }
      : { mimeType, bytes };
  } catch {
    return undefined;
  }
}

type LocalRead =
  | { bytes: Buffer; mimeType: string }
  | { unavailable: "too_large" | "unsupported" | "source_missing" };

async function readLocal(path: string): Promise<LocalRead> {
  if (!isAbsolute(path)) return { unavailable: "source_missing" };
  const mimeType = MIME_BY_EXTENSION[extname(path).toLowerCase()];
  if (!mimeType) return { unavailable: "unsupported" };
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 1)
    return { unavailable: "source_missing" };
  if (info.size > MAX_MEDIA_BYTES) return { unavailable: "too_large" };
  const file = await open(path, "r");
  try {
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, info.size, 0);
    return { bytes: bytes.subarray(0, bytesRead), mimeType };
  } finally {
    await file.close();
  }
}

function localMediaPath(value: string): string | undefined {
  if (value.startsWith("file:")) {
    try {
      const url = new URL(value);
      if (
        url.protocol !== "file:" ||
        (url.hostname && url.hostname.toLowerCase() !== "localhost")
      )
        return undefined;
      return fileURLToPath(url);
    } catch {
      return undefined;
    }
  }
  return isAbsolute(value) ? value : undefined;
}

/** 只把官方线程详情中明确类型化的数据 URI/本地媒体项转成短时服务端引用。 */
export async function projectMobileDetail(
  turns: unknown[],
  upload: Upload,
): Promise<DetailProjection> {
  const media: MediaAttachment[] = [];
  const fingerprints = new Map<string, MediaAttachment>();
  let uploadedBytes = 0;

  async function addBytes(
    name: string,
    mimeType: string,
    bytes: Buffer,
    turnMedia: MediaAttachment[],
  ): Promise<MediaAttachment> {
    if (media.length >= MAX_DETAIL_ITEMS) {
      const ref = unavailable(name, "too_large", mimeType, bytes.length);
      attach(turnMedia, ref);
      return ref;
    }
    if (
      bytes.length > MAX_MEDIA_BYTES ||
      uploadedBytes + bytes.length > MAX_DETAIL_BYTES
    ) {
      const ref = unavailable(name, "too_large", mimeType, bytes.length);
      addVisible(ref, turnMedia);
      return ref;
    }
    const fingerprint = createHash("sha256")
      .update(mimeType)
      .update(bytes)
      .digest("hex");
    const existing = fingerprints.get(fingerprint);
    if (existing) {
      attach(turnMedia, existing);
      return existing;
    }
    try {
      const ref = await upload(safeName(name), mimeType, bytes);
      if (ref.status !== "ready" || !("id" in ref) || !ref.id) {
        // 服务端已返回的结构化不可用原因更准确，不改写成笼统的传输失败。
        const failed =
          ref.status === "unavailable"
            ? ref
            : unavailable(name, "transfer_failed", mimeType, bytes.length);
        addVisible(failed, turnMedia);
        return failed;
      }
      uploadedBytes += bytes.length;
      addVisible(ref, turnMedia);
      fingerprints.set(fingerprint, ref);
      return ref;
    } catch (error) {
      const failed = unavailable(
        name,
        "transfer_failed",
        mimeType,
        bytes.length,
        relayErrorCode(error),
      );
      addVisible(failed, turnMedia);
      return failed;
    }
  }

  async function addLocalPath(
    path: string,
    turnMedia: MediaAttachment[],
  ): Promise<void> {
    const localName = safeName(path);
    const mimeType = MIME_BY_EXTENSION[extname(path).toLowerCase()];
    try {
      const local = await readLocal(path);
      if ("bytes" in local)
        await addBytes(localName, local.mimeType, local.bytes, turnMedia);
      else
        addVisible(
          unavailable(localName, local.unavailable, mimeType),
          turnMedia,
        );
    } catch {
      addVisible(unavailable(localName, "source_missing", mimeType), turnMedia);
    }
  }

  function attach(target: MediaAttachment[], ref: MediaAttachment): void {
    if (target.some((item) => attachmentKey(item) === attachmentKey(ref)))
      return;
    target.push(ref);
  }

  function addVisible(
    ref: MediaAttachment,
    turnMedia: MediaAttachment[],
  ): void {
    attach(turnMedia, ref);
    if (media.length >= MAX_DETAIL_ITEMS) return;
    if (media.some((item) => attachmentKey(item) === attachmentKey(ref)))
      return;
    media.push(ref);
  }

  async function project(
    value: unknown,
    turnMedia: MediaAttachment[],
  ): Promise<unknown> {
    if (Array.isArray(value)) {
      const projected: unknown[] = [];
      for (const item of value) projected.push(await project(item, turnMedia));
      return projected;
    }
    if (!value || typeof value !== "object") return value;
    const object = value as Record<string, unknown>;
    const type = typeof object.type === "string" ? object.type : "";
    const copy: Record<string, unknown> = { ...object };
    const name =
      typeof object.name === "string"
        ? object.name
        : typeof object.fileName === "string"
          ? object.fileName
          : typeof object.filename === "string"
            ? object.filename
            : "附件";

    if (LOCAL_MEDIA_TYPES.has(type) && typeof object.path === "string") {
      copy.path = "[本地附件已安全处理中继]";
      await addLocalPath(object.path, turnMedia);
    }

    for (const [key, item] of Object.entries(object)) {
      if (LOCAL_MEDIA_TYPES.has(type) && key === "path") continue;
      if (
        MEDIA_URL_KEYS.has(key) &&
        typeof item === "string" &&
        item.startsWith("data:")
      ) {
        const parsed = dataUri(item);
        if (!parsed || !parsed.bytes) {
          copy[key] = "[媒体无法在手机中预览]";
          addVisible(
            unavailable(
              name,
              parsed?.tooLarge ? "too_large" : "unsupported",
              parsed?.mimeType,
            ),
            turnMedia,
          );
        } else {
          copy[key] = "[媒体已安全中继]";
          await addBytes(name, parsed.mimeType, parsed.bytes, turnMedia);
        }
      } else if (
        MEDIA_URL_KEYS.has(key) &&
        typeof item === "string" &&
        localMediaPath(item)
      ) {
        copy[key] = "[媒体已安全中继]";
        await addLocalPath(localMediaPath(item)!, turnMedia);
      } else if (
        MEDIA_URL_KEYS.has(key) &&
        typeof item === "string" &&
        item.startsWith("file:")
      ) {
        copy[key] = "[媒体无法在手机中预览]";
        addVisible(unavailable(name, "unsupported"), turnMedia);
      } else if (
        (key === "fileId" || key === "file_id") &&
        /(image|audio|video|file)/i.test(type)
      ) {
        copy[key] = "[Codex文件引用]";
        addVisible(
          unavailable(name === "附件" ? "Codex附件" : name, "unsupported"),
          turnMedia,
        );
      } else if (!(LOCAL_MEDIA_TYPES.has(type) && key === "path")) {
        copy[key] = await project(item, turnMedia);
      }
    }
    return copy;
  }

  // 附件引用放回所属回合，手机与桌面可以按原始阅读顺序展示；顶层 media
  // 仍保留为索引，供旧的详情页和失配附件诊断使用。
  const projected: unknown[] = [];
  for (const turn of turns) {
    const turnMedia: MediaAttachment[] = [];
    const value = await project(turn, turnMedia);
    projected.push(
      turnMedia.length > 0 &&
        value &&
        typeof value === "object" &&
        !Array.isArray(value)
        ? { ...(value as Record<string, unknown>), mobileMedia: turnMedia }
        : value,
    );
  }
  return { turns: projected as unknown[], media };
}
