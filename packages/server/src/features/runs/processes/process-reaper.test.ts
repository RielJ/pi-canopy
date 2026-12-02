import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectedThread, ProjectionListener } from "@/features/threads/views/projection";
import { fakeThread } from "@/features/threads/views/testing";
import { IDLE_RUNTIME, type ThreadRuntime } from "@/features/threads/lifecycle/derive-status";
import type { TaggedProcess } from "./node-processes";
import { createProcessReaper } from "./process-reaper";

const IDLE_MS = 10 * 60_000;

function setup(threads: ProjectedThread[], table: TaggedProcess[]) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const running = new Set<string>();
  const listeners = new Set<ProjectionListener>();
  const stopped: number[][] = [];
  let processes = [...table];
  const reaper = createProcessReaper({
    serverKey: "k",
    projection: {
      ready: async () => undefined,
      thread: (id) => byId.get(id),
      threads: () => [...byId.values()],
      runtime: (id): ThreadRuntime =>
        running.has(id) ? { ...IDLE_RUNTIME, run: "active" } : IDLE_RUNTIME,
      runtimeReady: async () => undefined,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    idleMs: IDLE_MS,
    list: async () => processes,
    stop: async (pids) => {
      stopped.push([...pids]);
      processes = processes.filter((p) => !pids.includes(p.pid));
      return pids.length;
    },
    log: () => undefined,
  });
  const update = (thread: ProjectedThread) => {
    byId.set(thread.id, thread);
    for (const listener of listeners) listener({ kind: "upsert", threadId: thread.id });
  };
  return { reaper, running, stopped, update };
}

describe("createProcessReaper", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("stops a node's processes after it has been idle for idleMs, not while it runs", async () => {
    const t = setup([fakeThread("5")], [{ pid: 501, threadId: "5" }]);
    await t.reaper.start();
    t.reaper.runEnded("5");
    t.running.add("5");
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    // It started another run: the timer starts over.
    expect(t.stopped).toEqual([]);
    t.running.delete("5");
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(t.stopped).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(t.stopped).toEqual([[501]]);
  });

  it("stops only the settled node's processes when it is Done or dropped", async () => {
    const table = [
      { pid: 501, threadId: "5" },
      { pid: 601, threadId: "6" },
    ];
    const t = setup([fakeThread("5"), fakeThread("6")], table);
    await t.reaper.start();
    t.update(fakeThread("5", { lifecycle: "completed" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stopped).toEqual([[501]]);
    // A later change to the Done node does not list processes again.
    t.update(fakeThread("5", { lifecycle: "completed", title: "renamed" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stopped).toEqual([[501]]);
  });

  it("at start, stops a Done node's leftovers and arms the timer for an idle node's", async () => {
    const t = setup(
      [fakeThread("5", { lifecycle: "completed" }), fakeThread("6")],
      [
        { pid: 501, threadId: "5" },
        { pid: 601, threadId: "6" },
        { pid: 901, threadId: "9" },
      ],
    );
    await t.reaper.start();
    // 9 is no thread at all (deleted for good): stopped with the Done node's.
    expect(t.stopped).toEqual([[501, 901]]);
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(t.stopped).toEqual([[501, 901], [601]]);
  });

  it("stops every process it tagged when the server closes", async () => {
    const t = setup(
      [fakeThread("5"), fakeThread("6")],
      [
        { pid: 501, threadId: "5" },
        { pid: 601, threadId: "6" },
      ],
    );
    await t.reaper.start();
    t.reaper.runEnded("5");
    await t.reaper.close();
    expect(t.stopped).toEqual([[501, 601]]);
    // No timer fires after close.
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(t.stopped).toEqual([[501, 601]]);
  });
});
