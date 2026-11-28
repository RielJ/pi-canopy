/**
 * Driver auto-wake (FR-I8, FR-I10, FR-I13).
 *
 * - When a node of a feature root goes Done or Needs you, one entry posts into the root's driver
 *   (`ThreadDoc.featureOf`): the node's summary, or its Needs-you reason. It is a `write`
 *   submission with a user message, as a pulled summary is, so a busy driver gets it at its next
 *   boundary and an idle one keeps it until the wake turn.
 * - Exactly once per event: `DriverWakeMarks` (keyed by node id) holds the last posted event key,
 *   written in the commit that posts the entry. The key is the status kind plus the status's own
 *   change marker: the node's `reopenRequestId` for Done (a Reopen starts a new Done), the node's
 *   latest entry id for Needs you (each turn or notice that asks again adds entries).
 * - The same commit sets the driver's `DriverWakeDocs.pending`. The wake is a `continue` in a later
 *   commit, sent only when the driver is idle, `autoWake` is on, and its context ends in a message
 *   the model has not answered. Events that arrive while the driver runs only set `pending`; the
 *   run's end wakes it once for all of them. A restart between the two commits finds `pending`
 *   set and wakes the driver then; it never posts the entry twice.
 * - FR-I10: at `waves >= driverWaveCap` the wake sets `autoWake: false` instead of waking. Entries
 *   still post. {@link DriverWake.userMessaged} (the send hook) resets `waves` and `autoWake`.
 * - A closed feature (`POST /threads/:id/close-tree`) posts nothing and never wakes its driver.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import {
  PULLED_SUMMARY_ENTRY_KIND,
  type PulledSummaryEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { Logger } from "pino";

import type { IsDriverAwake } from "@/features/projects/live-work";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { closedTreeOf, isLive, projectIdOf } from "@/features/threads/views/views";
import { isDriver } from "../start";

/** Request-id prefix of the continue that wakes a driver (tree metrics read it). */
export const DRIVER_WAKE_REQUEST_PREFIX = "driver-wake:";

export type DriverWakeMarksDoc = {
  /** The key of the last event posted for this node; null before the first. */
  posted: string | null;
};

/** `canopy.driverWakeMarks`, keyed by node thread id. */
export const DriverWakeMarks = defineDocFamily<DriverWakeMarksDoc, DriverWakeMarksDoc>({
  kind: "canopy.driverWakeMarks",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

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

const NO_MARKS: DriverWakeMarksDoc = { posted: null };
const NOT_PENDING: DriverWakeDoc = { pending: false };

/** A project's `driverWaveCap`; undefined for an unknown project (no cap). */
export type WaveCap = (projectId: string) => Promise<number | undefined>;

export type DriverWake = {
  /** Subscribe to the projection and catch up on events and wakes left by a restart. */
  start(): Promise<void>;
  stop(): void;
  /** Resolves once every queued post and wake has finished (tests). */
  idle(): Promise<void>;
  /** FR-I13: the driver has a wake pending or a run going. */
  isDriverAwake: IsDriverAwake;
  /** FR-I10 send hook: a user message to a driver resets `waves` and turns `autoWake` back on. */
  userMessaged(threadId: string): Promise<void>;
};

type NodeEvent = { readonly kind: "done" } | { readonly kind: "needs_you"; readonly cause: string };

function eventOf(status: ThreadStatus | undefined): NodeEvent | undefined {
  if (status?.kind === "done") return { kind: "done" };
  if (status?.kind === "needs_you") return { kind: "needs_you", cause: status.cause };
  return undefined;
}

const NEEDS_YOU_REASONS: Record<string, string> = {
  ask_user: "it asked a question and waits for an answer",
  approval: "a tool call waits for the user to approve it",
  turn_finished: "it finished a turn and waits for the next message",
  merge_conflict: "merging its branch into the feature branch conflicts",
};

/** The entry's text for the model and the summary shown in the transcript. */
function eventText(node: ProjectedThread, event: NodeEvent): { model: string; summary: string } {
  const title = node.doc.title;
  if (event.kind === "done") {
    const summary = node.doc.summary ?? "(no summary)";
    return { model: `[Feature node done] "${title}" is Done. Its summary:\n\n${summary}`, summary };
  }
  const reason = NEEDS_YOU_REASONS[event.cause] ?? event.cause;
  const summary = `Needs you: ${reason}.`;
  return { model: `[Feature node needs you] "${title}": ${reason}.`, summary };
}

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
  /** The status key last handled per node, so repeated upserts do not commit again. */
  const seen = new Map<string, string>();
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

  /** The live driver of `node`'s feature root, or undefined when `node` is not a feature node. */
  function driverOf(node: ProjectedThread): ProjectedThread | undefined {
    if (node.doc.kind === "head" || !isLive(node)) return undefined;
    const root = projection.thread(node.doc.rootId);
    // Thread-structure FR-D1: a HEAD-led feature sends its driver nothing after launch. A closed
    // feature posts nothing either.
    if (root === undefined || isHeadLed(root.doc) || root.doc.closed !== undefined) {
      return undefined;
    }
    const driverId = root.doc.featureOf;
    const driver = driverId === undefined ? undefined : projection.thread(driverId);
    return driver !== undefined && isLive(driver) ? driver : undefined;
  }

  function consider(threadId: string): void {
    const thread = projection.thread(threadId);
    if (thread === undefined) return;
    if (isDriver(projection, threadId)) {
      if (awake.has(threadId)) serial(threadId, () => wake(threadId));
      return;
    }
    const driver = driverOf(thread);
    if (driver === undefined) return;
    const event = eventOf(projection.status(threadId));
    if (event === undefined) {
      seen.delete(threadId);
      return;
    }
    const key = event.kind === "done" ? "done" : `needs_you:${event.cause}`;
    if (seen.get(threadId) === key) return;
    seen.set(threadId, key);
    serial(driver.id, async () => {
      await post(threadId, driver.id, event);
      await wake(driver.id);
    });
  }

  async function post(nodeId: string, driverId: string, event: NodeEvent): Promise<void> {
    const node = projection.thread(nodeId);
    const driver = projection.thread(driverId);
    if (node === undefined || driver === undefined) return;
    const conversation = await harness.conversation(driver.conversationId, context);
    if (conversation === undefined) return;
    const text = eventText(node, event);
    const posted = await harness.commit(async (tx) => {
      const marker =
        event.kind === "done"
          ? `done:${node.doc.reopenRequestId ?? "-"}`
          : `needs_you:${event.cause}:${(await tx.latestEntryId(node.conversationId)) ?? "-"}`;
      const marks = await tx.doc(DriverWakeMarks, nodeId, NO_MARKS);
      if (marks.posted === marker) return false;
      const data: PulledSummaryEntryData = {
        fromThreadId: nodeId,
        title: node.doc.title,
        summary: text.summary,
      };
      await conversation.submit(tx, {
        type: "write",
        requestId: `driver-event:${nodeId}:${marker}`,
        entry: {
          kind: PULLED_SUMMARY_ENTRY_KIND,
          model: [{ role: "user", content: text.model, timestamp: Date.now() }],
          data,
        },
      });
      marks.posted = marker;
      const pending = await tx.doc(DriverWakeDocs, driverId, NOT_PENDING);
      pending.pending = true;
      return true;
    }, context);
    if (posted && driver.doc.autoWake !== false) awake.add(driverId);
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
