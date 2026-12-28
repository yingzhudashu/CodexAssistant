import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type {
  IngestEvent,
  ServerEvent,
  TaskSnapshot,
  TraceContext,
  TraceSpan,
} from "@codex-assistant/protocol";

const SCHEMA_VERSION = 7;
const TABLES = [
  "devices",
  "record_archive",
  "record_archive_events",
  "record_suppressions",
  "task_events",
  "tasks",
  "trace_spans",
];
const SCHEMA_6_TABLES = ["devices", "task_events", "tasks", "trace_spans"];
const MAX_TRACE_SPANS = 100_000;
const RECORD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type EventRow = {
  sequence: number;
  device_id: string;
  local_sequence: number;
  occurred_at: string;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  snapshot: string;
};

type TaskRow = {
  device_id: string;
  task_id: string;
  snapshot: string;
  changed_at: string;
  updated_at: string;
  server_sequence: number;
};
type ArchiveRow = {
  id: number;
  device_id: string;
  task_id: string;
  snapshot: string;
  archived_at: string;
  expires_at: string;
  reason: "deleted" | "retention";
};

/** 快照只包含 JSON 值；递归冻结，防止某个调用方修改共享缓存中的计划或 Goal。 */
function freezeJson(value: unknown): void {
  if (!value || typeof value !== "object") return;
  for (const child of Object.values(value)) freezeJson(child);
  Object.freeze(value);
}

export type InsertResult = {
  duplicate: boolean;
  sequence: number;
  event?: ServerEvent;
};

/** 单一本地SQLite文件拥有持久状态；schema不匹配直接拒绝启动。 */
export class TaskDatabase {
  readonly #database: DatabaseSync;
  #traceWritesSincePrune = 0;
  // 仅统计本实例执行的诊断清理，重启后归零；不是业务事件保留指标。
  #tracePrunedSpans = 0;
  #cachedTasks?: TaskSnapshot[];
  #businessMetrics?: {
    eventCount: number;
    taskCount: number;
    cursor: number;
    dataVersion: number;
  };
  // SQL 文本来自本模块的固定语句，容量由源码决定，不接收用户输入作为缓存键。
  readonly #statements = new Map<string, StatementSync>();
  #statement(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#database.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.#database = new DatabaseSync(path);
    this.#database.exec(
      "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;",
    );
    try {
      this.#verifyOrInitialize();
      this.#pruneTraceSpans();
      this.expireRecords();
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  close(): void {
    this.#database.close();
  }

  #verifyOrInitialize(): void {
    const version = (
      this.#statement("PRAGMA user_version").get() as { user_version: number }
    ).user_version;
    const tables = (
      this.#statement(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all() as Array<{ name: string }>
    ).map((row) => row.name);
    if (version === 0 && tables.length === 0) {
      this.#database.exec(`
        CREATE TABLE devices (
          device_id TEXT PRIMARY KEY,
          first_seen_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          last_local_sequence INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE tasks (
          device_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          snapshot TEXT NOT NULL,
          changed_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          server_sequence INTEGER NOT NULL,
          retained_at TEXT NOT NULL,
          PRIMARY KEY (device_id, task_id),
          FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE RESTRICT
        );
        CREATE TABLE task_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL,
          local_sequence INTEGER NOT NULL,
          task_id TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          span_id TEXT NOT NULL,
          parent_span_id TEXT,
          snapshot TEXT NOT NULL,
          UNIQUE (device_id, local_sequence),
          FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE RESTRICT
        );
        CREATE TABLE trace_spans (
          span_id TEXT PRIMARY KEY,
          trace_id TEXT NOT NULL,
          parent_span_id TEXT,
          name TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT NOT NULL,
          attributes TEXT
        );
        CREATE TABLE record_archive (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          snapshot TEXT NOT NULL,
          changed_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          server_sequence INTEGER NOT NULL,
          archived_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          reason TEXT NOT NULL CHECK (reason IN ('deleted', 'retention'))
        );
        CREATE TABLE record_archive_events (
          archive_id INTEGER NOT NULL,
          sequence INTEGER NOT NULL,
          device_id TEXT NOT NULL,
          local_sequence INTEGER NOT NULL,
          task_id TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          span_id TEXT NOT NULL,
          parent_span_id TEXT,
          snapshot TEXT NOT NULL,
          PRIMARY KEY (archive_id, sequence),
          FOREIGN KEY (archive_id) REFERENCES record_archive(id) ON DELETE CASCADE
        );
        CREATE TABLE record_suppressions (
          device_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          suppressed_at TEXT NOT NULL,
          PRIMARY KEY (device_id, task_id)
        );
        CREATE INDEX task_events_sequence_idx ON task_events(sequence);
        CREATE INDEX task_events_task_idx ON task_events(device_id, task_id, sequence);
        CREATE INDEX tasks_updated_idx ON tasks(updated_at DESC);
        CREATE INDEX tasks_retained_idx ON tasks(retained_at, device_id, task_id);
        CREATE INDEX trace_spans_trace_idx ON trace_spans(trace_id, started_at);
        CREATE INDEX record_archive_expiry_idx ON record_archive(expires_at);
        CREATE INDEX record_archive_task_idx ON record_archive(device_id, task_id, id DESC);
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
      return;
    }
    if (version === 6 && tables.join(",") === SCHEMA_6_TABLES.join(",")) {
      this.#migrateSchema6();
      return;
    }
    if (version !== SCHEMA_VERSION || tables.join(",") !== TABLES.join(","))
      throw new Error("SCHEMA_MISMATCH");
  }

  /** 唯一前向数据整理：为30天保留/恢复增加归档表，并保留原有任务快照与事件。 */
  #migrateSchema6(): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      this.#database.exec(`
        ALTER TABLE devices ADD COLUMN last_local_sequence INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE tasks ADD COLUMN retained_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z';
        UPDATE devices SET last_local_sequence = COALESCE((
          SELECT MAX(local_sequence) FROM task_events WHERE task_events.device_id = devices.device_id
        ), 0);
        UPDATE tasks SET retained_at = updated_at;
        CREATE TABLE record_archive (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          snapshot TEXT NOT NULL,
          changed_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          server_sequence INTEGER NOT NULL,
          archived_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          reason TEXT NOT NULL CHECK (reason IN ('deleted', 'retention'))
        );
        CREATE TABLE record_archive_events (
          archive_id INTEGER NOT NULL,
          sequence INTEGER NOT NULL,
          device_id TEXT NOT NULL,
          local_sequence INTEGER NOT NULL,
          task_id TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          span_id TEXT NOT NULL,
          parent_span_id TEXT,
          snapshot TEXT NOT NULL,
          PRIMARY KEY (archive_id, sequence),
          FOREIGN KEY (archive_id) REFERENCES record_archive(id) ON DELETE CASCADE
        );
        CREATE TABLE record_suppressions (
          device_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          suppressed_at TEXT NOT NULL,
          PRIMARY KEY (device_id, task_id)
        );
        CREATE INDEX record_archive_expiry_idx ON record_archive(expires_at);
        CREATE INDEX record_archive_task_idx ON record_archive(device_id, task_id, id DESC);
        CREATE INDEX task_events_task_idx ON task_events(device_id, task_id, sequence);
        CREATE INDEX tasks_retained_idx ON tasks(retained_at, device_id, task_id);
        PRAGMA user_version = ${SCHEMA_VERSION};
      `);
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  insert(input: IngestEvent): InsertResult {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      // 重复检查必须与插入处于同一写事务；否则两个并发请求都可能通过检查，
      // 一个请求会在唯一约束处失败，而客户端会把可安全重试的重复事件误判为错误。
      const existing = this.#statement(
        "SELECT sequence, device_id, local_sequence, occurred_at, trace_id, span_id, parent_span_id, snapshot FROM task_events WHERE device_id = ? AND local_sequence = ?",
      ).get(input.deviceId, input.localSequence) as EventRow | undefined;
      if (existing) {
        this.#database.exec("COMMIT");
        return {
          duplicate: true,
          sequence: Number(existing.sequence),
          event: this.#eventFromRow(existing),
        };
      }
      const now = new Date().toISOString();
      const device = this.#statement(
        "SELECT last_local_sequence FROM devices WHERE device_id = ?",
      ).get(input.deviceId) as { last_local_sequence: number } | undefined;
      if (device && input.localSequence <= Number(device.last_local_sequence)) {
        this.#statement(
          "UPDATE devices SET last_seen_at = ? WHERE device_id = ?",
        ).run(now, input.deviceId);
        const cursor = this.#statement(
          "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM task_events",
        ).get() as { sequence: number };
        this.#database.exec("COMMIT");
        return { duplicate: true, sequence: Number(cursor.sequence) };
      }
      const snapshot = JSON.stringify(input.task);
      this.#statement(
        "INSERT INTO devices(device_id, first_seen_at, last_seen_at, last_local_sequence) VALUES (?, ?, ?, ?) ON CONFLICT(device_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, last_local_sequence = MAX(devices.last_local_sequence, excluded.last_local_sequence)",
      ).run(input.deviceId, now, now, input.localSequence);
      const suppressed = this.#statement(
        "SELECT 1 AS found FROM record_suppressions WHERE device_id = ? AND task_id = ?",
      ).get(input.deviceId, input.task.id);
      if (suppressed) {
        const cursor = this.#statement(
          "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM task_events",
        ).get() as { sequence: number };
        this.#database.exec("COMMIT");
        return { duplicate: true, sequence: Number(cursor.sequence) };
      }
      const insert = this.#statement(
        "INSERT INTO task_events(device_id, local_sequence, task_id, occurred_at, trace_id, span_id, parent_span_id, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        input.deviceId,
        input.localSequence,
        input.task.id,
        input.occurredAt,
        input.trace.traceId,
        input.trace.spanId,
        input.trace.parentSpanId ?? null,
        snapshot,
      );
      const sequence = Number(insert.lastInsertRowid);
      this.#statement(
        `INSERT INTO tasks(device_id, task_id, snapshot, changed_at, updated_at, server_sequence, retained_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id, task_id) DO UPDATE SET
            snapshot = excluded.snapshot, changed_at = excluded.changed_at, updated_at = excluded.updated_at, server_sequence = excluded.server_sequence, retained_at = excluded.retained_at`,
      ).run(
        input.deviceId,
        input.task.id,
        snapshot,
        input.task.changedAt,
        input.task.updatedAt,
        sequence,
        now,
      );
      const event = {
        sequence,
        deviceId: input.deviceId,
        localSequence: input.localSequence,
        occurredAt: input.occurredAt,
        trace: input.trace,
        task: input.task,
      } satisfies ServerEvent;
      this.#database.exec("COMMIT");
      // 只有新业务事件提交成功才失效。重复上传、Trace 写入、回滚均不改当前任务。
      this.#cachedTasks = undefined;
      this.#businessMetrics = undefined;
      return {
        duplicate: false,
        sequence,
        event,
      };
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  #archiveTask(
    row: TaskRow,
    reason: "deleted" | "retention",
    now: string,
  ): void {
    const expiresAt = new Date(
      Date.parse(now) + RECORD_RETENTION_MS,
    ).toISOString();
    const result = this.#statement(
      `INSERT INTO record_archive(device_id, task_id, snapshot, changed_at, updated_at, server_sequence, archived_at, expires_at, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.device_id,
      row.task_id,
      row.snapshot,
      row.changed_at,
      row.updated_at,
      row.server_sequence,
      now,
      expiresAt,
      reason,
    );
    const archiveId = Number(result.lastInsertRowid);
    this.#statement(
      `INSERT INTO record_archive_events(archive_id, sequence, device_id, local_sequence, task_id, occurred_at, trace_id, span_id, parent_span_id, snapshot)
       SELECT ?, sequence, device_id, local_sequence, task_id, occurred_at, trace_id, span_id, parent_span_id, snapshot
       FROM task_events WHERE device_id = ? AND task_id = ?`,
    ).run(archiveId, row.device_id, row.task_id);
    this.#statement(
      "DELETE FROM task_events WHERE device_id = ? AND task_id = ?",
    ).run(row.device_id, row.task_id);
    this.#statement(
      "DELETE FROM tasks WHERE device_id = ? AND task_id = ?",
    ).run(row.device_id, row.task_id);
    if (reason === "deleted")
      this.#statement(
        `INSERT INTO record_suppressions(device_id, task_id, suppressed_at) VALUES (?, ?, ?)
         ON CONFLICT(device_id, task_id) DO UPDATE SET suppressed_at = excluded.suppressed_at`,
      ).run(row.device_id, row.task_id, now);
  }

  /** 将超过30天未在服务器更新的任务移入限期恢复区，并清除到期归档。 */
  expireRecords(now = new Date()): number {
    const nowIso = now.toISOString();
    const cutoff = new Date(now.getTime() - RECORD_RETENTION_MS).toISOString();
    let archived = 0;
    let firstBatch = true;
    while (true) {
      this.#database.exec("BEGIN IMMEDIATE");
      let batchSize = 0;
      try {
        if (firstBatch)
          this.#statement(
            "DELETE FROM record_archive WHERE expires_at <= ?",
          ).run(nowIso);
        const expired = this.#statement(
          `SELECT device_id, task_id, snapshot, changed_at, updated_at, server_sequence
           FROM tasks WHERE retained_at < ? ORDER BY retained_at ASC LIMIT 500`,
        ).all(cutoff) as TaskRow[];
        batchSize = expired.length;
        for (const row of expired) {
          this.#archiveTask(row, "retention", nowIso);
          archived++;
        }
        this.#database.exec("COMMIT");
      } catch (error) {
        this.#database.exec("ROLLBACK");
        throw error;
      }
      firstBatch = false;
      if (batchSize < 500) break;
    }
    if (archived) {
      this.#cachedTasks = undefined;
      this.#businessMetrics = undefined;
    }
    return archived;
  }

  /** 删除指定任务或清空服务器活动记录；只删除服务端副本，不删除工作站原会话。 */
  deleteRecords(taskId?: string, now = new Date()): number {
    const query = this.#statement(
      `SELECT device_id, task_id, snapshot, changed_at, updated_at, server_sequence
       FROM tasks ${taskId === undefined ? "" : "WHERE task_id = ?"}
       ORDER BY device_id, task_id LIMIT 500`,
    );
    const parameters = taskId === undefined ? [] : [taskId];
    this.#database.exec("BEGIN IMMEDIATE");
    let deleted = 0;
    try {
      while (true) {
        const rows = query.all(...parameters) as TaskRow[];
        if (!rows.length) break;
        for (const row of rows) {
          this.#archiveTask(row, "deleted", now.toISOString());
          deleted++;
        }
      }
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
    if (deleted) {
      this.#cachedTasks = undefined;
      this.#businessMetrics = undefined;
    }
    return deleted;
  }

  archivedRecords(
    limit = 100,
    beforeId?: number,
    now = new Date(),
  ): Array<{
    id: number;
    deviceId: string;
    taskId: string;
    task: TaskSnapshot;
    archivedAt: string;
    expiresAt: string;
    reason: "deleted" | "retention";
  }> {
    const rows = this.#statement(
      `SELECT id, device_id, task_id, snapshot, archived_at, expires_at, reason
       FROM record_archive WHERE expires_at > ? AND (? IS NULL OR id < ?)
       ORDER BY id DESC LIMIT ?`,
    ).all(
      now.toISOString(),
      beforeId ?? null,
      beforeId ?? null,
      Math.max(1, Math.min(501, Math.trunc(limit))),
    ) as ArchiveRow[];
    return rows.map((row) => ({
      id: Number(row.id),
      deviceId: row.device_id,
      taskId: row.task_id,
      task: JSON.parse(row.snapshot) as TaskSnapshot,
      archivedAt: row.archived_at,
      expiresAt: row.expires_at,
      reason: row.reason,
    }));
  }

  restoreArchivedRecord(
    id: number,
    now = new Date(),
  ): TaskSnapshot | undefined {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const row = this.#statement(
        `SELECT id, device_id, task_id, snapshot, changed_at, updated_at, server_sequence, archived_at, expires_at, reason
         FROM record_archive WHERE id = ? AND expires_at > ?`,
      ).get(id, now.toISOString()) as
        | (ArchiveRow & {
            changed_at: string;
            updated_at: string;
            server_sequence: number;
          })
        | undefined;
      if (!row) {
        this.#database.exec("COMMIT");
        return undefined;
      }
      this.#statement(
        `INSERT INTO tasks(device_id, task_id, snapshot, changed_at, updated_at, server_sequence, retained_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, task_id) DO UPDATE SET snapshot = excluded.snapshot,
         changed_at = excluded.changed_at, updated_at = excluded.updated_at,
         server_sequence = excluded.server_sequence, retained_at = excluded.retained_at`,
      ).run(
        row.device_id,
        row.task_id,
        row.snapshot,
        row.changed_at,
        row.updated_at,
        row.server_sequence,
        now.toISOString(),
      );
      this.#statement(
        `INSERT OR IGNORE INTO task_events(sequence, device_id, local_sequence, task_id, occurred_at, trace_id, span_id, parent_span_id, snapshot)
         SELECT sequence, device_id, local_sequence, task_id, occurred_at, trace_id, span_id, parent_span_id, snapshot
         FROM record_archive_events WHERE archive_id = ?`,
      ).run(id);
      this.#statement(
        "DELETE FROM record_suppressions WHERE device_id = ? AND task_id = ?",
      ).run(row.device_id, row.task_id);
      this.#statement(
        "DELETE FROM record_archive WHERE device_id = ? AND task_id = ?",
      ).run(row.device_id, row.task_id);
      this.#database.exec("COMMIT");
      this.#cachedTasks = undefined;
      this.#businessMetrics = undefined;
      return JSON.parse(row.snapshot) as TaskSnapshot;
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  permanentlyClearArchive(): number {
    const result = this.#statement("DELETE FROM record_archive").run();
    return Number(result.changes);
  }

  eventsAfter(sequence: number, limit = 500): ServerEvent[] {
    return (
      this.#statement(
        "SELECT sequence, device_id, local_sequence, occurred_at, trace_id, span_id, parent_span_id, snapshot FROM task_events WHERE sequence > ? ORDER BY sequence ASC LIMIT ?",
      ).all(
        sequence,
        Math.max(1, Math.min(5000, Math.trunc(limit))),
      ) as EventRow[]
    ).map((row) => this.#eventFromRow(row));
  }

  /** 将 span 作为幂等记录写入 SQLite，重复 span_id 不会造成新行。 */
  recordSpan(span: TraceSpan): void {
    this.#statement(
      `INSERT OR IGNORE INTO trace_spans(span_id, trace_id, parent_span_id, name, started_at, ended_at, attributes)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      span.spanId,
      span.traceId,
      span.parentSpanId ?? null,
      span.name,
      span.startedAt,
      span.endedAt,
      span.attributes ? JSON.stringify(span.attributes) : null,
    );
    if (++this.#traceWritesSincePrune >= 1000) {
      this.#pruneTraceSpans();
      this.#traceWritesSincePrune = 0;
    }
  }

  recordSpans(spans: TraceSpan[]): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const statement = this
        .#statement(`INSERT OR IGNORE INTO trace_spans(span_id, trace_id, parent_span_id, name, started_at, ended_at, attributes)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const span of spans)
        statement.run(
          span.spanId,
          span.traceId,
          span.parentSpanId ?? null,
          span.name,
          span.startedAt,
          span.endedAt,
          span.attributes ? JSON.stringify(span.attributes) : null,
        );
      this.#traceWritesSincePrune += spans.length;
      if (this.#traceWritesSincePrune >= 1000) {
        this.#pruneTraceSpans();
        this.#traceWritesSincePrune = 0;
      }
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * 每千次写入清理一次，按接收顺序保留十万条；峰值不超过十万零九百九十九条。
   * 使用 rowid 顺序扫描，避免每次写入按客户端时间全表排序，也不信任客户端未来时间。
   * 只清理诊断缓存，业务事件和任务快照不受影响。
   */
  #pruneTraceSpans(): void {
    const result = this.#statement(
      `DELETE FROM trace_spans WHERE rowid <= (
      SELECT rowid FROM trace_spans ORDER BY rowid DESC LIMIT 1 OFFSET ?
    )`,
    ).run(MAX_TRACE_SPANS);
    this.#tracePrunedSpans += Number(result.changes);
  }

  traceSpans(traceId: string, limit = 1000): TraceSpan[] {
    const rows = this.#statement(
      `SELECT trace_id, span_id, parent_span_id, name, started_at, ended_at, attributes
      FROM trace_spans WHERE trace_id = ? ORDER BY rowid ASC LIMIT ?`,
    ).all(traceId, Math.max(1, Math.min(1000, Math.trunc(limit)))) as Array<{
      trace_id: string;
      span_id: string;
      parent_span_id: string | null;
      name: string;
      started_at: string;
      ended_at: string;
      attributes: string | null;
    }>;
    return rows.map((row) => ({
      traceId: row.trace_id,
      spanId: row.span_id,
      ...(row.parent_span_id ? { parentSpanId: row.parent_span_id } : {}),
      name: row.name,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      ...(row.attributes
        ? { attributes: JSON.parse(row.attributes) as Record<string, string> }
        : {}),
    }));
  }

  metrics(): {
    eventCount: number;
    taskCount: number;
    traceSpanCount: number;
    archivedRecordCount: number;
    suppressedTaskCount: number;
    tracePrunedSpans: number;
    cursor: number;
  } {
    // Read the external version BEFORE counting: a concurrent commit can cause
    // an extra refresh, but must never tag old counts with a newer version.
    // Our own commits do not change data_version; insert invalidates explicitly.
    const { data_version: dataVersion } = this.#statement(
      "PRAGMA data_version",
    ).get() as {
      data_version: number;
    };
    if (
      !this.#businessMetrics ||
      this.#businessMetrics.dataVersion !== dataVersion
    ) {
      const row = this.#statement(
        `SELECT
        (SELECT COUNT(*) FROM task_events) AS event_count,
        (SELECT COUNT(*) FROM tasks) AS task_count,
        (SELECT COALESCE(MAX(sequence), 0) FROM task_events) AS cursor`,
      ).get() as { event_count: number; task_count: number; cursor: number };
      this.#businessMetrics = {
        eventCount: Number(row.event_count),
        taskCount: Number(row.task_count),
        cursor: Number(row.cursor),
        dataVersion,
      };
    }
    const trace = this.#statement(
      "SELECT COUNT(*) AS count FROM trace_spans",
    ).get() as {
      count: number;
    };
    const records = this.#statement(
      `SELECT
        (SELECT COUNT(*) FROM record_archive WHERE expires_at > ?) AS archived,
        (SELECT COUNT(*) FROM record_suppressions) AS suppressed`,
    ).get(new Date().toISOString()) as { archived: number; suppressed: number };
    return {
      eventCount: this.#businessMetrics.eventCount,
      taskCount: this.#businessMetrics.taskCount,
      traceSpanCount: Number(trace.count),
      archivedRecordCount: Number(records.archived),
      suppressedTaskCount: Number(records.suppressed),
      tracePrunedSpans: this.#tracePrunedSpans,
      cursor: this.#businessMetrics.cursor,
    };
  }

  currentTasks(): TaskSnapshot[] {
    if (this.#cachedTasks) return this.#cachedTasks;
    const tasks = (
      this.#statement(
        "SELECT snapshot FROM tasks ORDER BY updated_at DESC, server_sequence DESC",
      ).all() as Array<{ snapshot: string }>
    ).map((row) => JSON.parse(row.snapshot) as TaskSnapshot);
    freezeJson(tasks);
    this.#cachedTasks = tasks;
    return tasks;
  }

  cursor(): number {
    const row = this.#statement(
      "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM task_events",
    ).get() as { sequence: number };
    return Number(row.sequence);
  }

  #eventFromRow(row: EventRow): ServerEvent {
    return {
      sequence: Number(row.sequence),
      deviceId: row.device_id,
      localSequence: Number(row.local_sequence),
      occurredAt: row.occurred_at,
      trace: {
        traceId: row.trace_id,
        spanId: row.span_id,
        ...(row.parent_span_id ? { parentSpanId: row.parent_span_id } : {}),
      },
      task: JSON.parse(row.snapshot) as TaskSnapshot,
    };
  }
}
