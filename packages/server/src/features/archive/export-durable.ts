/**
 * Phase 4 cutover (option1-rewrite.md S45): back up `harness.sqlite`, then copy every Durable tree
 * into the archive tables as the server serves it today: the tree's list rows, its graph nodes and
 * edges, and each thread's whole conversation view with its forks and plans. The archive is what
 * old trees show once the Durable path is gone (D6: no conversion to pi sessions).
 *
 * A root is written in one transaction, and only once every one of its threads exported whole:
 * a view that does not start at the transcript's first entry, or a thread whose conversation is
 * gone, fails that root and leaves it unarchived, so the next start tries it again. Roots already
 * archived are skipped, so the export is safe to run at every start.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ChatListItem,
  ForkGroupView,
  GraphEdge,
  GraphNode,
  PlanView,
} from "@pi-canopy/shared/api/views";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";
import { ArchiveReader } from "./archive-reader";

/** What the Durable path serves, read through its own code so the archive matches it. */
export type DurableSource = {
  /** Every live Durable list row, archived subtrees too. */
  rows(): readonly ChatListItem[];
  /** The Durable graph. */
  graph(): { nodes: Iterable<GraphNode>; edges: Iterable<GraphEdge> };
  /**
   * A thread's view with every entry (`thread.value`), its forks and plans. Undefined when its
   * conversation is gone.
   */
  thread(
    threadId: string,
  ): Promise<{ value: unknown; forks: ForkGroupView[]; plans: PlanView[] } | undefined>;
};

export type ExportReport = {
  readonly exported: readonly { rootId: string; threads: number }[];
  /** Roots that were already archived. */
  readonly skipped: number;
  readonly failed: readonly { rootId: string; reason: string }[];
};

/** The parts of a conversation view the export checks. */
const ViewSchema = z.looseObject({
  entries: z.array(z.unknown()),
  /** Present when the view starts after the transcript's first entry. */
  before: z.unknown().optional(),
});

/** Every Durable root not yet archived, written root by root. */
export async function exportDurableTrees({
  store,
  source,
  now,
}: {
  store: Store;
  source: DurableSource;
  now: () => number;
}): Promise<ExportReport> {
  const reader = new ArchiveReader(store);
  const archived = reader.rootIds();
  const byRoot = new Map<string, ChatListItem[]>();
  for (const row of source.rows()) {
    const rows = byRoot.get(row.rootId);
    if (rows === undefined) byRoot.set(row.rootId, [row]);
    else rows.push(row);
  }
  const graph = source.graph();
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  const exported: { rootId: string; threads: number }[] = [];
  const failed: { rootId: string; reason: string }[] = [];
  let skipped = 0;
  for (const [rootId, rows] of byRoot) {
    if (archived.has(rootId)) {
      skipped += 1;
      continue;
    }
    try {
      const threads = await rootThreads(source, rootId, rows);
      const ids = new Set(rows.map((row) => row.id));
      const rootNodes = nodes.filter((node) => ids.has(node.id));
      const rootEdges = edges.filter((edge) => ids.has(edge.source) || ids.has(edge.target));
      const head = rows.find((row) => row.id === rootId);
      store.transaction((tx) => {
        tx.db
          .prepare(
            `INSERT INTO archive_trees (root_id, project_id, title, rows, nodes, edges, exported_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            rootId,
            head?.projectId ?? rows.find((row) => row.projectId !== undefined)?.projectId ?? null,
            head?.title ?? rows[0]?.title ?? rootId,
            JSON.stringify(rows),
            JSON.stringify(rootNodes),
            JSON.stringify(rootEdges),
            now(),
          );
        const insert = tx.db.prepare(
          "INSERT INTO archive_threads (thread_id, root_id, view, entries) VALUES (?, ?, ?, ?)",
        );
        for (const thread of threads) {
          insert.run(thread.threadId, rootId, thread.json, thread.entries);
        }
        // Counts verified inside the transaction: a mismatch rolls the root back.
        const stored = new ArchiveReader(tx).threadCount(rootId);
        if (stored !== rows.length) {
          throw new Error(`stored ${stored} threads for ${rows.length} rows`);
        }
        tx.changed({ table: "archive_trees", key: rootId, op: "insert" });
      });
      exported.push({ rootId, threads: threads.length });
    } catch (error) {
      failed.push({ rootId, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { exported, skipped, failed };
}

async function rootThreads(
  source: DurableSource,
  rootId: string,
  rows: readonly ChatListItem[],
): Promise<{ threadId: string; json: string; entries: number }[]> {
  const threads: { threadId: string; json: string; entries: number }[] = [];
  for (const row of rows) {
    const thread = await source.thread(row.id);
    if (thread === undefined) throw new Error(`thread ${row.id} has no conversation`);
    const view = ViewSchema.parse(thread.value);
    if (view.before !== undefined) {
      throw new Error(`thread ${row.id}'s view does not start at its first entry`);
    }
    threads.push({
      threadId: row.id,
      json: JSON.stringify({ value: thread.value, forks: thread.forks, plans: thread.plans }),
      entries: view.entries.length,
    });
  }
  if (!rows.some((row) => row.id === rootId)) {
    throw new Error(`root ${rootId} has no row of its own`);
  }
  return threads;
}

/**
 * Copy `harness.sqlite` to `<backupDir>/harness-<time>.sqlite` with `VACUUM INTO`, a consistent
 * copy while Durable keeps its own connection open. Returns the copy and its conversation count,
 * checked against the source's; undefined when there is no harness database.
 */
export function backupHarness({
  harnessDb,
  backupDir,
  now,
}: {
  harnessDb: string;
  backupDir: string;
  now: () => number;
}): { path: string; conversations: number } | undefined {
  let source: DatabaseSync;
  try {
    source = new DatabaseSync(harnessDb, { readOnly: true });
  } catch {
    return undefined;
  }
  try {
    mkdirSync(backupDir, { recursive: true });
    const stamp = new Date(now()).toISOString().replaceAll(":", "-");
    const path = join(backupDir, `harness-${stamp}.sqlite`);
    source.prepare("VACUUM INTO ?").run(path);
    const expected = conversationCount(source);
    const copy = new DatabaseSync(path, { readOnly: true });
    try {
      const conversations = conversationCount(copy);
      if (conversations !== expected) {
        throw new Error(
          `backup ${path} has ${conversations} conversations; the source has ${expected}`,
        );
      }
      return { path, conversations };
    } finally {
      copy.close();
    }
  } finally {
    source.close();
  }
}

function conversationCount(db: DatabaseSync): number {
  const raw = db.prepare("SELECT count(*) AS n FROM conversations").get();
  return z.object({ n: z.number() }).parse(raw).n;
}
