/**
 * Tracker FR-R10: the background model call sets title, kind and tags of a task filed from text,
 * keeps the placeholders when it fails, and skips each field edited first.
 */
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { type GenerateTaskFields, createTaskNamer, parseTaskFields } from "./task-fields";
import { createTaskService, type TaskService } from "./task-service";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

const MODEL: ModelRef = { provider: "faux", id: "faux-1" };
const REPLY = JSON.stringify({
  title: "Graph cards overlap after resize",
  kind: "bug",
  tags: ["Graph Layout", "ui"],
});
const silent = { debug: () => undefined };

let dir: string;
const open: TasksServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-fields-");
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

/**
 * A service on the booted server's task store whose `createFromText` starts a namer with
 * `generate`. Returns the namer's `done` promises so a test can wait for them.
 */
async function serviceWith(generate: GenerateTaskFields) {
  const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
  open.push(booted);
  const project = await addProject(booted, dir);
  const runs: Promise<void>[] = [];
  let service: TaskService | undefined;
  const namer = createTaskNamer({
    generate,
    model: () => MODEL,
    apply: (input) => service!.applyModelFields(input),
    log: silent,
  });
  service = createTaskService({
    store: booted.tasks.store(),
    projectExists: () => true,
    thread: () => undefined,
    nameTask: (input) => {
      const run = namer(input);
      runs.push(run.done);
      return run;
    },
  });
  const create = async (text: string, kind?: "feature", priority?: "high") => {
    const result = await service!.createFromText({
      requestId: nextRequestId(),
      projectId: project.id,
      text,
      priority,
      ...(kind === undefined ? {} : { kind }),
    });
    if (result.kind !== "ok") throw new Error(result.message);
    return result.task;
  };
  return { service, create, settled: () => Promise.all(runs), store: booted.tasks.store() };
}

describe("parseTaskFields", () => {
  it("reads strict JSON, also inside a code fence, and normalises tags", () => {
    expect(parseTaskFields(REPLY)).toEqual({
      title: "Graph cards overlap after resize",
      kind: "bug",
      tags: ["graph-layout", "ui"],
    });
    expect(parseTaskFields("```json\n" + REPLY + "\n```")?.kind).toBe("bug");
  });

  it("rejects prose, a bad kind, and an empty title", () => {
    expect(parseTaskFields("Graph cards overlap")).toBeUndefined();
    expect(
      parseTaskFields(JSON.stringify({ title: "x", kind: "chore", tags: [] })),
    ).toBeUndefined();
    expect(parseTaskFields(JSON.stringify({ title: " ", kind: "bug" }))).toBeUndefined();
  });
});

describe("model fields for a task from text (FR-R10)", () => {
  it("sets title, kind and tags when the call succeeds", async () => {
    const seen: string[] = [];
    const { create, settled, store } = await serviceWith(({ model, text }) => {
      expect(model).toEqual(MODEL);
      seen.push(text);
      return Promise.resolve(REPLY);
    });
    const task = await create("cards overlap\n\nResize the window and they overlap.");
    expect(task).toMatchObject({ title: "cards overlap", kind: "question", tags: [] });
    await settled();
    expect(seen).toEqual(["cards overlap\n\nResize the window and they overlap."]);
    expect(store.get(task.id)).toMatchObject({
      title: "Graph cards overlap after resize",
      kind: "bug",
      tags: ["graph-layout", "ui"],
      // The slug stays: agents may already reference it.
      slug: task.slug,
    });
  });

  it("keeps the priority the user chose: the model call never sets or clears it", async () => {
    const { create, settled, store } = await serviceWith(() => Promise.resolve(REPLY));
    const withPriority = await create("cards overlap", undefined, "high");
    const without = await create("other placeholder");
    await settled();
    expect(store.get(withPriority.id)).toMatchObject({ kind: "bug", priority: "high" });
    expect(store.get(without.id)).not.toHaveProperty("priority");
  });

  it("keeps a kind the caller chose: Improve's feature task stays a feature (FR-I2)", async () => {
    const { create, settled, store } = await serviceWith(() => Promise.resolve(REPLY));
    const task = await create("cards overlap", "feature");
    await settled();
    expect(store.get(task.id)).toMatchObject({
      title: "Graph cards overlap after resize",
      kind: "feature",
      tags: ["graph-layout", "ui"],
    });
  });

  it("keeps the placeholders when the call fails or the reply is not JSON", async () => {
    const replies = [
      () => Promise.reject(new Error("model down")),
      () => Promise.resolve("A nice title"),
    ];
    const { create, settled, store } = await serviceWith(() => replies.shift()!());
    const failed = await create("first placeholder");
    const prose = await create("second placeholder");
    await settled();
    expect(store.get(failed.id)).toMatchObject({ title: "first placeholder", kind: "question" });
    expect(store.get(prose.id)).toMatchObject({ title: "second placeholder", kind: "question" });
  });

  it("skips the title the user edited first; kind and tags still change", async () => {
    let reply: (text: string) => void = () => undefined;
    const pending = new Promise<string>((resolve) => {
      reply = resolve;
    });
    const { service, create, settled, store } = await serviceWith(() => pending);
    const task = await create("cards overlap");
    const edited = await service.patch({
      requestId: nextRequestId(),
      taskId: task.id,
      edit: { title: "My own title" },
    });
    expect(edited.kind).toBe("ok");
    reply(REPLY);
    await settled();
    expect(store.get(task.id)).toMatchObject({
      title: "My own title",
      kind: "bug",
      tags: ["graph-layout", "ui"],
    });
  });
});
