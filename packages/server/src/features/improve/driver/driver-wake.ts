/**
 * Driver auto-wake (FR-I10, FR-I13).
 *
 * Feature nodes post nothing into a driver: every feature root is HEAD-led (tree-roles FR-R7,
 * thread-structure FR-D1). What remains is the wake a restart cut off: a driver whose stored
 * `DriverWakeDocs.pending` is set gets one `continue` once it is idle, `autoWake` is on, and its
 * context ends in a message the model has not answered.
 *
 * - FR-I10: at `waves >= driverWaveCap` the wake sets `autoWake: false` instead of waking.
 *   {@link DriverWake.userMessaged} (the send hook) resets `waves` and `autoWake`.
 * - A closed feature (`POST /threads/:id/close-tree`) never wakes its driver.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { Logger } from "pino";

import type { IsDriverAwake } from "@/features/projects/live-work";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { closedTreeOf, isLive, projectIdOf } from "@/features/threads/views/views";
import { isDriver } from "../start";

/** Request-id prefix of the continue that wakes a driver (tree metrics read it). */
export const DRIVER_WAKE_REQUEST_PREFIX = "driver-wake:";

export type DriverWakeDoc = {
  /** An event entry posted since the last wake check; the next idle check may wake the driver. */
  pending: boolean;
};

/** `canopy.driverWake`, keyed by driver thread id. */
export const DriverWakeDocs = defineDocFamily<DriverWakeDoc, DriverWakeDoc>({
  kind: "canopy.driverWake",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

const NOT_PENDING: DriverWakeDoc = { pending: false };

/** A project's `driverWaveCap`; undefined for an unknown project (no cap). */
export type WaveCap = (projectId: string) => Promise<number | undefined>;

export type DriverWake = {
  /** Subscribe to the projection and catch up on wakes left by a restart. */
  start(): Promise<void>;
  stop(): void;
  /** Resolves once every queued wake has finished (tests). */
  idle(): Promise<void>;
  /** FR-I13: the driver has a wake pending or a run going. */
  isDriverAwake: IsDriverAwake;
  /** FR-I10 send hook: a user message to a driver resets `waves` and turns `autoWake` back on. */
  userMessaged(threadId: string): Promise<void>;
};

/** The newest message with model content is not an assistant answer: the driver owes one. */
async function owesAnswer(tx: Tx, conversationId: ProjectedThread["conversationId"]) {
  const page = await tx.scanEntries({ conversationId }, 50);
  for (const entry of page.items) {
    const last = entry.model?.at(-1);
    if (last !== undefined) return last.role !== "assistant";
  }
  return false;
}

export function createDriverWake({
  harness,
  projection,
  waveCap,
  context,
  log,
}: {
  harness: Pick<Harness, "commit" | "conversation" | "snapshot">;
  projection: ThreadProjection;
  waveCap: WaveCap;
  context: Context;
  log?: Pick<Logger, "warn">;
}): DriverWake {
  /** Drivers with `pending` set and `autoWake` on, mirrored from their wake docs. */
  const awake = new Set<string>();
  const queues = new Map<string, Promise<void>>();
  let unsubscribe: (() => void) | undefined;

  function serial(driverId: string, step: () => Promise<void>): void {
    const run = async () => {
      try {
        await step();
      } catch (error) {
        log?.warn({ driverId, error }, "driver wake step failed");
      }
    };
    queues.set(driverId, (queues.get(driverId) ?? Promise.resolve()).then(run));
  }

  function consider(threadId: string): void {
    if (isDriver(projection, threadId) && awake.has(threadId)) {
      serial(threadId, () => wake(threadId));
    }
  }

  /** Wake `driverId` once if it is idle with a pending event and `autoWake` on. */
  async function wake(driverId: string): Promise<void> {
    const driver = projection.thread(driverId);
    if (driver === undefined || !isLive(driver)) {
      awake.delete(driverId);
      return;
    }
    // A closed feature never wakes its driver; Close also sets `autoWake: false`.
    if (driver.doc.autoWake === false || closedTreeOf(projection, driver) !== undefined) {
      awake.delete(driverId);
      return;
    }
    const runtime = projection.runtime(driverId);
    // A running or queued turn: its end changes the runtime, which checks again.
    if (runtime.run === "active" || runtime.queuePosition !== null) return;
    const projectId = projectIdOf(projection, driver);
    const cap = projectId === undefined ? undefined : await waveCap(projectId);
    const conversation = await harness.conversation(driver.conversationId, context);
    if (conversation === undefined) return;
    await harness.commit(async (tx) => {
      const pending = await tx.doc(DriverWakeDocs, driverId, NOT_PENDING);
      if (!pending.pending) return;
      const row = await tx.doc(ThreadDocs, driverId, driver.doc);
      if (cap !== undefined && (row.waves ?? 0) >= cap) {
        // FR-I10: the driver asks you before it goes on; `pending` stays for your next message.
        row.autoWake = false;
        return;
      }
      if (await owesAnswer(tx, driver.conversationId)) {
        const latest = (await tx.latestEntryId(driver.conversationId)) ?? "-";
        await conversation.submit(tx, {
          type: "continue",
          requestId: `${DRIVER_WAKE_REQUEST_PREFIX}${driverId}:${latest}`,
        });
      }
      pending.pending = false;
    }, context);
    awake.delete(driverId);
  }

  return {
    async start() {
      await projection.ready();
      unsubscribe = projection.subscribe((change) => {
        if (change.kind === "upsert") consider(change.threadId);
      });
      for (const thread of projection.threads()) {
        if (thread.doc.featureRootId === undefined || !isDriver(projection, thread.id)) continue;
        if (thread.doc.autoWake === false) continue;
        // F44: only a wake a restart cut off (`pending` stored) reads awake; an idle driver
        // with nothing pending can be deleted at once.
        const stored = await harness.snapshot(DriverWakeDocs, thread.id, context);
        if (stored?.pending === true) awake.add(thread.id);
      }
      for (const thread of projection.threads()) consider(thread.id);
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
    },
    async idle() {
      let size = -1;
      while (size !== queues.size) {
        size = queues.size;
        await Promise.all(queues.values());
      }
      await Promise.all(queues.values());
    },
    isDriverAwake(threadId) {
      return awake.has(threadId);
    },
    async userMessaged(threadId) {
      const driver = projection.thread(threadId);
      if (driver === undefined || !isDriver(projection, threadId)) return;
      // Sends to a closed feature are refused; its `autoWake` belongs to Reopen.
      if (closedTreeOf(projection, driver) !== undefined) return;
      if ((driver.doc.waves ?? 0) === 0 && driver.doc.autoWake !== false) return;
      await harness.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, threadId, driver.doc);
        row.waves = 0;
        row.autoWake = true;
      }, context);
    },
  };
}
