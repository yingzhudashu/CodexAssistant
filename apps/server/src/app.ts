import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import {
  IngestEventSchema,
  TraceSpanBatchSchema,
  PROTOCOL_VERSION,
  parseStrict,
  safeTraceSpan,
  protocolError,
  type IngestEvent,
  type ErrorCode,
} from "@codex-assistant/protocol";
import { registerStream } from "./stream.js";
import { TaskDatabase } from "./database.js";
import { ServerTracing } from "./tracing.js";
import { EphemeralMediaStore, MAX_MEDIA_BYTES, MEDIA_TYPES } from "./media.js";

const API = "/codex-assistant/api/v4";
const TRACE_ID_PATTERN = /^[a-f0-9]{32}$/;

/** 解析单段 bytes Range；多段或未知格式交给客户端的完整响应路径。 */
function singleByteRange(
  header: string,
  size: number,
): { start: number; end: number } | "unsatisfiable" | undefined {
  const unit = /^bytes=(.*)$/i.exec(header.trim());
  if (!unit) return undefined;
  const spec = unit[1]?.trim() ?? "";
  if (spec.includes(",")) return undefined;
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match || (!match[1] && !match[2])) return undefined;

  const total = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]!);
    if (suffix === 0n || total === 0n) return "unsatisfiable";
    const start = suffix >= total ? 0n : total - suffix;
    return { start: Number(start), end: size - 1 };
  }

  const start = BigInt(match[1]);
  const requestedEnd = match[2] ? BigInt(match[2]) : total - 1n;
  if (total === 0n || start >= total || requestedEnd < start)
    return "unsatisfiable";
  const end = requestedEnd >= total ? total - 1n : requestedEnd;
  return { start: Number(start), end: Number(end) };
}

export type AppOptions = {
  databasePath: string;
  accessToken: string;
  logger?: boolean;
};

function bearer(request: FastifyRequest): string | undefined {
  const value = request.headers.authorization;
  const match =
    typeof value === "string" ? /^Bearer ([^\s]+)$/.exec(value) : undefined;
  return match?.[1];
}

function error(
  reply: FastifyReply,
  statusCode: number,
  code: ErrorCode,
  message: string,
): FastifyReply {
  return reply.status(statusCode).send(protocolError(code, message));
}

/** 创建隔离的 CodexAssistant API，不读写同机其他项目的数据。 */
export async function createApp(
  options: AppOptions,
): Promise<{ app: FastifyInstance; close: () => Promise<void> }> {
  if (options.accessToken.trim().length < 16)
    throw new Error("ACCESS_TOKEN_INVALID");
  const database = new TaskDatabase(options.databasePath);
  const app = Fastify({
    logger: options.logger ?? true,
    bodyLimit: 128 * 1024,
  });
  app.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: MAX_MEDIA_BYTES },
    (_request, body, done) => done(null, body),
  );
  const tracing = new ServerTracing(database);
  const media = new EphemeralMediaStore();
  let traceUploadFailures = 0;
  const stream = await registerStream(
    app,
    database,
    tracing,
    options.accessToken,
  );
  const retentionTimer = setInterval(() => {
    try {
      database.expireRecords();
      media.prune();
    } catch (cause) {
      app.log.error({ err: cause }, "codex-assistant record retention failed");
    }
  }, 60_000);
  retentionTimer.unref();
  app.addHook("preClose", async () => {
    clearInterval(retentionTimer);
    stream.close();
  });
  app.addHook("onClose", async () => {
    await tracing.close();
    database.close();
  });
  const requestSpans = new WeakMap<object, ReturnType<ServerTracing["http"]>>();
  app.addHook("onRequest", async (request) => {
    requestSpans.set(
      request,
      tracing.http(
        request.method,
        typeof request.headers.traceparent === "string"
          ? request.headers.traceparent
          : undefined,
      ),
    );
  });
  app.addHook("onResponse", async (request, reply) => {
    const span = requestSpans.get(request);
    span?.setAttributes({
      route: request.routeOptions.url ?? "unknown",
      status: reply.statusCode,
    });
    span?.end();
  });

  const authenticateHttp = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    if (bearer(request) !== options.accessToken)
      return error(reply, 401, "auth_required", "Bearer token is required");
  };
  app.setErrorHandler((cause, request, reply) => {
    if ((cause as { code?: string }).code === "FST_ERR_CTP_BODY_TOO_LARGE")
      return error(
        reply,
        413,
        "validation_failed",
        "Request body is too large",
      );
    if ((cause as { statusCode?: number }).statusCode === 400)
      return error(reply, 400, "validation_failed", "Invalid JSON request");
    request.log.error({ err: cause }, "codex-assistant request failed");
    return error(reply, 500, "internal_error", "Internal server error");
  });

  app.get("/codex-assistant/health", async () => ({
    status: "ok",
    protocolVersion: PROTOCOL_VERSION,
    uptimeSeconds: Math.trunc(process.uptime()),
    memoryRssBytes: process.memoryUsage().rss,
    cpuUsageMicros: process.cpuUsage(),
    traceFailedExports: tracing.failedExports,
    traceUploadFailures,
    subscribers: stream.subscriberCount,
    notificationMode: "android_foreground_service",
    metrics: database.metrics(),
  }));

  app.post(
    `${API}/events`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      const body = parseStrict<IngestEvent>(IngestEventSchema, request.body);
      if (!body)
        return error(
          reply,
          422,
          "validation_failed",
          "Request does not match codex-assistant.v4",
        );
      const serverSpan = tracing.start("server.ingest", body.trace, {
        taskId: body.task.id,
      });
      let result;
      try {
        result = database.insert(body);
        serverSpan.setAttribute("duplicate", String(result.duplicate));
      } finally {
        serverSpan.end();
      }
      if (!result.duplicate && result.event) stream.broadcast(result.event);
      return {
        accepted: true,
        duplicate: result.duplicate,
        sequence: result.sequence,
      };
    },
  );

  app.get(
    `${API}/records/archive`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      const query = request.query as { limit?: string; beforeId?: string };
      const rawLimit = query.limit;
      const limit = Number(rawLimit ?? 100);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
        return error(
          reply,
          422,
          "validation_failed",
          "Archive limit must be 1..500",
        );
      const beforeId =
        query.beforeId === undefined ? undefined : Number(query.beforeId);
      if (
        beforeId !== undefined &&
        (!Number.isSafeInteger(beforeId) || beforeId < 1)
      )
        return error(reply, 422, "validation_failed", "Invalid archive cursor");
      const page = database.archivedRecords(limit + 1, beforeId);
      const records = page.slice(0, limit);
      return {
        protocolVersion: PROTOCOL_VERSION,
        records,
        ...(page.length > limit
          ? { nextCursor: String(records.at(-1)!.id) }
          : {}),
      };
    },
  );

  app.delete(`${API}/tasks`, { preHandler: authenticateHttp }, async () => {
    const deleted = database.deleteRecords();
    if (deleted) stream.broadcastSnapshot();
    return { accepted: true, deleted, recoverableForDays: 30 };
  });

  app.delete<{ Params: { taskId: string } }>(
    `${API}/tasks/:taskId`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      if (!/^[A-Za-z0-9._:-]{1,200}$/.test(request.params.taskId))
        return error(reply, 422, "validation_failed", "Invalid task id");
      const deleted = database.deleteRecords(request.params.taskId);
      if (deleted) stream.broadcastSnapshot();
      return { accepted: true, deleted, recoverableForDays: 30 };
    },
  );

  app.post<{ Params: { archiveId: string } }>(
    `${API}/records/archive/:archiveId/restore`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      if (!/^[1-9][0-9]{0,14}$/.test(request.params.archiveId))
        return error(reply, 422, "validation_failed", "Invalid archive id");
      const id = Number(request.params.archiveId);
      if (!Number.isSafeInteger(id))
        return error(reply, 422, "validation_failed", "Invalid archive id");
      const task = database.restoreArchivedRecord(id);
      if (!task)
        return error(
          reply,
          404,
          "record_not_found",
          "Archived record was not found or has expired",
        );
      stream.broadcastSnapshot();
      return { accepted: true, task };
    },
  );

  app.delete(
    `${API}/records/archive`,
    { preHandler: authenticateHttp },
    async () => ({
      accepted: true,
      permanentlyDeleted: database.permanentlyClearArchive(),
    }),
  );

  app.post(
    `${API}/traces/spans`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      const body = parseStrict<
        import("@codex-assistant/protocol").TraceSpanBatch
      >(TraceSpanBatchSchema, request.body);
      if (!body)
        return error(
          reply,
          422,
          "validation_failed",
          "Trace span batch is invalid",
        );
      if (
        body.spans.some(
          (span) =>
            !Number.isFinite(Date.parse(span.startedAt)) ||
            !Number.isFinite(Date.parse(span.endedAt)) ||
            Date.parse(span.endedAt) < Date.parse(span.startedAt),
        )
      )
        return error(
          reply,
          422,
          "validation_failed",
          "Trace timestamps are invalid",
        );
      try {
        database.recordSpans(body.spans.map(safeTraceSpan));
      } catch (cause) {
        traceUploadFailures++;
        throw cause;
      }
      return { accepted: true, count: body.spans.length };
    },
  );

  app.get(`${API}/tasks`, { preHandler: authenticateHttp }, async () => ({
    protocolVersion: PROTOCOL_VERSION,
    cursor: database.cursor(),
    tasks: database.currentTasks(),
  }));

  app.post(
    `${API}/media`,
    { preHandler: authenticateHttp, bodyLimit: MAX_MEDIA_BYTES },
    async (request, reply) => {
      const contentType =
        typeof request.headers["content-type"] === "string"
          ? request.headers["content-type"]
              .split(";", 1)[0]!
              .trim()
              .toLowerCase()
          : "";
      const mimeType =
        typeof request.headers["x-codex-media-type"] === "string"
          ? request.headers["x-codex-media-type"].trim().toLowerCase()
          : "";
      if (
        contentType !== "application/octet-stream" ||
        !MEDIA_TYPES.has(mimeType)
      )
        return error(reply, 422, "validation_failed", "Unsupported media type");
      if (!Buffer.isBuffer(request.body))
        return error(
          reply,
          422,
          "validation_failed",
          "Media body must be binary",
        );
      const rawName = request.headers["x-codex-media-name"];
      let name = "附件";
      if (typeof rawName === "string") {
        try {
          name = decodeURIComponent(rawName).slice(0, 180) || name;
        } catch {
          return error(
            reply,
            422,
            "validation_failed",
            "Media name is invalid",
          );
        }
      }
      const stored = media.put(name, mimeType, request.body);
      if (!stored)
        return error(
          reply,
          413,
          "validation_failed",
          "Media is too large or temporary cache is full",
        );
      return reply
        .header("Cache-Control", "no-store")
        .status(201)
        .send({ accepted: true, media: stored });
    },
  );

  app.get<{ Params: { mediaId: string } }>(
    `${API}/media/:mediaId`,
    { preHandler: authenticateHttp, exposeHeadRoute: false },
    async (request, reply) => {
      if (!/^[a-f0-9]{32}$/.test(request.params.mediaId))
        return error(reply, 422, "validation_failed", "Invalid media id");
      const stored = media.get(request.params.mediaId);
      if (!stored)
        return error(
          reply,
          404,
          "media_not_found",
          "Media cache expired or was not found",
        );
      const commonHeaders = () =>
        reply
          .header("Cache-Control", "private, no-store")
          .header("Accept-Ranges", "bytes")
          .header(
            "Content-Disposition",
            `inline; filename*=UTF-8''${encodeURIComponent(stored.name)}`,
          )
          .header("X-Content-Type-Options", "nosniff")
          .type(stored.mimeType);
      const range = request.headers.range;
      if (range !== undefined) {
        const selected = singleByteRange(range, stored.bytes.length);
        if (selected === "unsatisfiable")
          return reply
            .status(416)
            .header("Content-Range", `bytes */${stored.bytes.length}`)
            .send();
        if (selected) {
          const body = stored.bytes.subarray(selected.start, selected.end + 1);
          return commonHeaders()
            .status(206)
            .header("Content-Length", String(body.length))
            .header(
              "Content-Range",
              `bytes ${selected.start}-${selected.end}/${stored.bytes.length}`,
            )
            .send(body);
        }
      }
      return commonHeaders()
        .header("Content-Length", String(stored.bytes.length))
        .send(stored.bytes);
    },
  );
  app.head<{ Params: { mediaId: string } }>(
    `${API}/media/:mediaId`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      if (!/^[a-f0-9]{32}$/.test(request.params.mediaId))
        return error(reply, 422, "validation_failed", "Invalid media id");
      const stored = media.get(request.params.mediaId);
      if (!stored)
        return error(
          reply,
          404,
          "media_not_found",
          "Media cache expired or was not found",
        );
      return reply
        .header("Cache-Control", "private, no-store")
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", String(stored.bytes.length))
        .header(
          "Content-Disposition",
          `inline; filename*=UTF-8''${encodeURIComponent(stored.name)}`,
        )
        .header("X-Content-Type-Options", "nosniff")
        .type(stored.mimeType)
        .send();
    },
  );

  app.get<{ Params: { traceId: string }; Querystring: { limit?: string } }>(
    `${API}/traces/:traceId`,
    { preHandler: authenticateHttp },
    async (request, reply) => {
      if (!TRACE_ID_PATTERN.test(request.params.traceId))
        return error(reply, 422, "validation_failed", "Invalid trace id");
      const limit = Number(request.query.limit ?? 1000);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
        return error(
          reply,
          422,
          "validation_failed",
          "Trace limit must be 1..1000",
        );
      await tracing.flush();
      const spans = database.traceSpans(request.params.traceId, limit);
      if (spans.length === 0)
        return error(reply, 404, "trace_not_found", "Trace was not found");
      return {
        protocolVersion: PROTOCOL_VERSION,
        traceId: request.params.traceId,
        spans,
      };
    },
  );

  return { app, close: () => app.close() };
}
