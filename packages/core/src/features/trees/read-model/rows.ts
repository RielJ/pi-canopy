/**
 * A thread's rows: the session's transcript through `rowsFromEntries`, paged by `before` and
 * `limit`. One builder for `GET /threads/:id/rows` and the thread topic's snapshot (F66). The whole
 * transcript is converted per read.
 *
 * Paging signals: the route answers `more`; the snapshot also puts an `earlier` row first, as its
 * contract says. No `gap` rows: core only ever sends one contiguous run of rows (the newest page,
 * then live rows after it), so a hole exists only in a client that dropped rows, and that client
 * resubscribes for a fresh snapshot.
 */
import type { Capabilities } from "@pi-canopy/shared/harness";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ListRowsQuery } from "@pi-canopy/shared/threads/thread-routes";
import type { EarlierRow, TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import type { ViewOf } from "@/features/transcript/user-rows";
import type { SentMessages } from "../messages/sent-messages";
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

/** The rows of a saved transcript, paged. Both readers call this. */
export function rowsPage(args: {
  readonly entries: readonly TranscriptEntry[];
  readonly capabilities: Capabilities;
  readonly query: ListRowsQuery;
  readonly viewOf: ViewOf;
}): RowsPage {
  const { entries, capabilities, viewOf } = args;
  const rows = rowsFromEntries({ entries, capabilities, viewOf });
  return pageRows({ rows, query: args.query });
}

/** The key of the snapshot's `earlier` row. Not an entry key: entry keys come from the harness. */
export const EARLIER_KEY = "earlier";

/**
 * A page with an `earlier` row first when older rows exist. Its `seq` sits half a step below the
 * first row's: seqs are whole entry positions, so it never ties with a row loaded later.
 */
export function withEarlier(args: {
  readonly rows: readonly TranscriptRow[];
  readonly more: boolean;
}): TranscriptRow[] {
  const [first] = args.rows;
  if (!args.more || first === undefined) return [...args.rows];
  const earlier: EarlierRow = {
    kind: "earlier",
    key: EARLIER_KEY,
    seq: first.seq - 0.5,
    before: first.key,
  };
  return [earlier, ...args.rows];
}

export async function listRows(args: {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly sent: Pick<SentMessages, "viewOf">;
  readonly threadId: ThreadId;
  readonly query: ListRowsQuery;
}): Promise<RowsPage> {
  const { records, registry, sent, threadId, query } = args;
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
  return rowsPage({
    entries: entries.value,
    capabilities: capabilities.value,
    query,
    viewOf: (entry) => sent.viewOf(threadId, entry),
  });
}
