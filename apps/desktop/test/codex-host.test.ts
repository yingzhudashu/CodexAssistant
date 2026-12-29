import net from "node:net";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  CodexDesktopHost,
  isDesktopToolsPipeName,
  NativeHostPipe,
} from "../src/codex-host.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const frame = (value: unknown) => {
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
};
async function fixture(handler: (message: any, socket: net.Socket) => void) {
  const path =
    process.platform === "win32"
      ? `\\\\.\\pipe\\ca-host-test-${randomUUID()}`
      : join(tmpdir(), `ca-${randomUUID()}.sock`);
  const sockets = new Set<net.Socket>();
  const messages: any[] = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
        const length = buffer.readUInt32LE();
        const message = JSON.parse(buffer.subarray(4, length + 4).toString());
        buffer = buffer.subarray(length + 4);
        messages.push(message);
        handler(message, socket);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const close = async () => {
    sockets.forEach((socket) => socket.destroy());
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  cleanups.push(close);
  return { path, messages, sockets, close };
}
const reply = (socket: net.Socket, id: number, result: unknown) =>
  socket.write(frame({ jsonrpc: "2.0", id, result }));
const catalog = {
  tools: [{ name: "send_message_to_thread", namespace: "codex_app" }],
};

it("recognizes the current Codex app-tools pipe and excludes browser-use pipes", () => {
  expect(
    isDesktopToolsPipeName(
      "codex-app-tools-efe0e89b-9c4e-4232-957d-3c23897a112a",
    ),
  ).toBe(true);
  expect(
    isDesktopToolsPipeName(
      "codex-browser-use-2d441ef8-d410-4314-8629-fe642e13e7f7.session-test",
    ),
  ).toBe(false);
  expect(isDesktopToolsPipeName("codex-app-tools-not-a-uuid")).toBe(false);
});

it("exposes only a numeric JSON-RPC code and never the host error body", async () => {
  const f = await fixture((message, socket) => {
    socket.write(
      frame({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32602, message: "C:/private/session-content" },
      }),
    );
  });
  const pipe = new NativeHostPipe(f.path);
  cleanups.push(() => pipe.close());
  let message = "";
  try {
    await pipe.request("tools/call", {});
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  expect(message).toBe("CODEX_HOST_RPC_ERROR_-32602");
  expect(message).not.toContain("private/session-content");
});

it("shares concurrent connections and matches fragmented, coalesced out-of-order replies", async () => {
  const f = await fixture((m, socket) => {
    if (f.messages.length !== 2) return;
    const bytes = Buffer.concat([
      frame({ jsonrpc: "2.0", id: m.id, result: "second" }),
      frame({ jsonrpc: "2.0", id: f.messages[0].id, result: "first" }),
    ]);
    socket.write(bytes.subarray(0, 2));
    setImmediate(() => socket.write(bytes.subarray(2)));
  });
  const pipe = new NativeHostPipe(f.path);
  cleanups.push(() => pipe.close());
  expect(
    await Promise.all([pipe.request("one", {}), pipe.request("two", {})]),
  ).toEqual(["first", "second"]);
  expect(f.sockets.size).toBe(1);
});

it.each([
  null,
  [],
  { jsonrpc: "2.0", id: 1 },
  { jsonrpc: "2.0", id: 1, result: true, error: {} },
])("rejects malformed response %j without crashing", async (value) => {
  const f = await fixture((_m, socket) => socket.write(frame(value)));
  const pipe = new NativeHostPipe(f.path);
  cleanups.push(() => pipe.close());
  await expect(pipe.request("read", {})).rejects.toThrow(
    "CODEX_HOST_INVALID_RESPONSE",
  );
});

it("rejects oversized frames and times out unanswered RPCs", async () => {
  const huge = await fixture((_m, socket) => {
    const h = Buffer.alloc(4);
    h.writeUInt32LE(8 * 1024 * 1024 + 1);
    socket.write(h);
  });
  const pipe = new NativeHostPipe(huge.path);
  cleanups.push(() => pipe.close());
  await expect(pipe.request("read", {})).rejects.toThrow(
    "CODEX_HOST_INVALID_RESPONSE",
  );
  const silent = await fixture(() => {});
  const silentPipe = new NativeHostPipe(silent.path);
  cleanups.push(() => silentPipe.close());
  await expect(silentPipe.request("write", {}, 25)).rejects.toThrow(
    "CODEX_HOST_TIMEOUT",
  );
  expect(silent.messages).toHaveLength(1);
});

it("closes pending calls immediately when the monitor stops", async () => {
  const f = await fixture(() => {});
  const pipe = new NativeHostPipe(f.path);
  const result = expect(pipe.request("read", {})).rejects.toThrow(
    "CODEX_HOST_PIPE_CLOSED",
  );
  await vi.waitFor(() => expect(f.messages).toHaveLength(1));
  pipe.close();
  await result;
});

it("never retries a write with a lost acknowledgement, and rediscovers on a later manual send", async () => {
  let writes = 0;
  const f = await fixture((m, socket) => {
    if (m.method === "tools/list") return void reply(socket, m.id, catalog);
    writes++;
    if (writes === 1) socket.destroy();
    else reply(socket, m.id, { success: true, contentItems: [] });
  });
  const host = new CodexDesktopHost(async () => [f.path]);
  cleanups.push(() => host.close());
  await expect(host.sendMessage("thread", "first")).rejects.toThrow(
    "CODEX_HOST_PIPE_CLOSED",
  );
  expect(writes).toBe(1);
  await host.sendMessage("thread", "manual retry");
  expect(writes).toBe(2);
  expect(f.messages.filter((m) => m.method === "tools/list")).toHaveLength(2);
  expect(f.messages.at(-1).params).toMatchObject({
    callerSource: "codex",
    arguments: { hostId: "local", threadId: "thread", prompt: "manual retry" },
  });
});

it("waits for the Codex Desktop pipe to appear before reporting it unavailable", async () => {
  const f = await fixture((m, socket) => {
    if (m.method === "tools/list") return void reply(socket, m.id, catalog);
    reply(socket, m.id, { success: true, contentItems: [] });
  });
  let attempts = 0;
  const host = new CodexDesktopHost(async () => {
    attempts++;
    return attempts < 3 ? [] : [f.path];
  });
  cleanups.push(() => host.close());
  await host.sendMessage("thread", "message after startup");
  expect(attempts).toBe(3);
  expect(f.messages.at(-1)?.params).toMatchObject({
    callerSource: "codex",
    arguments: { threadId: "thread", prompt: "message after startup" },
  });
});

it("rediscovers a stale idle pipe only when the new message was not written", async () => {
  const old = await fixture((message, socket) => {
    reply(
      socket,
      message.id,
      message.method === "tools/list"
        ? catalog
        : { success: true, contentItems: [] },
    );
  });
  const replacement = await fixture((message, socket) => {
    reply(
      socket,
      message.id,
      message.method === "tools/list"
        ? catalog
        : { success: true, contentItems: [] },
    );
  });
  let activePath = old.path;
  const host = new CodexDesktopHost(async () => [activePath]);
  cleanups.push(() => host.close());

  await host.sendMessage("thread", "first accepted message");
  await old.close();
  activePath = replacement.path;
  await host.sendMessage("thread", "second accepted message");

  expect(
    replacement.messages.filter((message) => message.method === "tools/list"),
  ).toHaveLength(1);
  expect(
    replacement.messages.filter((message) => message.method === "tools/call"),
  ).toHaveLength(1);
  expect(replacement.messages.at(-1)?.params.arguments.prompt).toBe(
    "second accepted message",
  );
});

it.each([false, null, "true"])(
  "does not turn success=%j into acceptance",
  async (success) => {
    const f = await fixture((m, socket) =>
      reply(
        socket,
        m.id,
        m.method === "tools/list" ? catalog : { success, contentItems: [] },
      ),
    );
    const host = new CodexDesktopHost(async () => [f.path]);
    cleanups.push(() => host.close());
    await expect(host.sendMessage("thread", "message")).rejects.toThrow(
      success === false
        ? "CODEX_DESKTOP_SEND_REJECTED"
        : "CODEX_HOST_INVALID_RESPONSE",
    );
    expect(f.messages.filter((m) => m.method === "tools/call")).toHaveLength(1);
  },
);

it("refuses ambiguous hosts and closes unsupported discovery sockets", async () => {
  const a = await fixture((m, socket) => reply(socket, m.id, catalog));
  const b = await fixture((m, socket) => reply(socket, m.id, catalog));
  const other = await fixture((m, socket) =>
    reply(socket, m.id, { tools: [] }),
  );
  const host = new CodexDesktopHost(async () => [a.path, other.path, b.path]);
  cleanups.push(() => host.close());
  await expect(host.sendMessage("thread", "message")).rejects.toThrow(
    "CODEX_DESKTOP_HOST_AMBIGUOUS",
  );
  await vi.waitFor(() =>
    expect(a.sockets.size + b.sockets.size + other.sockets.size).toBe(0),
  );
  expect(
    [...a.messages, ...b.messages].every((m) => m.method === "tools/list"),
  ).toBe(true);
});
