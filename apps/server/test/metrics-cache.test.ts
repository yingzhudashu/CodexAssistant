import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import type { IngestEvent } from "@codex-assistant/protocol";
import { expect, it, vi } from "vitest";
import { TaskDatabase } from "../src/database.js";

it("keeps business metrics correct across commits, retries, rollback, external writes and reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-metrics-test-"));
  const path = join(directory, "state.sqlite");
  let database = new TaskDatabase(path);
  const external = new DatabaseSync(path);
  const event: IngestEvent = {
    protocolVersion: "codex-assistant.v3",
    deviceId: "synthetic",
    localSequence: 1,
    occurredAt: "2026-12-10T00:00:00.000Z",
    trace: { traceId: "1".repeat(32), spanId: "2".repeat(16) },
    task: {
      id: "task",
      title: "synthetic",
      status: "running",
      runtimeStatus: "active",
      activeFlags: [],
      freshness: "fresh",
      source: "thread",
      plan: [],
      updatedAt: "2026-12-10T00:00:00.000Z",
      changedAt: "2026-12-10T00:00:00.000Z",
    },
  };
  const compare = () => {
    const row = external
      .prepare(
        "SELECT (SELECT COUNT(*) FROM task_events) AS events, (SELECT COUNT(*) FROM tasks) AS tasks, (SELECT COUNT(*) FROM trace_spans) AS spans, (SELECT COALESCE(MAX(sequence),0) FROM task_events) AS cursor",
      )
      .get()!;
    expect(database.metrics()).toMatchObject({
      eventCount: row.events,
      taskCount: row.tasks,
      traceSpanCount: row.spans,
      cursor: row.cursor,
    });
  };
  try {
    compare();
    database.insert(event);
    compare();
    const get = vi.spyOn(StatementSync.prototype, "get");
    const sql = () => get.mock.contexts.map((statement) => statement.sourceSQL);
    database.metrics();
    expect(
      sql().some((value) => value.includes("COUNT(*) FROM task_events")),
    ).toBe(false);
    database.insert(event);
    database.recordSpan({
      ...event.trace,
      name: "synthetic",
      startedAt: event.occurredAt,
      endedAt: event.occurredAt,
    });
    expect(() =>
      database.insert({
        ...event,
        deviceId: null as unknown as string,
        localSequence: 2,
      }),
    ).toThrow();
    compare();
    get.mockRestore();
    const value = database.metrics();
    value.eventCount = -1;
    value.cursor = -1;
    compare();
    database.insert({ ...event, localSequence: 2 });
    compare();
    external.exec("DELETE FROM task_events WHERE sequence=1");
    compare();
    const other = new TaskDatabase(path);
    try {
      other.insert({
        ...event,
        localSequence: 3,
        task: { ...event.task, id: "other" },
      });
    } finally {
      other.close();
    }
    compare();
    database.recordSpans(
      Array.from({ length: 1001 }, (_, index) => ({
        traceId: "3".repeat(32),
        spanId: String(index),
        name: "batch",
        startedAt: event.occurredAt,
        endedAt: event.occurredAt,
      })),
    );
    compare();
    database.close();
    database = new TaskDatabase(path);
    compare();
  } finally {
    vi.restoreAllMocks();
    external.close();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});
