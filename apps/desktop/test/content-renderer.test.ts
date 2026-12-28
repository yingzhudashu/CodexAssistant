import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";

it("renders readable turn text and safe inline media controls for supported content", async () => {
  const window = {
    renderRichText: (value: string) => `<p>${value}</p>`,
  };
  const context = createContext({ window, Intl, Date });
  const source = await readFile(
    new URL("../src/renderer/content-renderer.js", import.meta.url),
    "utf8",
  );
  runInContext(source, context);

  const media = {
    id: "a".repeat(32),
    name: "参考图.png",
    mimeType: "image/png",
    byteLength: 3,
    status: "ready",
  };
  const renderer = runInContext("window.contentRenderer", context) as {
    renderTurn: (turn: unknown, options: unknown) => string;
  };
  const html = renderer.renderTurn(
    {
      id: "turn-1",
      status: "completed",
      items: [{ type: "assistantMessage", text: "**结论**" }],
    },
    { media: [media], mediaSources: new Map(), mediaLoading: new Set() },
  );

  expect(html).toContain("回合完成");
  expect(html).toContain("<p>**结论**</p>");
  expect(html).toContain(`data-media-id="${media.id}"`);
  expect(html).toContain("参考图.png");
  expect(html).toContain("3 B");
  expect(html).toContain('aria-label="加载附件 参考图.png"');
});

it("renders downloaded media using a native image preview", async () => {
  const window = { renderRichText: (value: string) => `<p>${value}</p>` };
  const context = createContext({ window, Intl, Date });
  runInContext(
    await readFile(
      new URL("../src/renderer/content-renderer.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  const renderer = runInContext("window.contentRenderer", context) as {
    renderMedia: (media: unknown, source: string) => string;
  };
  const html = renderer.renderMedia(
    {
      id: "c".repeat(32),
      name: "图像.png",
      mimeType: "image/png",
      status: "ready",
    },
    "blob:preview",
  );
  expect(html).toContain('<img loading="lazy" src="blob:preview"');
  expect(html).toContain('alt="图像.png"');
});

it("keeps downloaded video and audio in the native media controls", async () => {
  const window = { renderRichText: (value: string) => `<p>${value}</p>` };
  const context = createContext({ window, Intl, Date });
  runInContext(
    await readFile(
      new URL("../src/renderer/content-renderer.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  const renderer = runInContext("window.contentRenderer", context) as {
    renderMedia: (media: unknown, source: string) => string;
  };
  const video = renderer.renderMedia(
    {
      id: "d".repeat(32),
      name: "短片.mp4",
      mimeType: "video/mp4",
      status: "ready",
    },
    "blob:video",
  );
  const audio = renderer.renderMedia(
    {
      id: "e".repeat(32),
      name: "语音.m4a",
      mimeType: "audio/mp4",
      status: "ready",
    },
    "blob:audio",
  );

  expect(video).toContain(
    '<video controls preload="metadata" src="blob:video"',
  );
  expect(audio).toContain(
    '<audio controls preload="metadata" src="blob:audio"',
  );
});
