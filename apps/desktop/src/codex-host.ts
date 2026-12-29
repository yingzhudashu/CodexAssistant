import { execFile } from "node:child_process";
import { promisify } from "node:util";
import net from "node:net";
import { randomUUID } from "node:crypto";

const execFileAsync = promisify(execFile);
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
// Desktop启动后管道可能晚于服务连接出现；延长只读发现窗口，避免用户第一次发送
// 恰好撞上启动时序。写入请求仍然不会自动重放。
const HOST_DISCOVERY_ATTEMPTS = 8;
const HOST_DISCOVERY_DELAY_MS = 500;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** 记录写入是否已提交给管道；只有明确未写出的失败才可透明地重试。 */
class NativeHostRequestError extends Error {
  constructor(
    message: string,
    readonly requestSent: boolean,
  ) {
    super(message);
  }
}

export function isDesktopToolsPipeName(name: string): boolean {
  return /^codex-app-tools-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
    name,
  );
}

function frame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  if (payload.length > MAX_FRAME_BYTES)
    throw new Error("CODEX_HOST_REQUEST_TOO_LARGE");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}

async function candidatePipes(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  try {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-ChildItem -Name '\\\\.\\pipe\\' | Where-Object { $_ -like 'codex-app-tools-*' }",
      ],
      { timeout: 2_000, windowsHide: true, maxBuffer: 64 * 1024 },
    );
    return [
      ...new Set(
        stdout
          .split(/\r?\n/)
          .map((name) => name.trim())
          .filter(isDesktopToolsPipeName),
      ),
    ].map((name) => `\\\\.\\pipe\\${name}`);
  } catch {
    return [];
  }
}

// 使用Desktop随附codex-app-tools的帧格式；这是版本相关的本机私有接口。
export class NativeHostPipe {
  #socket?: net.Socket;
  #connecting?: Promise<net.Socket>;
  #nextId = 1;
  #closed = false;
  #pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
      requestSent: boolean;
    }
  >();
  #buffer = Buffer.alloc(0);
  constructor(readonly path: string) {}

  get unavailable(): boolean {
    return this.#closed || this.#socket?.destroyed === true;
  }

  close(): void {
    this.#closed = true;
    this.#disconnect(new Error("CODEX_HOST_PIPE_CLOSED"));
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 10_000,
  ): Promise<unknown> {
    const id = this.#nextId++;
    const payload = frame({ id, jsonrpc: "2.0", method, params });
    const socket = await this.#connect();
    if (this.#closed || socket.destroyed)
      throw new NativeHostRequestError("CODEX_HOST_PIPE_CLOSED", false);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.#disconnect(new Error("CODEX_HOST_TIMEOUT")),
        timeoutMs,
      );
      const pending = { resolve, reject, timer, requestSent: false };
      this.#pending.set(id, pending);
      // 从调用 write 开始，断线后就无法证明宿主没有收到请求，不能自动重放。
      pending.requestSent = true;
      socket.write(payload, (error) => {
        if (error) this.#disconnect(new Error("CODEX_HOST_PIPE_CLOSED"));
      });
    });
  }

  async #connect(): Promise<net.Socket> {
    if (this.#closed)
      throw new NativeHostRequestError("CODEX_HOST_PIPE_CLOSED", false);
    if (this.#connecting) return this.#connecting;
    if (this.#socket && !this.#socket.destroyed) return this.#socket;
    this.#connecting = new Promise<net.Socket>((resolve, reject) => {
      const socket = net.createConnection(this.path);
      this.#socket = socket;
      const timer = setTimeout(
        () => socket.destroy(new Error("CODEX_HOST_CONNECT_TIMEOUT")),
        2_000,
      );
      socket.once("connect", () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.on("data", (chunk) => this.#onData(chunk));
      socket.on("error", () => {
        clearTimeout(timer);
        const error = new NativeHostRequestError(
          "CODEX_HOST_PIPE_CLOSED",
          false,
        );
        reject(error);
        this.#disconnect(error);
      });
      socket.on("close", () => {
        clearTimeout(timer);
        const error = new NativeHostRequestError(
          "CODEX_HOST_PIPE_CLOSED",
          false,
        );
        reject(error);
        this.#disconnect(error);
      });
    });
    try {
      return await this.#connecting;
    } finally {
      this.#connecting = undefined;
    }
  }

  #onData(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32LE(0);
      if (!length || length > MAX_FRAME_BYTES) {
        this.#disconnect(new Error("CODEX_HOST_INVALID_RESPONSE"));
        return;
      }
      if (this.#buffer.length < length + 4) return;
      const payload = this.#buffer.subarray(4, length + 4);
      this.#buffer = this.#buffer.subarray(length + 4);
      let message: unknown;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch {
        this.#disconnect(new Error("CODEX_HOST_INVALID_RESPONSE"));
        return;
      }
      if (
        !record(message) ||
        message.jsonrpc !== "2.0" ||
        !Number.isInteger(message.id) ||
        "result" in message === "error" in message
      ) {
        this.#disconnect(new Error("CODEX_HOST_INVALID_RESPONSE"));
        return;
      }
      const pending = this.#pending.get(message.id as number);
      if (!pending) continue;
      this.#pending.delete(message.id as number);
      clearTimeout(pending.timer);
      if ("error" in message) {
        // 原始错误正文可能带工作区路径或会话数据；只保留 JSON-RPC 数字码，
        // 供诊断区分参数错误与宿主拒绝，同时不把敏感错误文本带出本机。
        const errorCode = record(message.error)
          ? message.error.code
          : undefined;
        pending.reject(
          new NativeHostRequestError(
            typeof errorCode === "number" && Number.isSafeInteger(errorCode)
              ? `CODEX_HOST_RPC_ERROR_${errorCode}`
              : "CODEX_HOST_RPC_ERROR",
            true,
          ),
        );
      } else pending.resolve(message.result);
    }
  }

  #disconnect(error: Error): void {
    this.#closed = true;
    const socket = this.#socket;
    this.#socket = undefined;
    this.#buffer = Buffer.alloc(0);
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(
        new NativeHostRequestError(error.message, pending.requestSent),
      );
    }
    this.#pending.clear();
    socket?.destroy();
  }
}

export class CodexDesktopHost {
  #pipe?: NativeHostPipe;
  #discovering?: Promise<NativeHostPipe>;
  #closed = false;
  #connections = new Set<NativeHostPipe>();
  constructor(
    private readonly candidates: () => Promise<string[]> = candidatePipes,
  ) {}

  close(): void {
    this.#closed = true;
    for (const pipe of this.#connections) pipe.close();
    this.#connections.clear();
    this.#pipe = undefined;
  }

  async sendMessage(threadId: string, text: string): Promise<void> {
    // Desktop可能在两条手机消息之间关闭、重启管道。发送前只读检查已缓存连接；
    // 发现失效时重新发现宿主，不会触碰或重放尚未提交的用户消息。
    if (this.#pipe && !this.#pipe.unavailable) {
      const cached = this.#pipe;
      try {
        const result = await cached.request(
          "tools/list",
          { threadStartKind: "all" },
          2_000,
        );
        if (
          record(result) &&
          Array.isArray(result.tools) &&
          result.tools.some(
            (tool) =>
              record(tool) &&
              tool.name === "send_message_to_thread" &&
              tool.namespace === "codex_app",
          )
        ) {
          return this.#sendMessageThrough(cached, threadId, text, true);
        }
      } catch {
        // 只读探测失败可以安全地丢弃旧连接并重新发现。
      }
      cached.close();
      this.#connections.delete(cached);
      if (this.#pipe === cached) this.#pipe = undefined;
    }
    return this.#sendMessageThrough(
      await this.#getPipe(),
      threadId,
      text,
      true,
    );
  }

  async #sendMessageThrough(
    pipe: NativeHostPipe,
    threadId: string,
    text: string,
    canRetryUnwritten: boolean,
  ): Promise<void> {
    try {
      const result = await pipe.request("tools/call", {
        // 工具 schema 将 hostId 作为可选参数；本机线程明确传入 list_threads
        // 返回的 local host，避免目标会话来源依赖默认推断。
        arguments: { hostId: "local", threadId, prompt: text },
        // 当前 app-tools 宿主按调用来源校验请求；缺少 callerSource 会在 JSON-RPC
        // 层拒绝调用，导致看似已发现工具却始终无法发起消息。
        callerSource: "codex",
        callId: `codex-assistant-${randomUUID()}`,
        namespace: "codex_app",
        threadId,
        tool: "send_message_to_thread",
        turnId: `mcp-turn-${randomUUID()}`,
      });
      if (record(result) && result.success === false)
        throw new Error("CODEX_DESKTOP_SEND_REJECTED");
      if (
        !record(result) ||
        result.success !== true ||
        !Array.isArray(result.contentItems) ||
        !result.contentItems.every(
          (item) =>
            record(item) &&
            ((item.type === "inputText" && typeof item.text === "string") ||
              (item.type === "inputImage" &&
                typeof item.imageUrl === "string") ||
              (item.type === "inputAudio" &&
                typeof item.audioUrl === "string")),
        )
      )
        throw new Error("CODEX_HOST_INVALID_RESPONSE");
    } catch (error) {
      // 丢失确认意味着写入结果未知，不能据此自动重放消息。
      pipe.close();
      this.#connections.delete(pipe);
      if (this.#pipe === pipe) this.#pipe = undefined;
      // 过期管道在写入前失败时可安全重新发现一次；写入开始后则结果未知，
      // 继续保持草稿并让用户先核实，绝不自动重复执行。
      if (
        canRetryUnwritten &&
        error instanceof NativeHostRequestError &&
        !error.requestSent &&
        !this.#closed
      ) {
        return this.#sendMessageThrough(
          await this.#getPipe(),
          threadId,
          text,
          false,
        );
      }
      throw error;
    }
  }

  async #getPipe(): Promise<NativeHostPipe> {
    if (this.#closed) throw new Error("CODEX_DESKTOP_HOST_UNAVAILABLE");
    if (this.#pipe?.unavailable) {
      this.#pipe.close();
      this.#connections.delete(this.#pipe);
      this.#pipe = undefined;
    }
    if (this.#pipe) return this.#pipe;
    if (this.#discovering) return this.#discovering;
    this.#discovering = (async () => {
      for (let attempt = 0; attempt < HOST_DISCOVERY_ATTEMPTS; attempt++) {
        const candidates = await this.candidates();
        const matches = (
          await Promise.all(
            [...new Set(candidates)].map(async (path) => {
              if (this.#closed) return undefined;
              const pipe = new NativeHostPipe(path);
              this.#connections.add(pipe);
              try {
                const result = await pipe.request(
                  "tools/list",
                  { threadStartKind: "all" },
                  2_000,
                );
                if (
                  record(result) &&
                  Array.isArray(result.tools) &&
                  result.tools.some(
                    (tool) =>
                      record(tool) &&
                      tool.name === "send_message_to_thread" &&
                      tool.namespace === "codex_app",
                  )
                )
                  return pipe;
              } catch {
                /* Only discovery is read-only. A write is never retried. */
              }
              pipe.close();
              this.#connections.delete(pipe);
              return undefined;
            }),
          )
        ).filter((pipe): pipe is NativeHostPipe => Boolean(pipe));
        if (matches.length > 1 || this.#closed) {
          for (const pipe of matches) {
            pipe.close();
            this.#connections.delete(pipe);
          }
          throw new Error(
            matches.length > 1
              ? "CODEX_DESKTOP_HOST_AMBIGUOUS"
              : "CODEX_DESKTOP_HOST_UNAVAILABLE",
          );
        }
        if (matches.length === 1) return (this.#pipe = matches[0]);
        if (attempt + 1 < HOST_DISCOVERY_ATTEMPTS)
          await new Promise((resolve) =>
            setTimeout(resolve, HOST_DISCOVERY_DELAY_MS),
          );
      }
      throw new Error("CODEX_DESKTOP_HOST_UNAVAILABLE");
    })();
    try {
      return await this.#discovering;
    } finally {
      this.#discovering = undefined;
    }
  }
}
