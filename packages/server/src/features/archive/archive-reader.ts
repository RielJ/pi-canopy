/**
 * The archive of old Durable trees (option1-rewrite.md S45): read-only snapshots in `canopy.sqlite`,
 * written once by `export-durable.ts`. A tree is legacy once its root is here; its threads never
 * take another message. Reads validate against the wire schemas the snapshot was taken with, so a
 * row that no longer parses fails loudly instead of reaching the web half-formed.
 */
import {
  type ChatListItem,
  ChatListItemSchema,
  type ForkGroupView,
  ForkGroupViewSchema,
  type GraphEdge,
  GraphEdgeSchema,
  type GraphNode,
  GraphNodeSchema,
  type PlanView,
  PlanViewSchema,
} from "@pi-canopy/shared/api/views";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";

/** One archived root: what the list, the graph and the root picker showed for its tree. */
export type ArchivedTree = {
  readonly rootId: string;
  readonly projectId: string | undefined;
  readonly title: string;
  readonly rows: readonly ChatListItem[];
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly exportedAt: number;
};

/** One archived thread: the `thread` topic's first value, forks and plans. */
export type ArchivedThread = {
  readonly threadId: string;
  readonly rootId: string;
  /** The Durable conversation view with every entry: `thread.value`. */
  readonly value: unknown;
  readonly forks: readonly ForkGroupView[];
  readonly plans: readonly PlanView[];
  /** The number of entries in `value`. */
  readonly entries: number;
};

/** A tree as `listRoots` shows it, without rows or graph. */
export type ArchivedRoot = Pick<ArchivedTree, "rootId" | "projectId" | "title" | "exportedAt">;

const TreeRowSchema = z.object({
  root_id: z.string(),
  project_id: z.string().nullable(),
  title: z.string(),
  rows: z.string(),
  nodes: z.string(),
  edges: z.string(),
  exported_at: z.number(),
});

const RootRowSchema = TreeRowSchema.pick({
  root_id: true,
  project_id: true,
  title: true,
  exported_at: true,
});

const ThreadRowSchema = z.object({
  thread_id: z.string(),
  root_id: z.string(),
  view: z.string(),
  entries: z.number(),
});

const ThreadViewSchema = z.object({
  value: z.unknown(),
  forks: z.array(ForkGroupViewSchema),
  plans: z.array(PlanViewSchema),
});

function parseJson<T>(schema: z.ZodType<T>, text: string): T {
  return schema.parse(JSON.parse(text));
}

export class ArchiveReader {
  constructor(private readonly store: Pick<Store, "db">) {}

  /** Every archived root, newest export first. */
  roots(): ArchivedRoot[] {
    return this.store.db
      .prepare(
        "SELECT root_id, project_id, title, exported_at FROM archive_trees ORDER BY exported_at DESC, root_id",
      )
      .all()
      .map((raw) => {
        const row = RootRowSchema.parse(raw);
        return {
          rootId: row.root_id,
          projectId: row.project_id ?? undefined,
          title: row.title,
          exportedAt: row.exported_at,
        };
      });
  }

  /** The ids of every archived root. */
  rootIds(): Set<string> {
    const rows = this.store.db.prepare("SELECT root_id FROM archive_trees").all();
    return new Set(rows.map((raw) => z.object({ root_id: z.string() }).parse(raw).root_id));
  }

  tree(rootId: string): ArchivedTree | undefined {
    const raw = this.store.db
      .prepare(
        "SELECT root_id, project_id, title, rows, nodes, edges, exported_at FROM archive_trees WHERE root_id = ?",
      )
      .get(rootId);
    if (raw === undefined) return undefined;
    const row = TreeRowSchema.parse(raw);
    return {
      rootId: row.root_id,
      projectId: row.project_id ?? undefined,
      title: row.title,
      rows: parseJson(z.array(ChatListItemSchema), row.rows),
      nodes: parseJson(z.array(GraphNodeSchema), row.nodes),
      edges: parseJson(z.array(GraphEdgeSchema), row.edges),
      exportedAt: row.exported_at,
    };
  }

  thread(threadId: string): ArchivedThread | undefined {
    const raw = this.store.db
      .prepare("SELECT thread_id, root_id, view, entries FROM archive_threads WHERE thread_id = ?")
      .get(threadId);
    if (raw === undefined) return undefined;
    const row = ThreadRowSchema.parse(raw);
    const view = parseJson(ThreadViewSchema, row.view);
    return {
      threadId: row.thread_id,
      rootId: row.root_id,
      value: view.value,
      forks: view.forks,
      plans: view.plans,
      entries: row.entries,
    };
  }

  /** True when `threadId` belongs to an archived tree. */
  isLegacyThread(threadId: string): boolean {
    return (
      this.store.db.prepare("SELECT 1 FROM archive_threads WHERE thread_id = ?").get(threadId) !==
      undefined
    );
  }

  /** The number of threads archived under `rootId`. */
  threadCount(rootId: string): number {
    const raw = this.store.db
      .prepare("SELECT count(*) AS n FROM archive_threads WHERE root_id = ?")
      .get(rootId);
    return z.object({ n: z.number() }).parse(raw).n;
  }
}
