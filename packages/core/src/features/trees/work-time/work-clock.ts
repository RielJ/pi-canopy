/**
 * How long each node has worked: the time its status is Building or Discussing. Time it is idle,
 * parked on a question, held on an approval or queued for the machine does not count.
 *
 * What a node has worked so far is saved every `TICK_MS` and whenever it starts or stops, so a
 * crash loses at most one tick. Time nobody could see it work is left out: the server was down, or
 * the machine slept.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { WorkTime } from "@pi-canopy/shared/threads/thread-summary";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import type { NodeWaits } from "../cards/node-waits";
import { threadStatus } from "../read-model/views";
import type { ThreadRecords } from "../records/thread-records";
import { sessionOf } from "../sync/session-watch";

export const TICK_MS = 30_000;
/** Looks at the clock further apart than this mean the machine slept. */
const MAX_GAP_MS = 3 * TICK_MS;

export interface WorkClock {
  /** Undefined for a node that has not worked yet. */
  workOf(threadId: ThreadId): WorkTime | undefined;
  /** `workOf` with the running stretch added. */
  workedMs(threadId: ThreadId): number | undefined;
  /** Something its status depends on may have changed. */
  check(threadId: ThreadId): void;
  tick(): void;
  start(): void;
  stop(): void;
}

export function createWorkClock({
  store,
  records,
  registry,
  waits,
  log,
  now,
}: {
  store: Store;
  records: ThreadRecords;
  registry: HarnessRegistry;
  waits: Pick<NodeWaits, "waitOf">;
  log: Logger;
  now: () => number;
}): WorkClock {
  const { db } = store;
  const worked = new Map<ThreadId, number>();
  for (const row of db.prepare("SELECT thread_id, worked_ms FROM node_work").all()) {
    worked.set(String(row["thread_id"]), Number(row["worked_ms"]));
  }
  /** Since when each working node works. */
  const since = new Map<ThreadId, number>();
  /** The newest check of each node; an older one that answers later is dropped. */
  const newest = new Map<ThreadId, symbol>();
  let lastLook = now();
  let timer: NodeJS.Timeout | undefined;
  let isStopped = false;

  const workedMs = (threadId: ThreadId): number | undefined => {
    const from = since.get(threadId);
    const before = worked.get(threadId);
    return from === undefined ? before : (before ?? 0) + Math.max(0, now() - from);
  };

  /** Open views read the node again. Not an archived one: a change makes the cleanup take its folder. */
  function show(threadId: ThreadId): void {
    if (records.getThread(threadId)?.archived === false) records.touch(threadId);
  }

  function save(threadId: ThreadId): void {
    const ms = workedMs(threadId);
    // A deleted node's row went with it.
    if (ms === undefined || records.getThread(threadId) === undefined) return;
    db.prepare(
      `INSERT INTO node_work (thread_id, worked_ms) VALUES (?, ?)
         ON CONFLICT (thread_id) DO UPDATE SET worked_ms = excluded.worked_ms`,
    ).run(threadId, Math.round(ms));
  }

  /** Leaves the time since the last look out when the machine slept in between. */
  function skipSleep(): void {
    const at = now();
    const before = lastLook;
    lastLook = at;
    if (at - before <= MAX_GAP_MS) return;
    for (const [threadId, from] of since) {
      worked.set(threadId, (worked.get(threadId) ?? 0) + Math.max(0, before - from));
      since.set(threadId, at);
      show(threadId);
    }
  }

  function setWorking(threadId: ThreadId, isWorking: boolean): void {
    if (isWorking === since.has(threadId)) return;
    skipSleep();
    if (isWorking) {
      since.set(threadId, now());
    } else {
      save(threadId);
      worked.set(threadId, workedMs(threadId) ?? 0);
      since.delete(threadId);
    }
    show(threadId);
  }

  async function isWorking(threadId: ThreadId): Promise<boolean> {
    const thread = records.getThread(threadId);
    const session = thread === undefined ? null : sessionOf({ records, registry, thread });
    if (session === null) return false;
    const activity = await session.harness.activity({ sessionId: session.sessionId });
    // Read again: it can have changed meanwhile.
    const current = records.getThread(threadId);
    if (!activity.ok || current === undefined) return false;
    if (activity.value.kind === "running" && activity.value.isQueued === true) return false;
    const { kind } = threadStatus({
      thread: current,
      activity: activity.value,
      wait: waits.waitOf(threadId),
    });
    return kind === "building" || kind === "discussing";
  }

  async function runCheck(threadId: ThreadId): Promise<void> {
    const mine = Symbol(threadId);
    newest.set(threadId, mine);
    // After the event or record change that asked has reached everyone it concerns.
    await Promise.resolve();
    const answer = await isWorking(threadId);
    if (newest.get(threadId) !== mine) return;
    newest.delete(threadId);
    if (!isStopped) setWorking(threadId, answer);
  }

  const check = (threadId: ThreadId): void => {
    if (isStopped) return;
    runCheck(threadId).catch((err: unknown) => {
      log.warn({ err, threadId }, "a node's work time could not be read");
    });
  };

  function tick(): void {
    skipSleep();
    for (const threadId of since.keys()) save(threadId);
  }

  const unsubscribe = records.onChange((change) => {
    if (change.kind === "thread") check(change.id);
  });

  return {
    workOf(threadId) {
      const from = since.get(threadId);
      const ms = worked.get(threadId);
      if (from !== undefined) return { ms: ms ?? 0, since: from };
      return ms === undefined ? undefined : { ms };
    },
    workedMs,
    check,
    tick,
    start() {
      // Hosts outlive the server, so a node can be at work already.
      for (const { id, sessionId } of records.listThreads({ archived: false })) {
        if (sessionId !== null) check(id);
      }
      timer = setInterval(tick, TICK_MS);
      timer.unref();
    },
    stop() {
      if (isStopped) return;
      isStopped = true;
      clearInterval(timer);
      unsubscribe();
      for (const threadId of since.keys()) save(threadId);
    },
  };
}
