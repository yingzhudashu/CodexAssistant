import { randomBytes } from "node:crypto";

export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_CACHE_ITEMS = 256;
/** 详情页媒体只做短时中继，过期后客户端必须重新读取回合。 */
const MEDIA_TTL_MS = 30 * 60 * 1000;

export const MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/aac",
  "audio/flac",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-matroska",
  "application/pdf",
  "application/zip",
  "application/json",
  "text/plain",
  "text/csv",
  "application/octet-stream",
]);

export type StoredMedia = {
  id: string;
  name: string;
  mimeType: string;
  byteLength: number;
  expiresAt: string;
  status: "ready";
  bytes: Buffer;
};

/** 仅在内存中短时中继小附件；服务重启后引用失效，不写入数据库或磁盘。 */
export class EphemeralMediaStore {
  readonly #items = new Map<string, StoredMedia>();
  #bytes = 0;

  constructor(private readonly now: () => number = Date.now) {}

  put(
    name: string,
    mimeType: string,
    bytes: Buffer,
  ): Omit<StoredMedia, "bytes"> | undefined {
    this.prune();
    if (
      !MEDIA_TYPES.has(mimeType) ||
      bytes.length < 1 ||
      bytes.length > MAX_MEDIA_BYTES ||
      this.#items.size >= MAX_CACHE_ITEMS ||
      this.#bytes + bytes.length > MAX_CACHE_BYTES
    )
      return undefined;
    const safeName =
      name
        .trim()
        .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
        .slice(0, 180) || "附件";
    const expiresAt = new Date(this.now() + MEDIA_TTL_MS).toISOString();
    const item: StoredMedia = {
      id: randomBytes(16).toString("hex"),
      name: safeName,
      mimeType,
      byteLength: bytes.length,
      expiresAt,
      status: "ready",
      bytes: Buffer.from(bytes),
    };
    this.#items.set(item.id, item);
    this.#bytes += item.byteLength;
    return {
      id: item.id,
      name: item.name,
      mimeType: item.mimeType,
      byteLength: item.byteLength,
      expiresAt: item.expiresAt,
      status: item.status,
    };
  }

  get(id: string): StoredMedia | undefined {
    const item = this.#items.get(id);
    if (!item) return undefined;
    if (Date.parse(item.expiresAt) <= this.now()) {
      this.#items.delete(id);
      this.#bytes -= item.byteLength;
      return undefined;
    }
    return item;
  }

  prune(): number {
    let deleted = 0;
    for (const [id, item] of this.#items) {
      if (Date.parse(item.expiresAt) > this.now()) continue;
      this.#items.delete(id);
      this.#bytes -= item.byteLength;
      deleted++;
    }
    return deleted;
  }

  get size(): number {
    return this.#items.size;
  }

  get bytes(): number {
    return this.#bytes;
  }
}
