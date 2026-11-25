/**
 * The `tasks` sync topic (tracker spec FR-R11): a reset with every task of the project, then
 * patches with the changed rows plus rows whose derived `state` or `unblocks` changed, and the ids
 * of deleted tasks. A real listening server and `ws` as the client.
 */
import { TaskResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ServerMessage, TasksPatchMessage } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { open, type TestClient } from "@/features/sync/testing/sync-server";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  addProject,
  bootTasksServer,
  nextRequestId,
  type TasksServer,
} from "./testing/tasks-server";

let dir: string;
const servers: TasksServer[] = [];
const clients: TestClient[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tasks-sync-");
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function patchOf(projectId: string, match: (message: TasksPatchMessage) => boolean = () => true) {
  return (message: ServerMessage): message is TasksPatchMessage =>
    message.type === "tasks.patch" && message.projectId === projectId && match(message);
}

async function createTask(booted: TasksServer, projectId: string, text: string) {
  const res = await callApi(booted, "POST", `/projects/${projectId}/tasks`, {
    requestId: nextRequestId(),
    text,
  });
  return TaskResponseSchema.parse(res.json).task;
}

describe("tasks topic", { timeout: 30_000 }, () => {
  it("sends a reset, then patches with changed and re-derived rows", async () => {
    const booted = await bootTasksServer({ dir, provider: createScriptedProvider() });
    servers.push(booted);
    const { id: projectId } = await addProject(booted, dir);
    const { id: otherProject } = await addProject(booted, dir, "other");
    const blocker = await createTask(booted, projectId, "Blocker task");

    const ws = await open({ port: booted.port, cookie: booted.cookie });
    clients.push(ws);
    ws.send({ type: "subscribe", subscription: { topic: "tasks", projectId } });
    const reset = await ws.next(patchOf(projectId));
    expect(reset).toMatchObject({ reset: true, removeIds: [] });
    expect(reset.upsert.map((row) => row.id)).toEqual([blocker.id]);

    let mark = ws.frames.length;
    const waiter = await createTask(booted, projectId, "Waiting task");
    const created = await ws.next(patchOf(projectId), { start: mark });
    expect(created.reset).toBe(false);
    expect(created.upsert.map((row) => row.id)).toEqual([waiter.id]);

    mark = ws.frames.length;
    await callApi(booted, "POST", `/tasks/${waiter.id}/blockers`, {
      requestId: nextRequestId(),
      blockerId: blocker.id,
    });
    const linked = await ws.next(patchOf(projectId), { start: mark });
    // The waiter changed; the blocker's unblocks count changed with it.
    expect(
      Object.fromEntries(linked.upsert.map((row) => [row.id, [row.state, row.unblocks]])),
    ).toEqual({ [waiter.id]: ["waiting", 0], [blocker.id]: ["ready", 1] });

    mark = ws.frames.length;
    await callApi(booted, "POST", `/tasks/${blocker.id}/close`, {
      requestId: nextRequestId(),
      closed: "done",
    });
    const closed = await ws.next(patchOf(projectId), { start: mark });
    // Closing the blocker re-derives the waiter: it is Ready now.
    expect(
      Object.fromEntries(closed.upsert.map((row) => [row.id, [row.state, row.unblocks]])),
    ).toEqual({ [blocker.id]: ["done", 1], [waiter.id]: ["ready", 0] });

    mark = ws.frames.length;
    await createTask(booted, otherProject, "Elsewhere");
    await callApi(booted, "DELETE", `/tasks/${waiter.id}/blockers/${blocker.id}`, {
      requestId: nextRequestId(),
    });
    await callApi(booted, "DELETE", `/tasks/${waiter.id}`, { requestId: nextRequestId() });
    const removed = await ws.next(
      patchOf(projectId, (m) => m.removeIds.length > 0),
      {
        start: mark,
      },
    );
    expect(removed.removeIds).toEqual([waiter.id]);
    // Nothing from the other project reached this subscription.
    expect(
      ws.frames
        .slice(mark)
        .every(
          (frame) => frame.message.type !== "tasks.patch" || frame.message.projectId === projectId,
        ),
    ).toBe(true);
  });
});
