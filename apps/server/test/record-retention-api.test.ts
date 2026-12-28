import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  RecordArchiveClearResponseSchema,
  RecordArchiveResponseSchema,
  RecordDeleteResponseSchema,
  RecordRestoreResponseSchema,
  parseStrict,
} from "@codex-assistant/protocol";
import { createApp } from "../src/app.js";

const token = "codex-assistant-record-test-token";
const task = {
  id: "thread-record",
  title: "记录验收",
  status: "completed",
  runtimeStatus: "idle",
  activeFlags: [],
  freshness: "fresh",
  source: "thread",
  plan: [],
  updatedAt: "2026-12-28T08:00:00.000Z",
  changedAt: "2026-12-28T08:00:00.000Z",
};
const event = {
  protocolVersion: "codex-assistant.v4",
  deviceId: "record-test-device",
  localSequence: 1,
  occurredAt: task.updatedAt,
  trace: { traceId: "a".repeat(32), spanId: "b".repeat(16) },
  task,
};
const servers: Array<Awaited<ReturnType<typeof createApp>>> = [];
const directories: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

it("keeps server deletion independent, permits restore, and secures the record routes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codex-record-api-"));
  directories.push(directory);
  const server = await createApp({
    databasePath: join(directory, "state.sqlite"),
    accessToken: token,
    logger: false,
  });
  servers.push(server);
  const headers = { authorization: `Bearer ${token}` };

  expect(
    (
      await server.app.inject({
        method: "POST",
        url: "/codex-assistant/api/v4/events",
        headers,
        payload: event,
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await server.app.inject({
        method: "DELETE",
        url: `/codex-assistant/api/v4/tasks/${task.id}`,
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await server.app.inject({
        method: "GET",
        url: "/codex-assistant/api/v4/tasks",
        headers,
      })
    ).json().tasks,
  ).toEqual([task]);

  const deleted = await server.app.inject({
    method: "DELETE",
    url: `/codex-assistant/api/v4/tasks/${task.id}`,
    headers,
  });
  expect(parseStrict(RecordDeleteResponseSchema, deleted.json())).toBeDefined();
  expect(deleted.json()).toMatchObject({
    accepted: true,
    deleted: 1,
    recoverableForDays: 30,
  });
  expect(
    (
      await server.app.inject({
        method: "GET",
        url: "/codex-assistant/api/v4/tasks",
        headers,
      })
    ).json().tasks,
  ).toEqual([]);
  const archive = (
    await server.app.inject({
      method: "GET",
      url: "/codex-assistant/api/v4/records/archive",
      headers,
    })
  ).json().records;
  expect(archive).toMatchObject([{ taskId: task.id, reason: "deleted" }]);

  const restored = (
    await server.app.inject({
      method: "POST",
      url: `/codex-assistant/api/v4/records/archive/${archive[0].id}/restore`,
      headers,
    })
  ).json();
  expect(parseStrict(RecordRestoreResponseSchema, restored)).toBeDefined();
  expect(restored).toMatchObject({ accepted: true, task });
  expect(
    (
      await server.app.inject({
        method: "GET",
        url: "/codex-assistant/api/v4/tasks",
        headers,
      })
    ).json().tasks,
  ).toEqual([task]);

  const secondTask = { ...task, id: "thread-record-2", title: "第二条记录" };
  expect(
    (
      await server.app.inject({
        method: "POST",
        url: "/codex-assistant/api/v4/events",
        headers,
        payload: {
          ...event,
          localSequence: 2,
          trace: { traceId: "c".repeat(32), spanId: "d".repeat(16) },
          task: secondTask,
        },
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await server.app.inject({
        method: "DELETE",
        url: "/codex-assistant/api/v4/tasks",
        headers,
      })
    ).json(),
  ).toMatchObject({ accepted: true, deleted: 2, recoverableForDays: 30 });
  const firstPage = (
    await server.app.inject({
      method: "GET",
      url: "/codex-assistant/api/v4/records/archive?limit=1",
      headers,
    })
  ).json();
  expect(parseStrict(RecordArchiveResponseSchema, firstPage)).toBeDefined();
  expect(firstPage.records).toHaveLength(1);
  expect(firstPage.nextCursor).toBeTruthy();
  const secondPage = (
    await server.app.inject({
      method: "GET",
      url: `/codex-assistant/api/v4/records/archive?limit=1&beforeId=${firstPage.nextCursor}`,
      headers,
    })
  ).json();
  expect(secondPage.records).toHaveLength(1);
  expect(secondPage.nextCursor).toBeUndefined();

  const invalid = await server.app.inject({
    method: "POST",
    url: "/codex-assistant/api/v4/records/archive/0/restore",
    headers,
  });
  expect(invalid.statusCode).toBe(422);
  const cleared = (
    await server.app.inject({
      method: "DELETE",
      url: "/codex-assistant/api/v4/records/archive",
      headers,
    })
  ).json();
  expect(parseStrict(RecordArchiveClearResponseSchema, cleared)).toBeDefined();
  expect(cleared).toMatchObject({ accepted: true, permanentlyDeleted: 2 });
});
