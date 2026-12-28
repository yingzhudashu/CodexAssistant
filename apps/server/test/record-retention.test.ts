import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { TaskDatabase } from "../src/database.js";
import type { IngestEvent } from "@codex-assistant/protocol";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

function event(taskId: string, localSequence = 1): IngestEvent {
  const now = new Date().toISOString();
  return {
    protocolVersion: "codex-assistant.v4",
    deviceId: "retention-device",
    localSequence,
    occurredAt: now,
    trace: {
      traceId: localSequence.toString(16).padStart(32, "0"),
      spanId: localSequence.toString(16).padStart(16, "0"),
    },
    task: {
      id: taskId,
      title: `任务 ${taskId}`,
      status: "completed",
      runtimeStatus: "idle",
      activeFlags: [],
      freshness: "fresh",
      source: "thread",
      plan: [],
      updatedAt: now,
      changedAt: now,
    },
  };
}

it("archives deleted server records, suppresses re-ingest, and restores history", () => {
  const directory = mkdtemp;
  return directory(join(tmpdir(), "codex-record-delete-")).then((path) => {
    directories.push(path);
    const database = new TaskDatabase(join(path, "state.sqlite"));
    try {
      const original = event("thread-delete");
      database.insert(original);
      expect(database.deleteRecords(original.task.id)).toBe(1);
      expect(database.currentTasks()).toEqual([]);
      expect(database.eventsAfter(0)).toEqual([]);
      expect(database.metrics()).toMatchObject({ eventCount: 0, taskCount: 0 });

      expect(database.insert(original).duplicate).toBe(true);
      expect(
        database.insert({
          ...original,
          localSequence: 2,
          trace: { traceId: "f".repeat(32), spanId: "e".repeat(16) },
        }).duplicate,
      ).toBe(true);
      expect(database.currentTasks()).toEqual([]);

      const archive = database.archivedRecords()[0];
      expect(archive).toMatchObject({
        taskId: "thread-delete",
        reason: "deleted",
      });
      expect(database.metrics()).toMatchObject({
        archivedRecordCount: 1,
        suppressedTaskCount: 1,
      });
      expect(database.restoreArchivedRecord(archive!.id)).toEqual(
        original.task,
      );
      expect(database.currentTasks()).toEqual([original.task]);
      expect(database.eventsAfter(0)).toHaveLength(1);
      expect(database.archivedRecords()).toEqual([]);
      expect(database.metrics()).toMatchObject({
        archivedRecordCount: 0,
        suppressedTaskCount: 0,
      });
      expect(database.insert({ ...original, localSequence: 3 })).toMatchObject({
        duplicate: false,
      });
      expect(database.currentTasks()[0]?.id).toBe(original.task.id);
    } finally {
      database.close();
    }
  });
});

it("applies the 30-day active and recovery windows", () => {
  return mkdtemp(join(tmpdir(), "codex-record-expiry-")).then((path) => {
    directories.push(path);
    const database = new TaskDatabase(join(path, "state.sqlite"));
    try {
      database.insert(event("thread-expire"));
      const removalDate = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
      expect(database.expireRecords(removalDate)).toBe(1);
      const archive = database.archivedRecords()[0];
      expect(archive).toMatchObject({
        taskId: "thread-expire",
        reason: "retention",
      });
      expect(database.currentTasks()).toEqual([]);
      expect(
        database.expireRecords(new Date(Date.parse(archive!.expiresAt) + 1)),
      ).toBe(0);
      expect(database.archivedRecords()).toEqual([]);
      expect(database.restoreArchivedRecord(archive!.id)).toBeUndefined();
    } finally {
      database.close();
    }
  });
});

it("preserves and archives pre-existing schema-6 records on the one-time upgrade", () => {
  return mkdtemp(join(tmpdir(), "codex-record-migration-")).then((path) => {
    directories.push(path);
    const file = join(path, "state.sqlite");
    const raw = new DatabaseSync(file);
    const old = "2020-01-02T03:04:05.000Z";
    const snapshot = JSON.stringify({
      ...event("thread-historical").task,
      updatedAt: old,
      changedAt: old,
    });
    raw.exec(`
      CREATE TABLE devices (device_id TEXT PRIMARY KEY, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
      CREATE TABLE tasks (device_id TEXT NOT NULL, task_id TEXT NOT NULL, snapshot TEXT NOT NULL, changed_at TEXT NOT NULL, updated_at TEXT NOT NULL, server_sequence INTEGER NOT NULL, PRIMARY KEY(device_id,task_id));
      CREATE TABLE task_events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL, local_sequence INTEGER NOT NULL, task_id TEXT NOT NULL, occurred_at TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL, parent_span_id TEXT, snapshot TEXT NOT NULL, UNIQUE(device_id,local_sequence));
      CREATE TABLE trace_spans (span_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, parent_span_id TEXT, name TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT NOT NULL, attributes TEXT);
      PRAGMA user_version = 6;
    `);
    raw.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("legacy", old, old);
    raw
      .prepare("INSERT INTO tasks VALUES (?, ?, ?, ?, ?, ?)")
      .run("legacy", "thread-historical", snapshot, old, old, 1);
    raw
      .prepare("INSERT INTO task_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        1,
        "legacy",
        1,
        "thread-historical",
        old,
        "1".repeat(32),
        "2".repeat(16),
        null,
        snapshot,
      );
    raw.close();

    const database = new TaskDatabase(file);
    try {
      expect(database.currentTasks()).toEqual([]);
      expect(database.eventsAfter(0)).toEqual([]);
      expect(database.archivedRecords()).toMatchObject([
        { taskId: "thread-historical", reason: "retention" },
      ]);
      expect(
        database.restoreArchivedRecord(database.archivedRecords()[0]!.id),
      ).toMatchObject({
        id: "thread-historical",
        title: "任务 thread-historical",
      });
      expect(database.eventsAfter(0)).toHaveLength(1);
    } finally {
      database.close();
    }
  });
});

it("refuses unknown schemas without changing the existing database", () => {
  return mkdtemp(join(tmpdir(), "codex-record-schema-mismatch-")).then(
    (path) => {
      directories.push(path);
      const file = join(path, "state.sqlite");
      const raw = new DatabaseSync(file);
      raw.exec(
        "CREATE TABLE user_data (value TEXT NOT NULL); PRAGMA user_version = 5;",
      );
      raw.prepare("INSERT INTO user_data VALUES (?)").run("preserve-me");
      raw.close();

      expect(() => new TaskDatabase(file)).toThrow("SCHEMA_MISMATCH");
      const verify = new DatabaseSync(file);
      try {
        expect(
          (
            verify.prepare("SELECT value FROM user_data").get() as {
              value: string;
            }
          ).value,
        ).toBe("preserve-me");
        expect(
          (
            verify.prepare("PRAGMA user_version").get() as {
              user_version: number;
            }
          ).user_version,
        ).toBe(5);
      } finally {
        verify.close();
      }
    },
  );
});
