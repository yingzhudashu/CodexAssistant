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
  const server = await createApp({ databasePath: join(directory, "state.sqlite"), accessToken: token, logger: false });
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
  const receipt = uploaded.json() as { media: { id: string; name: string; byteLength: number } };
  expect(receipt.media).toMatchObject({ name: "演示.bin", byteLength: bytes.length });
  expect(receipt.media.id).toMatch(/^[a-f0-9]{32}$/);

  const downloaded = await server.app.inject({
    method: "GET",
    url: `/codex-assistant/api/v4/media/${receipt.media.id}`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(downloaded.statusCode).toBe(200);
  expect(downloaded.headers["content-type"]).toContain("application/octet-stream");
  expect(downloaded.headers["cache-control"]).toContain("no-store");
  expect(Buffer.from(downloaded.rawPayload)).toEqual(bytes);
});
