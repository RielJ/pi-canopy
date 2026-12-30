/**
 * The `graph` sync topic (§5): one `tree.patch` with `reset: true`, one `trees.patch` reset and the
 * Your-turn rows (`next.rows`) for the roots in scope, then upserts, removals and new rows as
 * threads, trees and session activity change.
 *
 * Scope: `rootId` alone, or every root of `projectId`, or every root. Each change rebuilds the
 * affected tree's nodes and edges through the read model and sends only what differs from what
 * this subscriber has, so a write that changes nothing visible sends nothing.
 *
 * A `tree.patch` carries the subscription's own `rootId`, never the changed tree's: the client
 * routes by it, so a project's patch that named a root would miss the project's graph.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { GraphTopic, ServerMessage, TreePatchMessage } from "@pi-canopy/shared/sync/sync";
import type { TreeEdge, TreeNode, TreeSummary } from "@pi-canopy/shared/tree/tree";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TopicRegistry, Unsubscribe } from "@/features/sync/topics";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords, TreeRecord } from "../records/thread-records";
import { createActivityWatch } from "./activity-watch";
import { coalesced, createSerial, gate } from "./serial";

export type GraphTopicDeps = {
  readonly records: ThreadRecords;
  readonly registry: HarnessRegistry;
  readonly readModel: ReadModel;
  readonly log: Logger;
};

export function registerGraphTopic(args: GraphTopicDeps & { readonly topics: TopicRegistry }) {
  const { topics, ...deps } = args;
  topics.register("graph", { subscribe: (params, send) => subscribeGraph({ deps, params, send }) });
}

/** What one subscriber has of one tree: node, edge and summary JSON. */
type SentTree = {
  readonly nodes: Map<ThreadId, string>;
  readonly edges: Map<string, string>;
  summary: string;
};

/** A tree as the read model shows it now; undefined when it is gone or out of scope. */
type TreeView = {
  readonly nodes: readonly TreeNode[];
  readonly edges: readonly TreeEdge[];
  readonly summary: TreeSummary;
};

function inScope(params: GraphTopic, tree: TreeRecord): boolean {
  if (params.rootId !== undefined) return tree.id === params.rootId;
  return params.projectId === undefined || tree.projectId === params.projectId;
}

async function subscribeGraph(args: {
  readonly deps: GraphTopicDeps;
  readonly params: GraphTopic;
  readonly send: (message: ServerMessage) => void;
}): Promise<Unsubscribe> {
  const { deps, params, send } = args;
  const { records, registry, readModel, log } = deps;

  const treePatch = (patch: Partial<Omit<TreePatchMessage, "type" | "rootId">>) =>
    ({
      type: "tree.patch",
      ...(params.rootId === undefined ? {} : { rootId: params.rootId }),
      reset: false,
      upsertNodes: [],
      removeNodeIds: [],
      upsertEdges: [],
      removeEdgeIds: [],
      ...patch,
    }) satisfies TreePatchMessage;

  let closed = false;
  const sent = new Map<TreeId, SentTree>();
  /** The JSON of the `next.rows` rows last sent. */
  let sentRows: string | undefined;
  const snapshotSent = gate();
  const serial = createSerial({
    ready: snapshotSent.ready,
    isClosed: () => closed,
    onError: (error) => log.error({ err: error, topic: params }, "graph topic update failed"),
  });

  const treeOfScope = (id: TreeId): TreeRecord | undefined => {
    const tree = records.getTree(id);
    return tree !== undefined && inScope(params, tree) ? tree : undefined;
  };

  const activity = createActivityWatch({
    records,
    registry,
    onActivity: (treeId) => changed(treeId),
  });

  const view = async (treeId: TreeId): Promise<TreeView | undefined> => {
    if (treeOfScope(treeId) === undefined) return undefined;
    activity.watchTree(treeId);
    const [nodes, summary] = await Promise.all([
      readModel.treeNodes(treeId),
      readModel.treeSummary(treeId),
    ]);
    const edges = readModel.treeEdges(treeId);
    if (nodes === undefined || summary === undefined || edges === undefined) return undefined;
    return { nodes, edges, summary };
  };

  /** Sends what changed in one tree since this subscriber last got it. */
  const refresh = async (treeId: TreeId): Promise<void> => {
    const now = await view(treeId);
    if (closed) return;
    const before = sent.get(treeId);
    if (now === undefined) {
      if (before === undefined) return;
      sent.delete(treeId);
      send(treePatch({ removeNodeIds: [...before.nodes.keys()] }));
      send({ type: "trees.patch", reset: false, upsert: [], remove: [treeId] });
      return;
    }
    const known = before ?? { nodes: new Map(), edges: new Map(), summary: "" };
    const upsertNodes = now.nodes.filter(
      (node) => known.nodes.get(node.id) !== JSON.stringify(node),
    );
    const nodeIds = new Set(now.nodes.map((node) => node.id));
    const removeNodeIds = [...known.nodes.keys()].filter((id) => !nodeIds.has(id));
    const upsertEdges = now.edges.filter(
      (edge) => known.edges.get(edge.id) !== JSON.stringify(edge),
    );
    const edgeIds = new Set(now.edges.map((edge) => edge.id));
    const removeEdgeIds = [...known.edges.keys()].filter((id) => !edgeIds.has(id));
    sent.set(treeId, remember(now));
    if (upsertNodes.length + removeNodeIds.length + upsertEdges.length + removeEdgeIds.length > 0) {
      send(treePatch({ upsertNodes, removeNodeIds, upsertEdges, removeEdgeIds }));
    }
    const summary = JSON.stringify(now.summary);
    if (summary !== known.summary) {
      send({ type: "trees.patch", reset: false, upsert: [now.summary], remove: [] });
    }
  };

  /** Sends the Your-turn rows unless this subscriber has them. */
  const sendRows = async (): Promise<void> => {
    const { rootId, projectId } = params;
    const rows = await readModel.nextRows({ rootId, projectId });
    const json = JSON.stringify(rows);
    if (closed || json === sentRows) return;
    sentRows = json;
    send({ type: "next.rows", ...(rootId === undefined ? {} : { rootId }), rows });
  };
  const refreshRows = coalesced(serial, sendRows);

  const changed = (treeId: TreeId): void => {
    serial(() => refresh(treeId));
    refreshRows();
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    stopChanges();
    activity.close();
  };

  // A tree that left the scope is still refreshed once, to remove it.
  const follow = (treeId: TreeId): void => {
    if (treeOfScope(treeId) !== undefined || sent.has(treeId)) changed(treeId);
  };

  /** The trees whose status counts this one: its starter's, or all when it is gone. */
  const startersOf = (treeId: TreeId): TreeId[] => {
    const tree = records.getTree(treeId);
    if (tree === undefined) return [...sent.keys()].filter((id) => id !== treeId);
    const starter = tree.driverId === null ? undefined : records.getThread(tree.driverId);
    return starter === undefined ? [] : [starter.treeId];
  };

  const stopChanges = records.onChange((change) => {
    const treeId = change.kind === "tree" ? change.id : records.getThread(change.id)?.treeId;
    if (treeId === undefined) return;
    follow(treeId);
    // Merge, close, reopen and archive all write the tree or its head, which share an id.
    if (change.id === treeId) for (const id of startersOf(treeId)) follow(id);
  });

  try {
    const trees =
      params.rootId === undefined
        ? records.listTrees(params.projectId === undefined ? {} : { projectId: params.projectId })
        : [records.getTree(params.rootId)].filter((tree) => tree !== undefined);
    const views = await Promise.all(
      trees.map(async (tree): Promise<[TreeId, TreeView | undefined]> => [
        tree.id,
        await view(tree.id),
      ]),
    );
    const shown = views.filter((entry): entry is [TreeId, TreeView] => entry[1] !== undefined);
    for (const [id, now] of shown) sent.set(id, remember(now));
    send(
      treePatch({
        reset: true,
        upsertNodes: shown.flatMap(([, now]) => now.nodes),
        upsertEdges: shown.flatMap(([, now]) => now.edges),
      }),
    );
    send({
      type: "trees.patch",
      reset: true,
      upsert: shown.map(([, now]) => now.summary),
      remove: [],
    });
    await sendRows();
    snapshotSent.open();
    return close;
  } catch (error) {
    close();
    throw error;
  }
}

function remember(view: TreeView): SentTree {
  return {
    nodes: new Map(view.nodes.map((node) => [node.id, JSON.stringify(node)])),
    edges: new Map(view.edges.map((edge) => [edge.id, JSON.stringify(edge)])),
    summary: JSON.stringify(view.summary),
  };
}
