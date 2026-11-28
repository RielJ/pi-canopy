/**
 * Which tool calls wait for the user's approval, per thread: every live task the task graph shows
 * asleep on the `canopy.approval` signal (`Harness.observeTaskGraph`, pi-durable
 * `dist/harness/task-graph.d.ts`). The key it sleeps on is the request (`approval-gate.ts`), so
 * nothing else is stored. A task the user aborted is left out: it will not run either way.
 *
 * The graph observer is synchronous and runs on the Session line, so it only diffs and notifies;
 * `changed` (the projection's `runtimeChanged`) gets each thread whose list changed.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, TaskGraph, TaskId } from "@earendil-works/pi-durable";
import {
  APPROVAL_SIGNAL,
  type PendingApproval,
  parseApprovalKey,
} from "@pi-canopy/shared/threads/approval";
import type { Logger } from "pino";

/** A parked call, with the task id to signal. */
export type ParkedCall = PendingApproval & { readonly task: TaskId };

/** Pure: the pending approvals of each thread (keyed by its conversation id) in `graph`. */
export function pendingApprovals(graph: TaskGraph): ReadonlyMap<string, readonly ParkedCall[]> {
  const byThread = new Map<string, ParkedCall[]>();
  for (const node of Object.values(graph.tasks)) {
    if (node.abortRequested || node.state.status !== "sleeping") continue;
    for (const key of node.state.signals ?? []) {
      if (key.signal !== APPROVAL_SIGNAL) continue;
      const request = parseApprovalKey(key.key);
      if (request === undefined) continue;
      const thread = String(node.conversationId);
      const list = byThread.get(thread) ?? [];
      list.push({ ...request, taskId: Number(node.id), task: node.id });
      byThread.set(thread, list);
    }
  }
  for (const list of byThread.values()) list.sort((a, b) => a.taskId - b.taskId);
  return byThread;
}

function sameList(a: readonly PendingApproval[], b: readonly PendingApproval[]): boolean {
  return a.length === b.length && a.every((each, index) => each.taskId === b[index]?.taskId);
}

export type ApprovalTracker = {
  /** Resolves once the observer is attached and the first graph is read. */
  ready(): Promise<void>;
  approvals(threadId: string): readonly ParkedCall[];
  stop(): void;
};

const NONE: readonly ParkedCall[] = [];

export function createApprovalTracker({
  harness,
  changed,
  log,
  context,
}: {
  harness: Pick<Harness, "observeTaskGraph">;
  changed: (threadId: string) => void;
  log: Logger;
  context: Context;
}): ApprovalTracker {
  let current: ReadonlyMap<string, readonly ParkedCall[]> = new Map();
  let stopped = false;
  const apply = (graph: TaskGraph): void => {
    const next = pendingApprovals(graph);
    const before = current;
    current = next;
    for (const thread of new Set([...before.keys(), ...next.keys()])) {
      if (!sameList(before.get(thread) ?? NONE, next.get(thread) ?? NONE)) changed(thread);
    }
  };
  const observation = harness
    .observeTaskGraph(
      {
        advance: (call) => {
          if (call.kind !== "value") return;
          try {
            apply(call.value);
          } catch (err) {
            log.error({ err }, "approval tracker failed on a task graph change");
          }
        },
        end: () => undefined,
      },
      context,
    )
    .then((attached) => {
      if (stopped) attached.detach();
      else apply(attached.value);
      return attached;
    });
  observation.catch((err: unknown) => log.error({ err }, "approval tracker failed to start"));
  return {
    ready: async () => {
      await observation;
    },
    approvals: (threadId) => current.get(threadId) ?? NONE,
    stop: () => {
      stopped = true;
      observation.then((attached) => attached.detach()).catch(() => undefined);
    },
  };
}
