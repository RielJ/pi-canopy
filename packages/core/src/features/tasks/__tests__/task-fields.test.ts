/**
 * Tracker FR-R10: the background model call sets title, kind and tags of a task filed from text,
 * keeps the placeholders when it fails, and skips each field edited first.
 */
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { err, ok } from "@/features/harness/port/result";
import { openStore, type Store } from "@/features/store/store";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createTaskNamer, parseTaskFields } from "../task-fields";
import { createTaskService, type TaskService } from "../task-service";
import { createTaskStore, type TaskStore } from "../task-store";

const REPLY = JSON.stringify({
  title: "Graph cards overlap after resize",
  kind: "bug",
  tags: ["Graph Layout", "ui"],
});
const silent = { debug: () => undefined };

let dir: string;
let store: Store;
let tasks: TaskStore;
let requests = 0;
const requestId = (): string => `fields-${(requests += 1)}`;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-fields-");
  store = await openStore({ path: join(dir, "canopy.sqlite") });
  tasks = createTaskStore({ store });
});

afterEach(async () => {
  store.close();
  await removeDir(dir);
});

/** A service whose `createFromText` starts a namer that gets its reply from `reply`. */
function serviceWith(reply: () => Promise<string>) {
  const runs: Promise<void>[] = [];
  const holder: { service?: TaskService } = {};
  const namer = createTaskNamer({
    oneShot: async () => {
      try {
        return ok(await reply());
      } catch {
        return err({ reason: "failed", message: "model down" });
      }
    },
    apply: (input) => holder.service!.applyModelFields(input),
    log: silent,
    signal: new AbortController().signal,
  });
  const service = createTaskService({
    store: tasks,
    projectExists: () => true,
    threadExists: () => true,
    nameTask: (input) => {
      const run = namer(input);
      runs.push(run.done);
      return run;
    },
  });
  holder.service = service;
  const create = (text: string, more: { kind?: "feature"; priority?: "high" } = {}) => {
    const result = service.createFromText({
      requestId: requestId(),
      projectId: "project",
      text,
      ...more,
    });
    if (result.kind !== "ok") throw new Error(result.message);
    return result.task;
  };
  return { service, create, settled: () => Promise.all(runs) };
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
    const { create, settled } = serviceWith(() => Promise.resolve(REPLY));
    const task = create("cards overlap\n\nResize the window and they overlap.");
    expect(task).toMatchObject({ title: "cards overlap", kind: "question", tags: [] });
    await settled();
    expect(tasks.get(task.id)).toMatchObject({
      title: "Graph cards overlap after resize",
      kind: "bug",
      tags: ["graph-layout", "ui"],
      // The slug stays: agents may already reference it.
      slug: task.slug,
    });
  });

  it("keeps the priority the user chose: the model call never sets or clears it", async () => {
    const { create, settled } = serviceWith(() => Promise.resolve(REPLY));
    const withPriority = create("cards overlap", { priority: "high" });
    const without = create("other placeholder");
    await settled();
    expect(tasks.get(withPriority.id)).toMatchObject({ kind: "bug", priority: "high" });
    expect(tasks.get(without.id)).not.toHaveProperty("priority");
  });

  it("keeps a kind the caller chose: Improve's feature task stays a feature (FR-I2)", async () => {
    const { create, settled } = serviceWith(() => Promise.resolve(REPLY));
    const task = create("cards overlap", { kind: "feature" });
    await settled();
    expect(tasks.get(task.id)).toMatchObject({
      title: "Graph cards overlap after resize",
      kind: "feature",
    });
  });

  it("keeps the placeholders when the call fails or the reply is not JSON", async () => {
    const replies = [
      () => Promise.reject(new Error("model down")),
      () => Promise.resolve("A nice title"),
    ];
    const { create, settled } = serviceWith(() => replies.shift()!());
    const failed = create("first placeholder");
    const prose = create("second placeholder");
    await settled();
    expect(tasks.get(failed.id)).toMatchObject({ title: "first placeholder", kind: "question" });
    expect(tasks.get(prose.id)).toMatchObject({ title: "second placeholder", kind: "question" });
  });

  it("skips the title the user edited first; kind and tags still change", async () => {
    let answer: (text: string) => void = () => undefined;
    const pending = new Promise<string>((resolve) => {
      answer = resolve;
    });
    const { service, create, settled } = serviceWith(() => pending);
    const task = create("cards overlap");
    const edited = service.patch({
      requestId: requestId(),
      taskId: task.id,
      edit: { title: "My own title" },
    });
    expect(edited.kind).toBe("ok");
    answer(REPLY);
    await settled();
    expect(tasks.get(task.id)).toMatchObject({
      title: "My own title",
      kind: "bug",
      tags: ["graph-layout", "ui"],
    });
  });
});
