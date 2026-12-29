import { createHash, randomBytes } from "node:crypto";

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
  readonly #fingerprints = new Map<string, string>();
  readonly #fingerprintById = new Map<string, string>();
  #bytes = 0;

  constructor(private readonly now: () => number = Date.now) {}

  put(
    name: string,
    mimeType: string,
    bytes: Buffer,
  ): Omit<StoredMedia, "bytes"> | undefined {
    this.prune();
    const safeName =
      name
        .trim()
        .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
        .slice(0, 180) || "附件";
    if (
      !MEDIA_TYPES.has(mimeType) ||
      bytes.length < 1 ||
      bytes.length > MAX_MEDIA_BYTES
    )
      return undefined;
    // 同一详情会因刷新或重进页面重复投影。复用仍有效的同名媒体引用，
    // 避免重复占满短时缓存后让后续附件被拒绝。
    const fingerprint = createHash("sha256")
      .update(mimeType)
      .update("\0")
      .update(safeName)
      .update("\0")
      .update(bytes)
      .digest("hex");
    const existingId = this.#fingerprints.get(fingerprint);
    const existing = existingId ? this.get(existingId) : undefined;
    if (existing) return this.receipt(existing);
    if (
      this.#items.size >= MAX_CACHE_ITEMS ||
      this.#bytes + bytes.length > MAX_CACHE_BYTES
    )
      return undefined;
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
    this.#fingerprints.set(fingerprint, item.id);
    this.#fingerprintById.set(item.id, fingerprint);
    this.#bytes += item.byteLength;
    return this.receipt(item);
  }

  private receipt(item: StoredMedia): Omit<StoredMedia, "bytes"> {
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
      this.#removeFingerprint(id);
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
      this.#removeFingerprint(id);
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

  #removeFingerprint(id: string): void {
    const fingerprint = this.#fingerprintById.get(id);
    if (fingerprint && this.#fingerprints.get(fingerprint) === id)
      this.#fingerprints.delete(fingerprint);
    this.#fingerprintById.delete(id);
  }
}
