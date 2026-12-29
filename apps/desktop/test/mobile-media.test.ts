import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { projectMobileDetail } from "../src/mobile-media.js";

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

it("relays typed data URIs, strips private media bytes and leaves file-id payloads unavailable", async () => {
  const bytes = Buffer.from([1, 2, 3, 255]);
  const encoded = `data:image/png;base64,${bytes.toString("base64")}`;
  const upload = vi.fn(
    async (name: string, mimeType: string, payload: Buffer) => ({
      id: "a".repeat(32),
      name,
      mimeType,
      byteLength: payload.length,
      expiresAt: "2026-12-28T12:00:00.000Z",
      status: "ready" as const,
    }),
  );
  const result = await projectMobileDetail(
    [
      {
        type: "userMessage",
        content: [{ type: "input_image", image_url: encoded }],
      },
      {
        type: "userMessage",
        content: [{ type: "input_file", file_id: "codex-file-id" }],
      },
    ],
    upload,
  );

  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload).toHaveBeenCalledWith("附件", "image/png", bytes);
  expect(result.media.map((item) => item.status)).toEqual([
    "ready",
    "unavailable",
  ]);
  expect(result.media[1]?.reason).toBe("unsupported");
  expect(result.turns[0]).toMatchObject({
    mobileMedia: [{ id: "a".repeat(32), name: "附件", status: "ready" }],
  });
  expect(result.turns[1]).toMatchObject({
    mobileMedia: [
      { name: "Codex附件", status: "unavailable", reason: "unsupported" },
    ],
  });
  expect(JSON.stringify(result.turns)).not.toContain(encoded);
  expect(JSON.stringify(result.turns)).not.toContain("codex-file-id");
  expect(JSON.stringify(result.turns)).toContain("[媒体已安全中继]");
});

it("attaches deduplicated media to every owning turn while indexing one shared object", async () => {
  const bytes = Buffer.from([4, 5, 6]);
  const encoded = `data:image/png;base64,${bytes.toString("base64")}`;
  const upload = vi.fn(
    async (name: string, mimeType: string, payload: Buffer) => ({
      id: "b".repeat(32),
      name,
      mimeType,
      byteLength: payload.length,
      expiresAt: "2026-12-28T12:00:00.000Z",
      status: "ready" as const,
    }),
  );
  const result = await projectMobileDetail(
    [
      {
        type: "userMessage",
        content: [{ type: "input_image", image_url: encoded }],
      },
      {
        type: "userMessage",
        content: [{ type: "input_image", image_url: encoded }],
      },
    ],
    upload,
  );

  expect(upload).toHaveBeenCalledOnce();
  expect(result.media).toHaveLength(1);
  expect(result.turns).toMatchObject([
    { mobileMedia: [{ id: "b".repeat(32) }] },
    { mobileMedia: [{ id: "b".repeat(32) }] },
  ]);
});

it("reads only regular typed local media under the small-file limit and handles transfer failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-mobile-media-"));
  temporary.push(directory);
  const filePath = join(directory, "test.png");
  await writeFile(filePath, Buffer.from([9, 8, 7]));
  const result = await projectMobileDetail(
    [{ type: "localImage", path: filePath }],
    async () => {
      throw new Error("network unavailable");
    },
  );

  expect(result.media).toMatchObject([
    {
      name: "test.png",
      status: "unavailable",
      reason: "transfer_failed",
      errorCode: "relay_unavailable",
    },
  ]);
  expect(JSON.stringify(result.turns)).not.toContain(filePath);
});

it("relays a typed local file URL and removes its workstation path from the mobile projection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-mobile-file-url-"));
  temporary.push(directory);
  const filePath = join(directory, "screenshot.jpg");
  const bytes = Buffer.alloc(232_119, 0x5a);
  await writeFile(filePath, bytes);
  const upload = vi.fn(
    async (name: string, mimeType: string, payload: Buffer) => ({
      id: "c".repeat(32),
      name,
      mimeType,
      byteLength: payload.length,
      expiresAt: "2026-12-28T12:00:00.000Z",
      status: "ready" as const,
    }),
  );

  const result = await projectMobileDetail(
    [
      {
        type: "userMessage",
        content: [
          { type: "input_image", image_url: pathToFileURL(filePath).href },
          { type: "input_image", path: filePath },
        ],
      },
    ],
    upload,
  );

  expect(upload).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledWith("screenshot.jpg", "image/jpeg", bytes);
  expect(result.turns[0]).toMatchObject({
    mobileMedia: [{ name: "screenshot.jpg", status: "ready" }],
    content: [
      { image_url: "[媒体已安全中继]" },
      { path: "[本地附件已安全处理中继]" },
    ],
  });
  expect(JSON.stringify(result.turns)).not.toContain(filePath);
});

it.each([
  ["MEDIA_RELAY_AUTH", "relay_auth"],
  ["MEDIA_RELAY_REJECTED", "relay_rejected"],
  ["MEDIA_RELAY_UNAVAILABLE", "relay_unavailable"],
] as const)(
  "keeps safe relay error category %s on the mobile attachment",
  async (message, errorCode) => {
    const result = await projectMobileDetail(
      [
        {
          type: "userMessage",
          content: [
            { type: "input_image", image_url: "data:image/png;base64,AQID" },
          ],
        },
      ],
      async () => {
        throw new Error(message);
      },
    );

    expect(result.media[0]).toMatchObject({
      status: "unavailable",
      reason: "transfer_failed",
      errorCode,
    });
    expect(JSON.stringify(result.turns)).not.toContain(message);
  },
);
