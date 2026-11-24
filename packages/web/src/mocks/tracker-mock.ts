import {
  sortNextRows,
  type ChatListItem,
  type NextRow,
  type RootSummary,
  type TrackerRow,
} from "@pi-canopy/shared/api/views";
import type { NextRowsMessage } from "@pi-canopy/shared/sync/messages";
import { shortIds } from "@pi-canopy/shared/threads/short-id";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/** Short ids over every live thread in every root, as the server computes them. */
function shortIdsOf(threads: readonly ChatListItem[]): Map<string, string> {
  return shortIds(threads.map((t) => t.id));
}

function shortIdOf(ids: Map<string, string>, thread: ChatListItem): string {
  return thread.shortId ?? ids.get(thread.id) ?? thread.id.slice(0, 4);
}

/** `GET /tracker` rows: every thread (archived only when asked), with `waitsOn` and the root title. */
export function mockTrackerRows({
  threads,
  roots,
  rootId,
  archived = false,
}: {
  threads: readonly ChatListItem[];
  roots: readonly RootSummary[];
  rootId?: string;
  archived?: boolean;
}): TrackerRow[] {
  const ids = shortIdsOf(threads);
  const byId = new Map(threads.map((t) => [t.id, t]));
  const titles = new Map(roots.map((r) => [r.id, r.title]));
  return threads
    .filter((t) => (rootId === undefined || t.rootId === rootId) && (archived || !t.archived))
    .map((t) => ({
      id: t.id,
      shortId: shortIdOf(ids, t),
      rootId: t.rootId,
      rootTitle: titles.get(t.rootId) ?? "",
      parentId: t.parentId,
      kind: t.kind,
      title: t.title,
      mode: t.mode,
      lifecycle: t.lifecycle,
      archived: t.archived,
      status: t.status,
      tags: t.tags ?? [],
      waitsOn: t.dependsOn.flatMap((dep) => {
        const other = byId.get(dep);
        return other === undefined || other.status.kind === "done" ? [] : [shortIdOf(ids, other)];
      }),
      autoStart: t.autoStart ?? false,
      createdAt: t.lastActivityAt,
      lastActivityAt: t.lastActivityAt,
    }));
}

const NEEDS_YOU_META = {
  ask_user: "Asked you a question",
  turn_finished: "Finished a turn",
  merge_conflict: "Merge conflict with a dependency",
} as const satisfies Record<Extract<ThreadStatus, { kind: "needs_you" }>["cause"], string>;

/**
 * `next.rows` and `GET /next` rows from the threads' statuses (W11.2), plus any `planRows` (the
 * plans mock owns plans), sorted by `sortNextRows`.
 */
export function mockNextRows({
  threads,
  rootId,
  planRows = [],
}: {
  threads: readonly ChatListItem[];
  rootId?: string;
  planRows?: readonly NextRow[];
}): NextRow[] {
  const ids = shortIdsOf(threads);
  const byId = new Map(threads.map((t) => [t.id, t]));
  const rows = threads
    .filter((t) => !t.archived && (rootId === undefined || t.rootId === rootId))
    .flatMap((t): NextRow[] => {
      const base = {
        threadId: t.id,
        shortId: shortIdOf(ids, t),
        rootId: t.rootId,
        title: t.title,
        lastActivityAt: t.lastActivityAt,
      };
      const { status } = t;
      switch (status.kind) {
        case "needs_you":
          return [{ ...base, group: "needs-you", meta: NEEDS_YOU_META[status.cause] }];
        case "failed":
          return [{ ...base, group: "failed", meta: status.reason }];
        case "behind_dep": {
          const dep = t.dependsOn.map((id) => byId.get(id)).find((d) => d !== undefined);
          if (dep === undefined) return [];
          const dependency = { id: dep.id, shortId: shortIdOf(ids, dep), title: dep.title };
          return [{ ...base, group: "behind-dep", meta: `${dep.title} moved`, dependency }];
        }
        case "ready":
          if (t.autoStart === true) return [];
          return [{ ...base, group: "ready", meta: t.brief?.split("\n")[0] ?? "" }];
        default:
          return [];
      }
    });
  const plans = planRows.filter((row) => rootId === undefined || row.rootId === rootId);
  return sortNextRows([...rows, ...plans]);
}

/** The `next.rows` frame for a graph topic (`rootId`, or every root). */
export function mockNextRowsMessage(args: Parameters<typeof mockNextRows>[0]): NextRowsMessage {
  const rows = mockNextRows(args);
  return args.rootId === undefined
    ? { type: "next.rows", rows }
    : { type: "next.rows", rootId: args.rootId, rows };
}
