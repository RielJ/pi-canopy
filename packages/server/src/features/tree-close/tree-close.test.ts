/**
 * Close and Reopen a tree through the live server's composition (`composeFeatures`): what Close
 * changes and hides, the freeze inside a closed tree, and Reopen putting it all back.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CloseTreeResponseSchema,
  CreatedThreadResponseSchema,
  ListProjectsResponseSchema,
  ListThreadsResponseSchema,
  NextResponseSchema,
  ReopenTreeResponseSchema,
  TaskResponseSchema,
  TrackerResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import type { Verdict } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { buildGraph } from "@/features/sync/graph";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  addBranch,
  addProject,
  bootComposed,
  type ComposedServer,
  createRoot,
  nextRequestId,
  threadOf,
  waitIdle,
  writeThread,
} from "@/features/threads/views/testing/composed-server";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { WIP_SUBJECT, WIP_TRAILER } from "./close-git";
import { IMPROVE_ROOT_REFUSED } from "./tree-members";

let dir: string;
let provider: ScriptedProvider;
const open: ComposedServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tree-close-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<ComposedServer> {
  const booted = await bootComposed({ dir, provider });
  open.push(booted);
  return booted;
}

const verdict = (requestId: string): Verdict => ({
  tag: "tests",
  feedback: "Tests fail.",
  at: 1,
  requestId,
});

/** Two verdicts with one tag: a Done node that is Looping, so it needs the user (FR-R2). */
const LOOPING = [verdict("j-1"), verdict("j-2")];

async function startDriver(booted: ComposedServer, projectId: string): Promise<string> {
  provider.enqueue(answer("noted"));
  const res = await callApi(booted, "POST", `/projects/${projectId}/improve`, {
    requestId: nextRequestId(),
    text: "Improve the login flow",
  });
  expect(res.status).toBe(201);
  const { threadId } = CreatedThreadResponseSchema.parse(res.json);
  await waitIdle(booted, provider, threadId);
  return threadId;
}

async function takenTask(
  booted: ComposedServer,
  projectId: string,
  threadId: string,
): Promise<TaskRow> {
  const created = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text: "Ship the login flow",
  });
  expect(created.status).toBe(201);
  const { task } = TaskResponseSchema.parse(created.json);
  const taken = await booted.tasks.service().takeTask({ taskId: task.id, threadId });
  if (taken.kind !== "ok") throw new Error(`take: ${taken.kind}`);
  return taken.task;
}

async function getTask(booted: ComposedServer, id: string): Promise<TaskRow> {
  return TaskResponseSchema.parse((await callApi(booted, "GET", `/tasks/${id}`)).json).task;
}

/**
 * A driver with a taken task and its feature root: a draft node, an active one, a Done one that
 * needs the user, a draft with `autoStart` waiting on the active one, and a node under the driver
 * that needs the user.
 */
async function feature(booted: ComposedServer) {
  const project = await addProject(booted, dir);
  const driverId = await startDriver(booted, project.id);
  const task = await takenTask(booted, project.id, driverId);
  const rootId = await createRoot(booted, project);
  await writeThread(booted, rootId, (doc) => {
    doc.title = "Login feature";
    doc.featureOf = driverId;
    doc.featureBranch = "canopy/feat-login";
  });
  await writeThread(booted, driverId, (doc) => {
    doc.featureRootId = rootId;
  });
  const draft = await addBranch(booted, rootId, { title: "Draft", mode: "discuss" });
  const active = await addBranch(booted, rootId, { title: "Active", mode: "discuss" });
  const done = await addBranch(booted, rootId, { title: "Done", mode: "discuss" });
  const waiter = await addBranch(booted, rootId, { title: "Waiter", mode: "discuss" });
  const quest = await addBranch(booted, driverId, { title: "Driver quest", mode: "discuss" });
  await writeThread(booted, active, (doc) => {
    doc.lifecycle = "active";
  });
  // A feature root reads as HEAD-led (tree-roles FR-R7): its nodes' Needs you wakes no driver.
  await writeThread(booted, done, (doc) => {
    doc.lifecycle = "completed";
    doc.verdicts = LOOPING;
  });
  await writeThread(booted, waiter, (doc) => {
    doc.dependsOn = [active];
    doc.autoStart = true;
  });
  await writeThread(booted, quest, (doc) => {
    doc.lifecycle = "completed";
    doc.verdicts = LOOPING;
  });
  const projection = booted.threads.projection();
  await vi.waitFor(() => {
    expect(projection.status(done)?.kind).toBe("needs_you");
    expect(projection.status(quest)?.kind).toBe("needs_you");
    expect(projection.status(waiter)?.kind).toBe("waiting_on_sibling");
  });
  await waitIdle(booted, provider, driverId);
  const nodes = [draft, active, done, waiter];
  return { project, driverId, task, rootId, draft, active, done, waiter, quest, nodes };
}

async function close(
  booted: ComposedServer,
  threadId: string,
  body: { outcome: "done" | "abandoned"; reason?: string; requestId?: string },
) {
  return callApi(booted, "POST", `/threads/${threadId}/close-tree`, {
    requestId: nextRequestId(),
    ...body,
  });
}

async function reopen(booted: ComposedServer, threadId: string, requestId = nextRequestId()) {
  return callApi(booted, "POST", `/threads/${threadId}/reopen-tree`, { requestId });
}

/** What the lists, Next, the needs-you counts and the graph show of `ids`. */
async function seen(booted: ComposedServer, projectId: string, ids: readonly string[]) {
  const set = new Set(ids);
  const threads = ListThreadsResponseSchema.parse(
    (await callApi(booted, "GET", "/threads")).json,
  ).threads;
  const tracker = TrackerResponseSchema.parse(
    (await callApi(booted, "GET", `/tracker?projectId=${projectId}`)).json,
  ).rows;
  const next = NextResponseSchema.parse((await callApi(booted, "GET", "/next")).json).rows;
  const projects = ListProjectsResponseSchema.parse(
    (await callApi(booted, "GET", "/projects")).json,
  ).projects;
  // The graph topic's nodes, as `sync/feature.ts` builds them.
  const graph = [
    ...buildGraph(booted.threads.projection(), { modelShortName: () => null }).nodes.values(),
  ];
  return {
    threads: threads.filter((row) => set.has(row.id)).map((row) => row.id),
    tracker: tracker.filter((row) => set.has(row.id)).map((row) => row.id),
    next: next.filter((row) => set.has(row.threadId)).map((row) => row.threadId),
    needsYouRows: threads.filter((row) => row.status.kind === "needs_you").length,
    projectNeedsYou: projects.find((p) => p.id === projectId)?.needsYou,
    archivedInTree: Object.fromEntries(
      graph.filter((node) => set.has(node.id)).map((node) => [node.id, node.archivedInTree]),
    ),
  };
}

describe("Close a feature", { timeout: 60_000 }, () => {
  it("freezes and hides the whole tree, and Reopen restores it exactly", async () => {
    const booted = await boot();
    const f = await feature(booted);
    const tree = [f.rootId, f.driverId, f.quest, ...f.nodes];
    const lifecycles = () => tree.map((id) => threadOf(booted, id).doc.lifecycle);
    const lifecyclesBefore = lifecycles();
    const before = await seen(booted, f.project.id, tree);
    expect(before.threads).toHaveLength(tree.length);
    expect(before.next).toEqual(expect.arrayContaining([f.done, f.quest]));
    expect(before.needsYouRows).toBe(2);
    expect(before.projectNeedsYou).toBe(2);
    expect(Object.values(before.archivedInTree).every((v) => !v)).toBe(true);
    expect(threadOf(booted, f.driverId).doc.autoWake).toBeUndefined();

    const res = await close(booted, f.driverId, { outcome: "abandoned", reason: "  Not needed  " });
    expect(res.status).toBe(200);
    const closed = CloseTreeResponseSchema.parse(res.json);
    expect(closed).toMatchObject({
      rootId: f.rootId,
      closed: { rootId: f.rootId, outcome: "abandoned", reason: "Not needed" },
      wipCommits: [],
      worktreeFailures: [],
    });

    // Frozen, not dropped: lifecycles stay; root and driver archived; autoStart and autoWake off.
    expect(lifecycles()).toEqual(lifecyclesBefore);
    expect(threadOf(booted, f.rootId).doc.archived).toBe(true);
    expect(threadOf(booted, f.driverId).doc.archived).toBe(true);
    expect(threadOf(booted, f.driverId).doc.autoWake).toBe(false);
    expect(threadOf(booted, f.waiter).doc.autoStart).toBeUndefined();
    expect(threadOf(booted, f.draft).doc.archived).toBe(false);
    // The task is closed and still names the driver.
    expect(await getTask(booted, f.task.id)).toMatchObject({
      closed: "dropped",
      takenBy: f.driverId,
    });

    await vi.waitFor(async () => {
      const after = await seen(booted, f.project.id, tree);
      expect(after).toEqual({
        threads: [],
        tracker: [],
        next: [],
        needsYouRows: 0,
        projectNeedsYou: 0,
        archivedInTree: Object.fromEntries(tree.map((id) => [id, true])),
      });
    });
    // `?archived=true` lists the tree with its `closed` record.
    const archived = ListThreadsResponseSchema.parse(
      (await callApi(booted, "GET", "/threads?archived=true")).json,
    ).threads.filter((row) => tree.includes(row.id));
    expect(archived.map((row) => row.id).sort()).toEqual([...tree].sort());
    for (const row of archived) {
      expect(row.closed).toEqual(closed.closed);
    }
    const tracker = TrackerResponseSchema.parse(
      (await callApi(booted, "GET", `/tracker?projectId=${f.project.id}&archived=true`)).json,
    ).rows.filter((row) => tree.includes(row.id));
    expect(tracker.length).toBeGreaterThan(0);
    expect(tracker.every((row) => row.closed?.rootId === f.rootId)).toBe(true);

    // Reopen through the root id puts back exactly what Close changed.
    const reopened = await reopen(booted, f.rootId);
    expect(reopened.status).toBe(200);
    expect(ReopenTreeResponseSchema.parse(reopened.json)).toEqual({ rootId: f.rootId });
    expect(lifecycles()).toEqual(lifecyclesBefore);
    expect(threadOf(booted, f.rootId).doc.archived).toBe(false);
    expect(threadOf(booted, f.rootId).doc.closed).toBeUndefined();
    expect(threadOf(booted, f.driverId).doc.archived).toBe(false);
    expect(threadOf(booted, f.driverId).doc.autoWake).toBeUndefined();
    expect(threadOf(booted, f.waiter).doc.autoStart).toBe(true);
    expect(await getTask(booted, f.task.id)).toMatchObject({
      closed: null,
      takenBy: f.driverId,
      state: f.task.state,
    });
    // Multi-tree Grow FR-M1: the close posted a milestone in the driver's chat, so the driver's
    // row moved to the top of the list. Everything else is back as it was.
    const driverFirst = [f.driverId, ...before.threads.filter((id) => id !== f.driverId)];
    await vi.waitFor(async () =>
      expect(await seen(booted, f.project.id, tree)).toEqual({ ...before, threads: driverFirst }),
    );
  });

  it("is idempotent by requestId, and a second Close or Reopen is refused", async () => {
    const booted = await boot();
    const f = await feature(booted);
    const requestId = nextRequestId();
    const first = await close(booted, f.rootId, { outcome: "done", requestId });
    expect(first.status).toBe(200);
    const replay = await close(booted, f.rootId, { outcome: "done", requestId });
    expect(replay.status).toBe(200);
    expect(replay.json).toEqual(first.json);
    expect((await close(booted, f.rootId, { outcome: "done" })).status).toBe(409);
    expect(await getTask(booted, f.task.id)).toMatchObject({ closed: "done" });

    const reopenId = nextRequestId();
    expect((await reopen(booted, f.driverId, reopenId)).status).toBe(200);
    expect((await reopen(booted, f.driverId, reopenId)).status).toBe(200);
    expect((await reopen(booted, f.driverId)).status).toBe(409);
    // A Close replay after Reopen does not close the tree again.
    expect((await close(booted, f.rootId, { outcome: "done", requestId })).status).toBe(200);
    expect(threadOf(booted, f.rootId).doc.closed).toBeUndefined();
    expect(await getTask(booted, f.task.id)).toMatchObject({ closed: null });
  });
});

describe("the freeze inside a closed tree", { timeout: 60_000 }, () => {
  it("refuses sends, Start, a build and un-archiving, naming the feature", async () => {
    const booted = await boot();
    const f = await feature(booted);
    expect((await close(booted, f.rootId, { outcome: "abandoned" })).status).toBe(200);
    const requests = provider.requests.length;
    const refusal = 'The feature "Login feature" is closed. Reopen it first.';

    for (const threadId of [f.active, f.quest, f.driverId, f.rootId]) {
      const sent = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
        requestId: nextRequestId(),
        text: "carry on",
      });
      expect({ threadId, status: sent.status, json: sent.json }).toMatchObject({
        threadId,
        status: 409,
        json: { error: { message: refusal } },
      });
    }
    const build = await callApi(booted, "POST", `/threads/${f.active}/messages`, {
      requestId: nextRequestId(),
      text: "build it",
      mode: "build",
    });
    expect(build.status).toBe(409);
    expect(build.json).toMatchObject({ error: { message: refusal } });

    const started = await callApi(booted, "POST", `/threads/${f.draft}/start`, {
      requestId: nextRequestId(),
    });
    expect(started.status).toBe(409);

    const unarchive = await callApi(booted, "PATCH", `/threads/${f.rootId}`, {
      requestId: nextRequestId(),
      archived: false,
    });
    expect(unarchive.status).toBe(409);
    expect(threadOf(booted, f.rootId).doc.archived).toBe(true);
    expect(provider.requests.length).toBe(requests);
  });
});

describe("Close refusals", { timeout: 60_000 }, () => {
  it("refuses while a node runs and changes nothing", async () => {
    const booted = await boot();
    const f = await feature(booted);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return answer("finished");
    });
    const sent = await callApi(booted, "POST", `/threads/${f.active}/messages`, {
      requestId: nextRequestId(),
      text: "keep going",
    });
    expect(sent.status).toBe(202);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.runtime(f.active).run).toBe("active"));

    const res = await close(booted, f.rootId, { outcome: "done" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: {
        code: "tree_busy",
        liveThreads: [{ id: f.active, rootId: f.rootId, title: "Active", reason: "running" }],
      },
    });
    expect(threadOf(booted, f.rootId).doc).not.toHaveProperty("closed");
    expect(threadOf(booted, f.rootId).doc.archived).toBe(false);
    expect(threadOf(booted, f.waiter).doc.autoStart).toBe(true);
    expect(await getTask(booted, f.task.id)).toMatchObject({ closed: null });

    release();
    await waitIdle(booted, provider, f.active);
  });

  it("refuses while a build waits for the user's approval: the parked run stays running", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    const outside = join(project.repo.path, "outside.txt");
    provider.enqueue(
      callTools(toolCall("write", { path: outside, content: "no\n" })),
      answer("ok"),
    );
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: nextRequestId(),
      text: "write outside",
      mode: "build",
    });
    expect(sent.status).toBe(202);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.runtime(rootId).approvals).toHaveLength(1), {
      timeout: 10_000,
    });
    expect(projection.status(rootId)).toEqual({ kind: "needs_you", cause: "approval" });
    // pi.live keeps `run` while a tool call sleeps, so busyMembers counts it as running.
    expect(projection.runtime(rootId).run).toBe("active");

    const res = await close(booted, rootId, { outcome: "abandoned" });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      error: { code: "tree_busy", liveThreads: [{ id: rootId, reason: "running" }] },
    });
    expect(threadOf(booted, rootId).doc).not.toHaveProperty("closed");

    const parked = projection.runtime(rootId).approvals[0]!;
    const denied = await callApi(booted, "POST", `/threads/${rootId}/approvals`, {
      requestId: nextRequestId(),
      taskId: parked.taskId,
      approve: false,
    });
    expect(denied.status).toBe(202);
    await waitIdle(booted, provider, rootId);
    expect(existsSync(outside)).toBe(false);
  });

  it("refuses the Improve root, a non-root node and an unknown id", async () => {
    const booted = await boot();
    const f = await feature(booted);
    const improveRoot = threadOf(booted, f.driverId).doc.rootId;
    const improve = await close(booted, improveRoot, { outcome: "done" });
    expect(improve.status).toBe(409);
    expect(improve.json).toMatchObject({ error: { message: IMPROVE_ROOT_REFUSED } });
    expect((await close(booted, f.draft, { outcome: "done" })).status).toBe(409);
    expect((await close(booted, "999999", { outcome: "done" })).status).toBe(404);
    expect((await reopen(booted, f.rootId)).status).toBe(409);
  });
});

describe("Close a plain root chat", { timeout: 60_000 }, () => {
  it("closes it with no task step, and closes a task the root took by the outcome", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const plain = await createRoot(booted, project);
    const branch = await addBranch(booted, plain, { title: "Side", mode: "discuss" });
    const res = await close(booted, plain, { outcome: "done" });
    expect(res.status).toBe(200);
    expect(threadOf(booted, plain).doc.archived).toBe(true);
    expect(threadOf(booted, plain).doc.closed?.prior).toEqual({
      rootArchived: false,
      driver: null,
      tasks: [],
      autoStart: [],
    });
    const refused = await callApi(booted, "POST", `/threads/${branch}/messages`, {
      requestId: nextRequestId(),
      text: "hello",
    });
    expect(refused.json).toMatchObject({
      error: { message: 'The tree "Feature root" is closed. Reopen it first.' },
    });

    const withTask = await createRoot(booted, project);
    const task = await takenTask(booted, project.id, withTask);
    expect((await close(booted, withTask, { outcome: "done" })).status).toBe(200);
    expect(await getTask(booted, task.id)).toMatchObject({ closed: "done", takenBy: withTask });
    expect((await reopen(booted, withTask)).status).toBe(200);
    expect(await getTask(booted, task.id)).toMatchObject({ closed: null, takenBy: withTask });
  });
});

describe("Reopen and a task changed while the tree was closed", { timeout: 60_000 }, () => {
  it("keeps the task as the user left it", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const root = await createRoot(booted, project);
    const task = await takenTask(booted, project.id, root);
    expect((await close(booted, root, { outcome: "done" })).status).toBe(200);

    // In the tracker, after the close: the user drops the task the close marked Done.
    const dropped = await callApi(booted, "POST", `/tasks/${task.id}/close`, {
      requestId: nextRequestId(),
      closed: "dropped",
    });
    expect(dropped.status).toBe(200);

    expect((await reopen(booted, root)).status).toBe(200);
    expect(await getTask(booted, task.id)).toMatchObject({ closed: "dropped" });
  });
});

describe("Close's git step and a build after Reopen", { timeout: 60_000 }, () => {
  it("commits dirty work as WIP on the node, removes the worktree, keeps the branch; a build recreates it", async () => {
    const booted = await boot();
    const project = await addProject(booted, dir);
    const rootId = await createRoot(booted, project);
    const build = async (text: string) => {
      const res = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
        requestId: nextRequestId(),
        text,
        mode: "build",
      });
      expect(res.status).toBe(202);
      await vi.waitFor(() => expect(threadOf(booted, rootId).doc.build).toBeDefined());
      await waitIdle(booted, provider, rootId);
      return threadOf(booted, rootId).doc.build!;
    };
    provider.enqueue(answer("ready"));
    const first = await build("start the work");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: project.repo.path, encoding: "utf8" });
    await writeFile(join(first.worktree, "half-done.txt"), "work in progress\n");

    const res = await close(booted, rootId, { outcome: "abandoned" });
    expect(res.status).toBe(200);
    const { wipCommits, worktreeFailures } = CloseTreeResponseSchema.parse(res.json);
    expect(worktreeFailures).toEqual([]);
    expect(wipCommits).toHaveLength(1);
    const [wip] = wipCommits;
    expect(wip).toMatchObject({ threadId: rootId, branch: first.branch });
    expect(git("rev-parse", first.branch).trim()).toBe(wip?.sha);
    expect(git("log", "-1", "--format=%B", first.branch)).toContain(
      `${WIP_SUBJECT}\n\n${WIP_TRAILER}`,
    );
    const recorded = threadOf(booted, rootId).doc.build;
    expect(recorded?.headSha).toBe(wip?.sha);
    expect(recorded?.commits).toContain(wip?.sha);
    expect(existsSync(first.worktree)).toBe(false);
    expect(git("worktree", "list", "--porcelain")).not.toContain(first.worktree);
    expect(git("branch", "--list", first.branch).trim()).not.toBe("");

    expect((await reopen(booted, rootId)).status).toBe(200);
    expect(existsSync(first.worktree)).toBe(false);
    provider.enqueue(answer("resumed"));
    const second = await build("carry on");
    expect(second.worktree).toBe(first.worktree);
    expect(second.branch).toBe(first.branch);
    expect(await readFile(join(second.worktree, "half-done.txt"), "utf8")).toBe(
      "work in progress\n",
    );
  });
});
