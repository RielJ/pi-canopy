/** The Changes view of a node, and of a HEAD's or sub-head's subtree grouped by node. */
import type {
  ChangesQuery,
  ChangesScope,
  NodeChanges,
  TreeChangesNode,
} from "@pi-canopy/shared/changes/changes";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { notFound } from "../cards/answer-card";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { Snapshots } from "../snapshots/turn-snapshots";
import { readNodeChanges } from "./node-changes";

function scopeOf({ turn, commit }: ChangesQuery): ChangesScope {
  if (turn !== undefined) return { kind: "turn", turn };
  if (commit !== undefined) return { kind: "commit", commit };
  return { kind: "all" };
}

type InSubtree = { readonly thread: ThreadRecord; readonly subHeadId: ThreadId | null };

/**
 * `head` and the nodes below it, each parent before its children. The work of a dropped node, and of
 * those below it, is not in the tree. An archived node is only hidden, so its work is.
 */
function subtreeOf(head: ThreadRecord, threads: readonly ThreadRecord[]): InSubtree[] {
  const below = (parent: ThreadRecord, subHeadId: ThreadId | null): InSubtree[] =>
    threads
      .filter(({ parentId, lifecycle }) => parentId === parent.id && lifecycle !== "dropped")
      .flatMap((thread) => [
        { thread, subHeadId },
        ...below(thread, thread.role === "lead" ? thread.id : subHeadId),
      ]);
  return [{ thread: head, subHeadId: null }, ...below(head, null)];
}

export function registerChangesRoutes({
  api,
  records,
  readModel,
  snapshots,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getThread" | "getTree" | "listThreads">;
  readModel: Pick<ReadModel, "treeNodes" | "review">;
  snapshots: Pick<Snapshots, "list" | "landings" | "current" | "gitDirOf">;
}): void {
  function threadOf(id: ThreadId): ThreadRecord {
    const thread = records.getThread(id);
    if (thread === undefined) throw notFound(`No thread ${id}`);
    return thread;
  }

  async function changesOf(thread: ThreadRecord, scope: ChangesScope): Promise<NodeChanges> {
    const tree = records.getTree(thread.treeId);
    if (tree === undefined || snapshots.list(thread.id).length === 0) {
      return { turns: [], commits: [], files: [] };
    }
    const isRunning = snapshots.list(thread.id).at(-1)?.isRunning === true;
    const live = isRunning ? await snapshots.current(thread.id) : undefined;
    const gitDir = await snapshots.gitDirOf(tree.repo.path);
    // Listed again: the turn can have ended in the meantime.
    return readNodeChanges({
      gitDir,
      recorded: snapshots.list(thread.id),
      landings: snapshots.landings(thread.id),
      live,
      scope,
    });
  }

  registerRoute<typeof contractRoutes.changes, ApiEnv>(
    api,
    contractRoutes.changes,
    async ({ params, query }) => {
      const scope = scopeOf(query);
      return { ...(await changesOf(threadOf(params.id), scope)), scope };
    },
  );

  registerRoute<typeof contractRoutes.treeChanges, ApiEnv>(
    api,
    contractRoutes.treeChanges,
    async ({ params, query: { node, turn } }) => {
      const head = threadOf(params.id);
      const threads = records.listThreads({ treeId: head.treeId, archived: true });
      const subtree = subtreeOf(head, threads);
      const wanted = subtree.filter(({ thread }) => node === undefined || thread.id === node);
      if (wanted.length === 0) throw notFound(`No node ${node ?? ""} under ${head.id}`);
      const views = new Map(
        ((await readModel.treeNodes(head.treeId)) ?? []).map((view) => [view.id, view]),
      );
      const scope = scopeOf(turn === undefined ? {} : { turn });
      const nodes = await Promise.all(
        wanted.map(async ({ thread, subHeadId }): Promise<TreeChangesNode[]> => {
          const view = views.get(thread.id);
          const changes = await changesOf(thread, scope);
          const isSubHead = thread.role === "lead" && thread.id !== head.id;
          if (view === undefined || (changes.turns.length === 0 && !isSubHead)) return [];
          const { title, number, nodeLabel, modelShortName, status } = view;
          const named = { threadId: thread.id, title, number, nodeLabel };
          return [{ ...named, modelShortName, status, subHeadId, ...changes }];
        }),
      );
      const review = head.id === head.treeId ? await readModel.review(head.treeId) : undefined;
      return { nodes: nodes.flat(), review: review ?? null };
    },
  );
}
