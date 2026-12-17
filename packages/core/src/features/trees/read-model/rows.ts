/**
 * `GET /threads/:id/rows`: the session's transcript through `rowsFromEntries`, paged by `before`
 * and `limit`. The whole transcript is converted per request; an `earlier` row and `gap` rows are
 * not built (the page's `more` flag is the only paging signal).
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ListRowsQuery } from "@pi-canopy/shared/threads/thread-routes";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { ThreadRecords } from "../records/thread-records";

export type RowsPage =
  | { readonly kind: "page"; readonly rows: TranscriptRow[]; readonly more: boolean }
  | { readonly kind: "no_thread" }
  | { readonly kind: "unknown_before" };

const EMPTY: RowsPage = { kind: "page", rows: [], more: false };

/** The `limit` rows before `before` (or the newest), ascending. */
export function pageRows(args: {
  readonly rows: readonly TranscriptRow[];
  readonly query: ListRowsQuery;
}): RowsPage {
  const { rows, query } = args;
  const end =
    query.before === undefined ? rows.length : rows.findIndex((row) => row.key === query.before);
  if (end === -1) return { kind: "unknown_before" };
  const start = Math.max(0, end - query.limit);
  return { kind: "page", rows: rows.slice(start, end), more: start > 0 };
}

export async function listRows(args: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly threadId: ThreadId;
  readonly query: ListRowsQuery;
}): Promise<RowsPage> {
  const { records, registry, threadId, query } = args;
  const thread = records.getThread(threadId);
  if (thread === undefined) return { kind: "no_thread" };
  const tree = records.getTree(thread.treeId);
  if (tree === undefined) return { kind: "no_thread" };
  if (thread.sessionId === null) return EMPTY;
  const harness = registry.get(tree.harness);
  const capabilities = registry.capabilities(tree.harness);
  if (!harness.ok || !capabilities.ok) return EMPTY;
  const entries = await harness.value.transcript({ sessionId: thread.sessionId });
  if (!entries.ok) return EMPTY;
  const rows = rowsFromEntries({ entries: entries.value, capabilities: capabilities.value });
  return pageRows({ rows, query });
}
