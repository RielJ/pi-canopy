// @ts-nocheck CP3a-2d: convert to contract rows
import { type PullSummaryRequest } from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import type { GraphPatchMessage } from "@pi-canopy/shared/sync/messages";
import { formatDependsOnError, validateDependsOn } from "@pi-canopy/shared/threads/dependencies";
import { z } from "zod";
import { graphEdge, graphPatch } from "./graph-mock";
import { mockError, mockRoute } from "./mock-route";
import { pulledSummaryEntry } from "./thread-fixtures";

/** What the W10.2 lineage routes read and write. */
export interface LineageMockState {
  threads: ChatListItem[];
  /** Every valid `POST /api/threads/:id/pull`, in order. */
  pulls: (PullSummaryRequest & { threadId: string })[];
  threadViews: Record<string, unknown>;
  /** Done threads' summaries by thread id; a pull copies the source's. */
  summaries: Record<string, string>;
}

const EntriesSchema = z.looseObject({ entries: z.array(z.looseObject({ id: z.number() })) });

/**
 * The server's FR-11 check on a PATCH's `dependsOn`: a 400 (`cycle` for a cycle, else
 * `bad_request`) as the server words it, or null when the list is fine.
 */
export function dependsOnRejection(
  threads: readonly ChatListItem[],
  threadId: string,
  dependsOn: readonly string[],
): { code: "cycle" | "bad_request"; message: string } | null {
  const thread = threads.find((t) => t.id === threadId);
  if (thread === undefined) return null;
  const check = validateDependsOn({ thread, dependsOn, threads });
  if (check.ok) return null;
  return {
    code: check.error.kind === "cycle" ? "cycle" : "bad_request",
    message: formatDependsOnError(check.error),
  };
}

/**
 * The `graph.patch` the server pushes after a thread's `dependsOn` changes: its dependency edges
 * from every other thread in the root, removed or upserted to match the new list.
 */
export function dependsOnGraphPatch(
  threads: readonly ChatListItem[],
  thread: ChatListItem,
): GraphPatchMessage {
  const others = threads.filter((t) => t.rootId === thread.rootId && t.id !== thread.id);
  const linked = new Set(thread.dependsOn);
  return graphPatch({
    rootId: thread.rootId,
    upsertEdges: thread.dependsOn.map((id) => graphEdge("dependency", id, thread.id)),
    removeEdgeIds: others
      .filter((t) => !linked.has(t.id))
      .map((t) => graphEdge("dependency", t.id, thread.id).id),
  });
}

/**
 * Pulls `source`'s summary into `threadId` like the server: adds it to `pulledFrom` and appends
 * one `canopy.pulled_summary` entry, pushed to subscribers. A source already pulled adds nothing.
 */
export function pullSummaryInto({
  state,
  broadcast,
  threadId,
  source,
}: {
  state: Pick<LineageMockState, "threads" | "threadViews" | "summaries">;
  broadcast: (threadId: string, frame: unknown) => void;
  threadId: string;
  source: ChatListItem;
}) {
  const thread = state.threads.find((t) => t.id === threadId);
  if (thread === undefined || thread.pulledFrom.includes(source.id)) return;
  state.threads = state.threads.map((t) =>
    t.id === threadId ? { ...t, pulledFrom: [...t.pulledFrom, source.id] } : t,
  );
  const view = EntriesSchema.safeParse(state.threadViews[threadId]);
  if (!view.success) return;
  const { entries } = view.data;
  const data = {
    fromThreadId: source.id,
    title: source.title,
    summary:
      state.summaries[source.id] ??
      `“${source.title}” is done. Its findings hold; build on them rather than repeat them.`,
  };
  const entry = pulledSummaryEntry(Math.max(0, ...entries.map((e) => e.id)) + 1, data);
  state.threadViews[threadId] = { ...view.data, entries: [...entries, entry] };
  broadcast(threadId, {
    type: "thread.ops",
    id: threadId,
    ops: [["p", ["entries"], entries.length, 0, [entry]]],
  });
}

/**
 * `POST /api/threads/:id/pull` (W10.2): records the pull on the thread's `pulledFrom` and, like
 * the server, appends one `canopy.pulled_summary` entry per source, pushed to subscribers.
 * `onPulled` lets the fork card's `pulled` flags follow.
 */
export function lineageHandlers({
  state,
  wait,
  broadcast,
  onPulled,
}: {
  state: LineageMockState;
  wait: () => Promise<void>;
  broadcast: (threadId: string, frame: unknown) => void;
  onPulled?: (threadId: string) => void;
}) {
  return [
    mockRoute("pull", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      const thread = state.threads.find((t) => t.id === threadId);
      const source = state.threads.find((t) => t.id === body.fromThreadId);
      if (thread === undefined || source === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread" });
      }
      if (source.status.kind !== "done" || source.rootId !== thread.rootId) {
        return mockError({
          status: 409,
          code: "conflict",
          message: `"${source.title}" has no summary to pull yet`,
        });
      }
      state.pulls.push({ ...body, threadId });
      pullSummaryInto({ state, broadcast, threadId, source });
      onPulled?.(threadId);
      return { ok: true };
    }),
  ];
}
