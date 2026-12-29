import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const token = "codex-assistant-media-test-token";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

it("authenticates a small binary relay and keeps bytes out of persistent task storage", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-media-api-"));
  const server = await createApp({
    databasePath: join(directory, "state.sqlite"),
    accessToken: token,
    logger: false,
  });
  cleanup.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });

  const bytes = Buffer.from([0, 1, 2, 255, 128]);
  const rejected = await server.app.inject({
    method: "POST",
    url: "/codex-assistant/api/v4/media",
    headers: { "content-type": "application/octet-stream" },
    payload: bytes,
  });
  expect(rejected.statusCode).toBe(401);

  const uploaded = await server.app.inject({
    method: "POST",
    url: "/codex-assistant/api/v4/media",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/octet-stream",
      "x-codex-media-name": encodeURIComponent("演示.bin"),
      "x-codex-media-type": "application/octet-stream",
    },
    payload: bytes,
  });
  expect(uploaded.statusCode).toBe(201);
  const receipt = uploaded.json() as {
    media: { id: string; name: string; byteLength: number };
  };
  expect(receipt.media).toMatchObject({
    name: "演示.bin",
    byteLength: bytes.length,
  });
  expect(receipt.media.id).toMatch(/^[a-f0-9]{32}$/);

  const downloaded = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(downloaded.statusCode).toBe(200);
  expect(downloaded.headers["content-type"]).toContain(
    "application/octet-stream",
  );
  expect(downloaded.headers["cache-control"]).toContain("no-store");
  expect(Buffer.from(downloaded.rawPayload)).toEqual(bytes);

  const head = await server.app.inject({
    method: "HEAD",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(head.statusCode).toBe(200);
  expect(head.headers["accept-ranges"]).toBe("bytes");
  expect(head.headers["content-length"]).toBe(String(bytes.length));
  expect(head.rawPayload.length).toBe(0);

  const range = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      range: "bytes=1-3",
    },
  });
  expect(range.statusCode).toBe(206);
  expect(range.headers["content-range"]).toBe(`bytes 1-3/${bytes.length}`);
  expect(Buffer.from(range.rawPayload)).toEqual(bytes.subarray(1, 4));

  const suffix = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      range: "bytes=-2",
    },
  });
  expect(suffix.statusCode).toBe(206);
  expect(suffix.headers["content-range"]).toBe(`bytes 3-4/${bytes.length}`);
  expect(Buffer.from(suffix.rawPayload)).toEqual(bytes.subarray(-2));

  const outOfBounds = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      range: "bytes=5-",
    },
  });
  expect(outOfBounds.statusCode).toBe(416);
  expect(outOfBounds.headers["content-range"]).toBe(`bytes */${bytes.length}`);

  const openEnded = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}`, range: "bytes=2-" },
  });
  expect(openEnded.statusCode).toBe(206);
  expect(openEnded.headers["content-range"]).toBe(`bytes 2-4/${bytes.length}`);
  expect(Buffer.from(openEnded.rawPayload)).toEqual(bytes.subarray(2));

  const clampedEnd = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      range: "bytes=1-999999999999999999999999",
    },
  });
  expect(clampedEnd.statusCode).toBe(206);
  expect(clampedEnd.headers["content-range"]).toBe(`bytes 1-4/${bytes.length}`);
  expect(Buffer.from(clampedEnd.rawPayload)).toEqual(bytes.subarray(1));

  const multipart = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}`, range: "bytes=0-1,3-4" },
  });
  expect(multipart.statusCode).toBe(200);
  expect(Buffer.from(multipart.rawPayload)).toEqual(bytes);

  const malformed = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}`, range: "bytes=not-a-range" },
  });
  expect(malformed.statusCode).toBe(200);
  expect(Buffer.from(malformed.rawPayload)).toEqual(bytes);
});

it("reuses a repeated small JPEG instead of exhausting the short-lived media cache", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-media-repeat-"));
  const server = await createApp({
    databasePath: join(directory, "state.sqlite"),
    accessToken: token,
    logger: false,
  });
  cleanup.push(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });

  // 232,119 bytes matches the order of magnitude of the reported small screenshot.
  const bytes = Buffer.alloc(232_119, 0x5a);
  let mediaId = "";
  for (let requestIndex = 0; requestIndex < 260; requestIndex++) {
    const uploaded = await server.app.inject({
      method: "POST",
      url: "/codex-assistant/api/v4/media",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "x-codex-media-name": encodeURIComponent("screenshot.jpg"),
        "x-codex-media-type": "image/jpeg",
      },
      payload: bytes,
    });
    expect(uploaded.statusCode).toBe(201);
    const receipt = uploaded.json() as { media: { id: string } };
    if (!mediaId) mediaId = receipt.media.id;
    expect(receipt.media.id).toBe(mediaId);
  }
});
