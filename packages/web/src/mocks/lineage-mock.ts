import {
  AckResponseSchema,
  PullSummaryRequestSchema,
  formatDependsOnError,
  validateDependsOn,
  type ApiError,
  type ChatListItem,
  type GraphPatchMessage,
  type PullSummaryRequest,
} from "@pi-canopy/shared";
import { http, HttpResponse } from "msw";
import { z } from "zod";
import { graphEdge, graphPatch } from "./graph-mock";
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

type ApiErrorResponse = (
  status: number,
  code: ApiError["error"]["code"],
  message: string,
) => Response;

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
 * `POST /api/threads/:id/pull` (W10.2): records the pull on the thread's `pulledFrom` and, like
 * the server, appends one `canopy.pulled_summary` entry per source, pushed to subscribers.
 */
export function lineageHandlers({
  state,
  wait,
  apiError,
  broadcast,
}: {
  state: LineageMockState;
  wait: () => Promise<void>;
  apiError: ApiErrorResponse;
  broadcast: (threadId: string, frame: unknown) => void;
}) {
  const appendPulledSummary = (threadId: string, source: ChatListItem) => {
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
  };

  return [
    http.post("/api/threads/:id/pull", async ({ request, params }) => {
      await wait();
      const body = PullSummaryRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const threadId = String(params.id);
      const thread = state.threads.find((t) => t.id === threadId);
      const source = state.threads.find((t) => t.id === body.data.fromThreadId);
      if (thread === undefined || source === undefined) {
        return apiError(404, "not_found", "No such thread");
      }
      if (source.status.kind !== "done" || source.rootId !== thread.rootId) {
        return apiError(409, "conflict", `"${source.title}" has no summary to pull yet`);
      }
      state.pulls.push({ ...body.data, threadId });
      if (!thread.pulledFrom.includes(source.id)) {
        state.threads = state.threads.map((t) =>
          t.id === threadId ? { ...t, pulledFrom: [...t.pulledFrom, source.id] } : t,
        );
        appendPulledSummary(threadId, source);
      }
      return HttpResponse.json(AckResponseSchema.parse({ ok: true }));
    }),
  ];
}
