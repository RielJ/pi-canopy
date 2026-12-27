/** The task tools but `file_task`, on a server with the fake harness. */
import { join } from "node:path";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadRoleSchema } from "@/features/trees/roles/roles";
import { toolNamesFor } from "@/features/trees/tools/tool-list";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createTaskTools, type TaskToolName } from "../task-tools";
import { bootTasks, nextRequestId, startThread, type TasksTestServer } from "../testing";

let dir: string;
let repo: TempRepo;
let app: TasksTestServer;
let headId: string;

async function newRepo(name: string): Promise<TempRepo> {
  const made = await createTempRepo(join(dir, "work", name));
  await made.write("README.md", "one\n");
  made.commit("first");
  return made;
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-task-tools-");
  repo = await newRepo("repo");
  app = await bootTasks({ dir, repoPath: repo.path });
  headId = await startThread({ app });
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const service = () => app.tasks.service();

function createTask(text: string, projectId = app.projectId): TaskRow {
  const made = service().createFromText({ requestId: nextRequestId(), projectId, text });
  if (made.kind === "error") throw new Error(made.message);
  return made.task;
}

function taskNow(id: string): TaskRow {
  const row = service().store.row(id);
  if (row === undefined) throw new Error(`no task ${id}`);
  return row;
}

let calls = 0;
function run(
  name: TaskToolName,
  input: Readonly<Record<string, string | string[]>>,
  { threadId = headId, callId = `call-${(calls += 1)}` } = {},
) {
  const { records } = app.trees.parts();
  const call = createTaskTools({ records, tasks: service })[name].prepare(input);
  if (call.kind === "invalid") throw new Error(call.message);
  return call.run({ threadId, key: `${threadId}:${callId}` }).result;
}

async function otherProject(): Promise<string> {
  const { path } = await newRepo("other");
  const res = await app.call("POST", "/projects", { requestId: nextRequestId(), path });
  return ProjectResponseSchema.parse(res.json).project.id;
}

describe("task tools", () => {
  it("are given to every role, as head and below", () => {
    for (const role of ThreadRoleSchema.options) {
      for (const isHead of [true, false]) {
        expect(toolNamesFor({ role, isHead })).toEqual(
          expect.arrayContaining([
            "search_tasks",
            "file_task",
            "link_blocker",
            "update_task",
            "take_task",
            "close_task",
          ]),
        );
      }
    }
  });

  it("run from a node's session", async () => {
    const task = createTask("Cards overlap");
    app.fake.script([
      {
        steps: [
          {
            kind: "toolCall",
            name: "take_task",
            toolKind: "other",
            paths: [],
            args: { task: task.slug },
            output: "",
          },
        ],
        usage: null,
      },
    ]);
    const sent = await app.call("POST", `/threads/${headId}/messages`, {
      requestId: nextRequestId(),
      text: "Take it",
    });
    expect(sent.status).toBe(200);
    await vi.waitFor(() => expect(taskNow(task.id).takenBy).toBe(headId));
  });

  it("search_tasks lists only this project's open tasks, most unblocks first", async () => {
    const leaf = createTask("Leaf task\n\nbody");
    const cause = createTask("Root cause task\n\nbody");
    const done = createTask("Old task");
    service().close({ requestId: nextRequestId(), taskId: done.id, closed: "done" });
    createTask("Elsewhere task", await otherProject());
    expect(run("link_blocker", { task: leaf.slug, blockedBy: cause.slug })).toEqual({
      kind: "ok",
      text: `${leaf.slug} now waits on ${cause.slug} (waiting).`,
    });
    const leafLine = `- ${leaf.slug} [question, waiting]: Leaf task`;
    expect(run("search_tasks", {}).text).toBe(
      `- ${cause.slug} [question, ready, unblocks 1]: Root cause task\n${leafLine}`,
    );
    expect(run("search_tasks", { query: "leaf", state: "waiting" }).text).toBe(leafLine);
    expect(run("search_tasks", { query: "elsewhere" }).text).toBe("No open tasks match.");
  });

  it("link_blocker refuses a cycle, an unknown slug and another project's task", async () => {
    const a = createTask("First task");
    const b = createTask("Second task");
    const foreign = createTask("Elsewhere task", await otherProject());
    expect(run("link_blocker", { task: a.slug, blockedBy: b.slug }).kind).toBe("ok");
    const refused = (task: string, blockedBy: string) => {
      const result = run("link_blocker", { task, blockedBy });
      expect(result.kind).toBe("error");
      return result.text;
    };
    expect(refused(b.slug, a.slug)).toMatch(/^cycle: /);
    expect(refused(a.slug, "no-such-task")).toMatch(/^unknown_task: /);
    expect(refused(a.slug, foreign.slug)).toMatch(/^unknown_task: /);
    expect(taskNow(a.id).blockedBy).toEqual([b.id]);
  });

  it("update_task edits the taken task only, and once per call", () => {
    const task = createTask("First task");
    const refused = run("update_task", { body: "New" });
    expect(refused.kind).toBe("error");
    expect(refused.text).toMatch(/^no_taken_task: /);
    expect(run("take_task", { task: task.slug }).kind).toBe("ok");

    const edit = { body: "Clearer body", tags: ["UI"], priority: "medium" };
    const first = run("update_task", edit, { callId: "edit" });
    expect(first).toEqual({ kind: "ok", text: `Updated ${task.slug}.` });
    expect(taskNow(task.id)).toMatchObject({
      body: "Clearer body",
      tags: ["ui"],
      priority: "medium",
    });

    // The user's later edit survives the replay.
    service().patch({ requestId: nextRequestId(), taskId: task.id, edit: { body: "Mine" } });
    expect(run("update_task", edit, { callId: "edit" })).toEqual(first);
    expect(taskNow(task.id).body).toBe("Mine");
    expect(() => run("update_task", {})).toThrow("change at least one");
  });

  it("take_task takes one open task of this project", async () => {
    const [mine, second, closed] = [
      createTask("First task"),
      createTask("Second task"),
      createTask("Closed task"),
    ];
    service().close({ requestId: nextRequestId(), taskId: closed.id, closed: "dropped" });
    const foreign = createTask("Elsewhere task", await otherProject());
    const other = await startThread({ app });
    const code = (slug: string, threadId = headId) => {
      const result = run("take_task", { task: slug }, { threadId });
      return result.kind === "ok" ? "ok" : result.text.split(":", 1)[0];
    };
    expect(code(foreign.slug)).toBe("unknown_task");
    expect(code(closed.slug)).toBe("task_closed");
    expect(code(mine.slug)).toBe("ok");
    const taken = taskNow(mine.id);
    expect(taken).toMatchObject({ takenBy: headId, state: "taken" });
    expect(code(mine.slug)).toBe("ok");
    expect(taskNow(mine.id)).toEqual(taken);
    expect(code(second.slug)).toBe("has_task");
    expect(code(mine.slug, other)).toBe("task_taken");
  });

  it("close_task marks a task Done with its note, also one another thread took", async () => {
    const task = createTask("First task");
    const next = createTask("Second task");
    expect(run("link_blocker", { task: next.slug, blockedBy: task.slug }).kind).toBe("ok");
    const holder = await startThread({ app });
    expect(run("take_task", { task: task.slug }, { threadId: holder }).kind).toBe("ok");

    const args = { task: task.slug, note: "Fixed in abc1234; the new test passes." };
    const closed = run("close_task", args, { callId: "close" });
    expect(closed).toEqual({ kind: "ok", text: `Closed ${task.slug} as done.` });
    const body = "First task\n\n**Closed by an agent:** Fixed in abc1234; the new test passes.";
    expect(taskNow(task.id)).toMatchObject({ state: "done", takenBy: holder, body });
    expect(taskNow(next.id).state).toBe("ready");

    // Closing it again adds no second note.
    expect(run("close_task", args).text).toBe(`${task.slug} is already done.`);
    expect(taskNow(task.id).body).toBe(body);

    // The user's reopening survives the replay.
    service().reopen({ requestId: nextRequestId(), taskId: task.id });
    expect(run("close_task", args, { callId: "close" })).toEqual(closed);
    expect(taskNow(task.id).closed).toBeNull();
  });

  it("close_task refuses a dropped task, another project's task and an empty note", async () => {
    const dropped = createTask("Dropped task");
    service().close({ requestId: nextRequestId(), taskId: dropped.id, closed: "dropped" });
    const foreign = createTask("Elsewhere task", await otherProject());
    expect(run("close_task", { task: dropped.slug, note: "Fixed" }).text).toMatch(/^task_closed: /);
    expect(run("close_task", { task: foreign.slug, note: "Fixed" }).text).toMatch(
      /^unknown_task: /,
    );
    expect(taskNow(dropped.id).closed).toBe("dropped");
    expect(taskNow(foreign.id).closed).toBeNull();
    expect(() => run("close_task", { task: dropped.slug, note: " " })).toThrow(/note/);
  });
});
