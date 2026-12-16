/**
 * The task tools on the pi engine (option1-rewrite.md slice 29): a pi node calls them through the
 * `ToolRouter` over the SQLite tree store, and they write the same project tasks a Durable thread
 * sees, because tasks are project documents behind the one `TaskService`.
 */
import {
  FILE_TASK_TOOL_NAME,
  FileTaskResultSchema,
  LINK_BLOCKER_TOOL_NAME,
  SEARCH_TASKS_TOOL_NAME,
  SearchTasksResultSchema,
  TAKE_TASK_TOOL_NAME,
  UPDATE_TASK_TOOL_NAME,
} from "@pi-canopy/shared/tasks/task-tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryNodeEngine } from "@/features/engine/ports/testing/memory-ports";
import type { CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import { ToolRouter } from "@/features/engine/tools/tool-router";
import { sqliteToolCallLog } from "@/features/pi-trees/tool-call-log";
import type { TreeRows } from "@/features/pi-trees/tree-rows";
import { sqliteTreeStore } from "@/features/pi-trees/tree-store-sqlite";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { addProject, bootTasksServer, type TasksServer } from "./testing/tasks-server";

let dir: string;
let booted: TasksServer;
let rows: TreeRows;
let router: ToolRouter;
let projectId: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-tools-pi-");
  booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
  projectId = (await addProject(booted, dir)).id;
  const store = booted.engine.store();
  rows = booted.piTrees.rows();
  const trees = sqliteTreeStore({ store, rows, now: () => 1 });
  router = new ToolRouter({
    store: trees,
    engine: memoryNodeEngine(),
    log: sqliteToolCallLog({ store, trees, now: () => 1 }),
    toolsFor: () => booted.tasks.tools(),
  });
});

afterEach(async () => {
  await booted.server.close();
  await removeDir(dir);
});

function piNode(project = projectId): string {
  return rows.createTree({
    projectId: project,
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Root" },
  }).root.id;
}

function call(nodeId: string, toolCallId: string, name: string, rawArgs: unknown) {
  return router.call({ name, rawArgs, call: { nodeId, toolCallId, now: () => 1 } });
}

const text = (result: CanopyToolResult) =>
  result.content.map((part) => (part.type === "text" ? part.text : "")).join("");

describe("task tools on a pi node", () => {
  it("files once per tool call, even when the call is replayed", async () => {
    const nodeId = piNode();
    const args = { title: "Flaky login test", body: "Fails one run in ten.", kind: "bug" };

    const first = await call(nodeId, "c1", FILE_TASK_TOOL_NAME, args);
    const replayed = await call(nodeId, "c1", FILE_TASK_TOOL_NAME, args);

    expect(first.isError).toBe(false);
    expect(replayed).toEqual(first);
    const filed = FileTaskResultSchema.parse(first.details);
    expect(filed.outcome).toBe("filed");
    expect(
      booted.tasks
        .store()
        .list(projectId)
        .map((task) => task.title),
    ).toEqual(["Flaky login test"]);
  });

  it("searches, links, takes and updates the project's tasks", async () => {
    const nodeId = piNode();
    await call(nodeId, "f1", FILE_TASK_TOOL_NAME, {
      title: "Add retry",
      body: "Retry once.",
      kind: "feature",
    });
    await call(nodeId, "f2", FILE_TASK_TOOL_NAME, {
      title: "Fix the cache key",
      body: "Key misses the user.",
      kind: "bug",
      distinct: true,
      reason: "different area",
    });
    const [retry, cache] = booted.tasks.store().list(projectId);

    const linked = await call(nodeId, "l1", LINK_BLOCKER_TOOL_NAME, {
      task: retry!.slug,
      blockedBy: cache!.slug,
    });
    expect(text(linked)).toBe(`${retry!.slug} now waits on ${cache!.slug} (waiting).`);

    const search = await call(nodeId, "s1", SEARCH_TASKS_TOOL_NAME, {});
    const found = SearchTasksResultSchema.parse(search.details).tasks;
    expect(found.map((task) => [task.slug, task.unblocks])).toEqual([
      [cache!.slug, 1],
      [retry!.slug, 0],
    ]);

    const taken = await call(nodeId, "t1", TAKE_TASK_TOOL_NAME, { task: cache!.slug });
    expect(text(taken)).toBe(`This thread has taken ${cache!.slug}.`);
    expect(booted.tasks.store().get(cache!.id)?.takenBy).toBe(nodeId);

    const updated = await call(nodeId, "u1", UPDATE_TASK_TOOL_NAME, { tags: ["cache"] });
    expect(text(updated)).toBe(`Updated ${cache!.slug}.`);
    expect(booted.tasks.store().get(cache!.id)?.tags).toEqual(["cache"]);
  });

  it("keeps one holder per task across nodes", async () => {
    const first = piNode();
    const second = piNode();
    await call(first, "f1", FILE_TASK_TOOL_NAME, {
      title: "Shared work",
      body: "Both want it.",
      kind: "feature",
      take: true,
    });
    const [task] = booted.tasks.store().list(projectId);

    const refused = await call(second, "t1", TAKE_TASK_TOOL_NAME, { task: task!.slug });

    expect(refused.isError).toBe(true);
    expect(booted.tasks.store().get(task!.id)?.takenBy).toBe(first);
  });

  it("refuses a closed node", async () => {
    const nodeId = piNode();
    await call(nodeId, "f1", FILE_TASK_TOOL_NAME, {
      title: "Late",
      body: "Too late.",
      kind: "bug",
    });
    const [task] = booted.tasks.store().list(projectId);
    rows.setStatus(nodeId, "closed");

    const refused = await call(nodeId, "t1", TAKE_TASK_TOOL_NAME, { task: task!.slug });

    expect(text(refused)).toBe("not_found: No such thread");
  });
});
