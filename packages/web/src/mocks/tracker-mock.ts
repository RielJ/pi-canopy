import {
  sortNextRows,
  type ChatListItem,
  type NextRow,
  type RootSummary,
  type TrackerRow,
} from "@pi-canopy/shared/api/views";
import type { NextRowsMessage } from "@pi-canopy/shared/sync/messages";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { isArchivedInTree, withArchivedAncestor } from "./archive-tree";

/** FNV-1a over `text`, as 8 hex digits. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * One unique short id per thread. Real thread ids are conversation numbers, so the server's short
 * ids (`shortIds` in shared) are never slugs. The mock's ids are slugs ("improve-run"), and their
 * prefixes would show as cut words beside the fixtures' hashes ("c18f"). A thread without a
 * fixture `shortId` gets a stable 4-hex hash of its id instead, rehashed on a collision.
 */
function shortIdsOf(threads: readonly ChatListItem[]): Map<string, string> {
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  for (const thread of threads) {
    if (thread.shortId === undefined) continue;
    ids.set(thread.id, thread.shortId);
    taken.add(thread.shortId);
  }
  for (const thread of threads.toSorted((a, b) => a.id.localeCompare(b.id))) {
    if (ids.has(thread.id)) continue;
    let salt = 0;
    let candidate = fnv1a(thread.id).slice(0, 4);
    while (taken.has(candidate)) {
      salt += 1;
      candidate = fnv1a(`${thread.id}#${salt}`).slice(0, 4);
    }
    ids.set(thread.id, candidate);
    taken.add(candidate);
  }
  return ids;
}

function shortIdOf(ids: Map<string, string>, thread: ChatListItem): string {
  return ids.get(thread.id) ?? thread.shortId ?? fnv1a(thread.id).slice(0, 4);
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
    .filter(
      (t) =>
        (rootId === undefined || t.rootId === rootId) &&
        (archived || !isArchivedInTree(threads, t)),
    )
    .map(
      (t) =>
        withArchivedAncestor(threads, {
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
          ...(t.closed === undefined ? {} : { closed: t.closed }),
          status: t.status,
          tags: t.tags ?? [],
          waitsOn: t.dependsOn.flatMap((dep) => {
            const other = byId.get(dep);
            return other === undefined || other.status.kind === "done"
              ? []
              : [shortIdOf(ids, other)];
          }),
          autoStart: t.autoStart ?? false,
          messageCount: t.messageCount,
          createdAt: t.lastActivityAt,
          lastActivityAt: t.lastActivityAt,
        }) satisfies TrackerRow,
    );
}

const NEEDS_YOU_META = {
  ask_user: "Asked you a question",
  approval: "Waits for your approval",
  turn_finished: "Finished a turn",
  merge_conflict: "Merge conflict with a dependency",
  looping: "Looping: the same failure twice",
  reopen_cap: "Failed its last allowed reopen",
  budget_reached: "Reached its spend budget",
  edit_blocked: "Edits failed the checks",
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
    .filter((t) => !isArchivedInTree(threads, t) && (rootId === undefined || t.rootId === rootId))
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
