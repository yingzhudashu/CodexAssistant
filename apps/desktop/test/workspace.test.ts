import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { TaskStatusSchema } from "@codex-assistant/protocol";

it("allows local sending during cloud sync/offline and preserves a draft while the workstation is not ready", async () => {
  const handlers = new Map<string, (event: unknown) => Promise<void>>();
  let ready = true;
  let syncListener: (status: string) => Promise<void> = async () => {};
  const send = vi.fn(async () => ({ status: "started" }));
  const root = {
    innerHTML: "",
    querySelectorAll: (selector: string) =>
      selector === "#message-form"
        ? [
            {
              addEventListener: (
                _: string,
                handler: (event: unknown) => Promise<void>,
              ) => handlers.set("send", handler),
            },
          ]
        : [],
    insertAdjacentHTML: () => {},
  };
  const context = createContext({
    document: {
      querySelector: () => root,
      documentElement: { dataset: {} },
      activeElement: null,
      addEventListener: () => {},
    },
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    window: {
      addEventListener: () => {},
      renderRichText: (value: string) => `<p>${value}</p>`,
      interactionForms: { render: () => "", bind: () => {} },
      codexAssistant: {
        getInteractions: async () => [],
        getConnection: async () => ({ configured: true }),
        getTasks: async () => [
          {
            id: "task",
            title: "任务",
            status: "running",
            freshness: "fresh",
            plan: [],
          },
        ],
        getSyncStatus: async () => "syncing",
        getWorkstationStatus: async () => ({
          ready,
          desktopControlConnected: false,
        }),
        onTasks: () => {},
        onSyncStatus: (fn: typeof syncListener) => {
          syncListener = fn;
        },
        sendTaskMessage: send,
        onMobileRelayStatus: () => {},
      },
    },
  });
  runInContext(
    await readFile(
      new URL("../src/renderer/content-renderer.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  runInContext(
    await readFile(
      new URL("../src/renderer/workspace.js", import.meta.url),
      "utf8",
    ),
    context,
  );
  await vi.waitFor(() => expect(root.innerHTML).toContain("任务工作台"));
  expect(root.innerHTML).toContain("任务更新于");
  expect(root.innerHTML).toContain("freshness fresh");
  const highlighted = runInContext(
    `s.tasks[0].title = "任务 <script> [测试]"; s.loaded = true; s.query = "["; list()`,
    context,
  ) as string;
  expect(highlighted).toContain("1 项");
  expect(highlighted).toContain("任务 &lt;script&gt; <mark>[</mark>测试]");
  expect(highlighted).not.toContain("<script>");
  const noMatch = runInContext(`s.query = "不存在"; list()`, context) as string;
  expect(noMatch).toContain("没有匹配“不存在”的任务");
  const statusMatch = runInContext(`s.query = "进行中"; list()`, context) as string;
  expect(statusMatch).toContain('<mark>进行中</mark>');
  runInContext(`s.query = ""; s.tasks[0].title = "任务"`, context);
  runInContext(
    "s.page='connection';s.desktopControlConnected=true;render()",
    context,
  );
  expect(root.innerHTML).toContain("手机消息转发");
  expect(root.innerHTML).toContain("工作站控制通道已连接");
  runInContext(
    "s.page='tasks';s.selected='task';s.tab='message';s.draft.set('task','继续');render()",
    context,
  );
  for (const cloudStatus of ["syncing", "offline"]) {
    await syncListener(cloudStatus);
    expect(root.innerHTML).not.toContain('id="send" class="primary" disabled');
    expect(root.innerHTML).not.toContain("本机 Codex 服务尚未就绪");
  }
  ready = false;
  await syncListener("connected");
  expect(root.innerHTML).toContain('id="send" class="primary" disabled');
  await handlers.get("send")?.({ preventDefault() {} });
  expect(send).not.toHaveBeenCalled();
  expect(runInContext("s.draft.get('task')", context)).toBe("继续");
  ready = true;
  await syncListener("syncing");
  await handlers.get("send")?.({ preventDefault() {} });
  expect(send).toHaveBeenCalledExactlyOnceWith({
    threadId: "task",
    text: "继续",
  });
  expect(runInContext("s.draft.has('task')", context)).toBe(false);
  expect(root.innerHTML).toContain(
    "工作站已接受消息；任务状态不会由发送回执自动更新，请查看回合摘要。",
  );
  runInContext(`s.draft.set("task", "待核实的消息"); render()`, context);
  send.mockRejectedValueOnce(new Error("synthetic route timeout"));
  await handlers.get("send")?.({ preventDefault() {} });
  expect(send).toHaveBeenCalledTimes(2);
  expect(runInContext("s.draft.get('task')", context)).toBe("待核实的消息");
  expect(root.innerHTML).toContain(
    "草稿已保留，请先刷新回合摘要核实，避免重复发送。",
  );

  const rendered = runInContext(
    `
    const media = { id: "${"a".repeat(32)}", name: "turn.png", mimeType: "image/png", byteLength: 3, status: "ready" };
    s.detail = { turns: [{ id: "turn-1", status: "completed", items: [{ type: "assistantMessage", text: "完成" }], mobileMedia: [media] }], media: [media] };
    s.page = "tasks"; s.selected = "task"; s.tab = "history"; render(); root.innerHTML;
  `,
    context,
  ) as string;
  expect(rendered).toContain("turn.png");
  expect(rendered.match(/data-media-id=/g)).toHaveLength(1);
});

it("keeps Windows and Android task filter names and order identical to the four-state protocol", async () => {
  const desktop = await readFile(
    new URL("../src/renderer/workspace.js", import.meta.url),
    "utf8",
  );
  const labels = runInContext(
    `(${desktop.match(/const labels = ({[\s\S]*?});/)![1]})`,
    createContext(),
  );
  expect(Object.keys(labels).sort()).toEqual(
    TaskStatusSchema.anyOf.map((status) => status.const).sort(),
  );
  const android = await readFile(
    new URL(
      "../../../android/app/src/main/java/site/codexassistant/TaskPresentation.kt",
      import.meta.url,
    ),
    "utf8",
  );
  const filters = [
    ...android
      .match(/val taskStatusFilters\s*=\s*listOf\(([\s\S]*?)\n\s*\)/)![1]
      .matchAll(/"([a-z_]+)" to "([^"]+)"/g),
  ].map((row) => [row[1], row[2]]);
  expect(filters).toEqual([["all", "全部"], ...Object.entries(labels)]);
});
