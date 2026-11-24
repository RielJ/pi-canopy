/**
 * The build queue and scheduler (FR-21, AC-5) on a real Harness over temp SQLite. `launch` is a
 * fake that removes the item in its commit, as the real one does when it submits the run; the
 * run's end is `release`. The end-to-end AC-5 test with build runs is in `build-runs.test.ts`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, type Harness } from "@earendil-works/pi-durable";
import type { BuildQueueItem } from "@pi-canopy/shared/threads/build-queue";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { BuildQueue, enqueueDecision, itemsToStart, queuePosition } from "./queue";
import { type BuildScheduler, createBuildScheduler, type LaunchOutcome } from "./scheduler";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-build-queue-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

async function openHarness(): Promise<Harness> {
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: createScriptedProvider().models, registry: createRegistry() },
    context: ctx,
  });
  open.push(harness);
  return harness;
}

function item(threadId: string, requestId = `req-${threadId}`): BuildQueueItem {
  return { threadId, requestId, enqueuedAt: 1 };
}

/** An item whose thread's run settings say `buildExecution: "off_queue"` (W10.3). */
function offQueue(threadId: string): BuildQueueItem {
  return { ...item(threadId), offQueue: true };
}

type Booted = {
  readonly scheduler: BuildScheduler;
  readonly started: string[];
  readonly changed: string[];
};

function schedulerOn(
  harness: Harness,
  options: {
    cap?: number;
    running?: () => string[];
    offQueueRuns?: Set<string>;
    busy?: Set<string>;
  } = {},
): Booted {
  const started: string[] = [];
  const changed: string[] = [];
  const scheduler = createBuildScheduler({
    harness,
    context: ctx,
    log: pino({ level: "silent" }),
    cap: () => options.cap ?? 2,
    runningBuilds: () =>
      (options.running?.() ?? []).map((threadId) => ({
        threadId,
        offQueue: options.offQueueRuns?.has(threadId) ?? false,
      })),
    canStart: (threadId) => !(options.busy?.has(threadId) ?? false),
    launch: async (queued, removeInTx): Promise<LaunchOutcome> => {
      await harness.commit((tx) => removeInTx(tx), ctx);
      started.push(queued.threadId);
      return { kind: "started" };
    },
    positionsChanged: (ids) => changed.push(...ids),
  });
  return { scheduler, started, changed };
}

describe("queue rules (pure)", () => {
  it("adds a new thread, ignores a retried request, refuses a second request for a queued thread", () => {
    const items = [item("a", "r1")];
    expect(enqueueDecision(items, { threadId: "b", requestId: "r2" })).toEqual({ kind: "add" });
    expect(enqueueDecision(items, { threadId: "a", requestId: "r1" })).toEqual({
      kind: "duplicate",
    });
    expect(enqueueDecision(items, { threadId: "a", requestId: "r9" })).toEqual({
      kind: "already_queued",
      requestId: "r1",
    });
  });

  it("positions are 1-based in FIFO order", () => {
    const items = [item("a"), item("b")];
    expect(queuePosition(items, "a")).toBe(1);
    expect(queuePosition(items, "b")).toBe(2);
    expect(queuePosition(items, "c")).toBeNull();
  });

  it("starts at most cap minus active, FIFO, skipping threads that cannot start yet", () => {
    const items = [item("a"), item("b"), item("c")];
    const all = () => true;
    expect(
      itemsToStart({ items, cap: 2, active: 0, canStart: all }).map((i) => i.threadId),
    ).toEqual(["a", "b"]);
    expect(itemsToStart({ items, cap: 2, active: 2, canStart: all })).toEqual([]);
    expect(
      itemsToStart({ items, cap: 2, active: 1, canStart: (i) => i.threadId !== "a" }).map(
        (i) => i.threadId,
      ),
    ).toEqual(["b"]);
  });

  it("off-queue items start past the cap and take no position (W10.3)", () => {
    const items = [item("a"), offQueue("x"), item("b"), offQueue("y")];
    const all = () => true;
    expect(
      itemsToStart({ items, cap: 1, active: 1, canStart: all }).map((i) => i.threadId),
    ).toEqual(["x", "y"]);
    // Two free slots go to the two queued items; the off-queue ones do not use them.
    expect(
      itemsToStart({ items, cap: 2, active: 0, canStart: all }).map((i) => i.threadId),
    ).toEqual(["a", "x", "b", "y"]);
    expect(
      itemsToStart({ items, cap: 1, active: 1, canStart: (i) => i.threadId !== "x" }).map(
        (i) => i.threadId,
      ),
    ).toEqual(["y"]);
    expect(queuePosition(items, "a")).toBe(1);
    expect(queuePosition(items, "x")).toBeNull();
    expect(queuePosition(items, "b")).toBe(2);
  });
});

describe("build scheduler (FR-21, AC-5)", () => {
  it("with cap 2 the third build waits as Queued #1 and starts when one finishes", async () => {
    const harness = await openHarness();
    const { scheduler, started } = schedulerOn(harness, { cap: 2 });
    await scheduler.load();
    for (const id of ["t1", "t2", "t3"]) await scheduler.enqueue(item(id));
    await scheduler.pump();

    expect(started).toEqual(["t1", "t2"]);
    expect(scheduler.position("t3")).toBe(1);
    expect(scheduler.active()).toBe(2);

    scheduler.release("t1");
    await scheduler.pump();
    expect(started).toEqual(["t1", "t2", "t3"]);
    expect(scheduler.position("t3")).toBeNull();
    expect((await harness.snapshot(BuildQueue, ctx))?.items).toEqual([]);
  });

  it("a retried enqueue adds nothing", async () => {
    const harness = await openHarness();
    const { scheduler } = schedulerOn(harness, { cap: 0 });
    await scheduler.load();
    expect(await scheduler.enqueue(item("t1", "r1"))).toEqual({ kind: "queued", position: 1 });
    expect(await scheduler.enqueue(item("t1", "r1"))).toEqual({ kind: "duplicate" });
    expect(await scheduler.enqueue(item("t1", "r2"))).toEqual({ kind: "already_queued" });
    expect((await harness.snapshot(BuildQueue, ctx))?.items).toHaveLength(1);
  });

  it("the queue survives a restart and is dequeued on boot", async () => {
    const first = await openHarness();
    const before = schedulerOn(first, { cap: 0 });
    await before.scheduler.load();
    await before.scheduler.enqueue(item("t1"));
    await before.scheduler.enqueue(item("t2"));
    await before.scheduler.pump();
    expect(before.started).toEqual([]);
    await first.close(ctx);
    open.splice(open.indexOf(first), 1);

    const second = await openHarness();
    const after = schedulerOn(second, { cap: 1 });
    await after.scheduler.load();
    expect(after.scheduler.queued()).toEqual(["t1", "t2"]);
    await after.scheduler.pump();
    expect(after.started).toEqual(["t1"]);
    expect(after.scheduler.position("t2")).toBe(1);
  });

  it("runs already going at boot hold slots", async () => {
    const harness = await openHarness();
    const { scheduler, started } = schedulerOn(harness, { cap: 2, running: () => ["x", "y"] });
    await scheduler.load();
    await scheduler.enqueue(item("t1"));
    await scheduler.pump();
    expect(started).toEqual([]);
    expect(scheduler.position("t1")).toBe(1);
  });

  it("a busy thread keeps its place while the next one starts", async () => {
    const harness = await openHarness();
    const busy = new Set(["t1"]);
    const { scheduler, started } = schedulerOn(harness, { cap: 1, busy });
    await scheduler.load();
    await scheduler.enqueue(item("t1"));
    await scheduler.enqueue(item("t2"));
    await scheduler.pump();
    expect(started).toEqual(["t2"]);
    expect(scheduler.position("t1")).toBe(1);
  });

  it("an off-queue build starts at once with the cap full and holds no slot (W10.3)", async () => {
    const harness = await openHarness();
    const { scheduler, started } = schedulerOn(harness, { cap: 1 });
    await scheduler.load();
    await scheduler.enqueue(item("t1"));
    await scheduler.enqueue(item("t2"));
    expect(await scheduler.enqueue(offQueue("x"))).toEqual({ kind: "queued", position: null });
    await scheduler.pump();
    expect(started).toEqual(["t1", "x"]);
    expect(scheduler.active()).toBe(1);
    expect(scheduler.position("t2")).toBe(1);

    // Its end frees nothing: t2 still waits for t1.
    scheduler.release("x");
    await scheduler.pump();
    expect(started).toEqual(["t1", "x"]);
    scheduler.release("t1");
    await scheduler.pump();
    expect(started).toEqual(["t1", "x", "t2"]);
  });

  it("an off-queue run going at boot holds no slot (W10.3)", async () => {
    const harness = await openHarness();
    const { scheduler, started } = schedulerOn(harness, {
      cap: 1,
      running: () => ["x"],
      offQueueRuns: new Set(["x"]),
    });
    await scheduler.load();
    await scheduler.enqueue(item("t1"));
    await scheduler.pump();
    expect(started).toEqual(["t1"]);
  });

  it("an off-queue item waiting on a busy thread can be removed", async () => {
    const harness = await openHarness();
    const { scheduler, started } = schedulerOn(harness, { cap: 1, busy: new Set(["x"]) });
    await scheduler.load();
    await scheduler.enqueue(offQueue("x"));
    await scheduler.pump();
    expect(started).toEqual([]);
    expect(scheduler.queued()).toEqual(["x"]);
    await scheduler.remove("x");
    expect(scheduler.queued()).toEqual([]);
  });

  it("remove takes a thread out and reports the position changes", async () => {
    const harness = await openHarness();
    const { scheduler, changed } = schedulerOn(harness, { cap: 0 });
    await scheduler.load();
    await scheduler.enqueue(item("t1"));
    await scheduler.enqueue(item("t2"));
    changed.length = 0;
    await scheduler.remove("t1");
    expect(scheduler.queued()).toEqual(["t2"]);
    expect(scheduler.position("t2")).toBe(1);
    expect(new Set(changed)).toEqual(new Set(["t1", "t2"]));
  });
});
