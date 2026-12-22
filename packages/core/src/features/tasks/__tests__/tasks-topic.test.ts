/**
 * The `tasks` sync topic (tracker spec FR-R11): a reset with every task of the project, then
 * patches with the changed rows plus rows whose derived `state` or `unblocks` changed, and the ids
 * of deleted tasks.
 */
import { join } from "node:path";
import { TaskResponseSchema } from "@pi-canopy/shared/tasks/task-requests";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempRepo, removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { bootTasks, nextRequestId, type TasksTestServer } from "../testing";

type Patch = Extract<ServerMessage, { type: "tasks.patch" }>;

let dir: string;
let app: TasksTestServer;
const stops: Array<() => void> = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tasks-topic-");
  const repo = await createTempRepo(join(dir, "work", "repo"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootTasks({ dir, repoPath: repo.path });
});

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await app.server.close();
  await removeDir(dir);
});

async function subscribe(projectId: string): Promise<Patch[]> {
  const patches: Patch[] = [];
  const start = app.topics.start({ topic: "tasks", projectId }, (message) => {
    if (message.type === "tasks.patch") patches.push(message);
  });
  if (start === undefined) throw new Error("the tasks topic is not registered");
  stops.push(await start);
  return patches;
}

async function create(text: string) {
  const res = await app.call("POST", `/projects/${app.projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  return TaskResponseSchema.parse(res.json).task;
}

const fresh = (patches: Patch[], from: number) =>
  vi.waitFor(
    () => {
      expect(patches.length).toBeGreaterThan(from);
      return patches[from]!;
    },
    { timeout: 3000 },
  );

const stateOf = (patch: Patch) =>
  Object.fromEntries(patch.upsert.map((row) => [row.id, [row.state, row.unblocks]]));

describe("tasks topic", () => {
  it("sends a reset, then patches with changed and re-derived rows", async () => {
    const blocker = await create("Blocker task");
    const patches = await subscribe(app.projectId);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ reset: true, removeIds: [] });
    expect(patches[0]!.upsert.map((row) => row.id)).toEqual([blocker.id]);

    const waiter = await create("Waiting task");
    const created = await fresh(patches, 1);
    expect(created.reset).toBe(false);
    expect(created.upsert.map((row) => row.id)).toEqual([waiter.id]);

    await app.call("POST", `/tasks/${waiter.id}/blockers`, {
      requestId: nextRequestId(),
      blockerId: blocker.id,
    });
    // The waiter changed; the blocker's unblocks count changed with it.
    expect(stateOf(await fresh(patches, 2))).toEqual({
      [waiter.id]: ["waiting", 0],
      [blocker.id]: ["ready", 1],
    });

    await app.call("POST", `/tasks/${blocker.id}/close`, {
      requestId: nextRequestId(),
      closed: "done",
    });
    // Closing the blocker re-derives the waiter: it is Ready now.
    expect(stateOf(await fresh(patches, 3))).toEqual({
      [blocker.id]: ["done", 1],
      [waiter.id]: ["ready", 0],
    });

    await app.call("DELETE", `/tasks/${waiter.id}/blockers/${blocker.id}`, {
      requestId: nextRequestId(),
    });
    await fresh(patches, 4);
    await app.call("DELETE", `/tasks/${waiter.id}`, { requestId: nextRequestId() });
    expect((await fresh(patches, 5)).removeIds).toEqual([waiter.id]);
  });
});
