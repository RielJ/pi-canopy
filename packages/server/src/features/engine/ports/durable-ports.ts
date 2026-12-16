/**
 * {@link CanopyPorts} for trees on the Durable engine, so a ported {@link CanopyTool} runs there
 * through `toDurableTool`. Deleted with the Durable path (option1-rewrite.md slice 47).
 *
 * Only what ported tools use is here. A port method no ported tool needs yet throws, naming the
 * method, so a tool that starts to use it fails its Durable test instead of doing nothing.
 */
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import type { CanopyPorts } from "@/features/engine/tools/canopy-tool";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { projectIdOf } from "@/features/threads/views/views";
import type { NodeEngine } from "./node-engine";
import type { NodeRecord, TreeStore } from "./tree-store";

function notPorted(method: string): Error {
  return new Error(`${method} is not available on Durable trees yet`);
}

/** A Durable thread as a node, or undefined when it has no row or was deleted. */
export function durableNode(
  projection: ThreadProjection,
  threadId: string,
): NodeRecord | undefined {
  const thread = projection.thread(threadId);
  if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
  return {
    id: thread.id,
    treeId: thread.doc.rootId,
    parentId: thread.doc.parentId ?? undefined,
    projectId: projectIdOf(projection, thread),
    title: thread.doc.title,
    role: threadRole(thread.doc, (id) => projection.thread(id)?.doc),
  };
}

export function durablePorts({
  projection,
}: {
  /** Read on every call: the projection is built after the tools are registered. */
  projection: () => ThreadProjection;
}): CanopyPorts {
  const store: TreeStore = {
    node: async (nodeId) => durableNode(projection(), nodeId),
    members: () => Promise.reject(notPorted("TreeStore.members")),
    heads: () => Promise.reject(notPorted("TreeStore.heads")),
    read: () => Promise.reject(notPorted("TreeStore.read")),
    list: () => Promise.reject(notPorted("TreeStore.list")),
    // Durable trees add nodes through `propose_threads` and Launch; `TreeTx.addNode` is pi only.
    transact: () => Promise.reject(notPorted("TreeStore.transact")),
  };
  const engine: NodeEngine = {
    state: () => Promise.reject(notPorted("NodeEngine.state")),
    deliver: () => Promise.reject(notPorted("NodeEngine.deliver")),
    abort: () => Promise.reject(notPorted("NodeEngine.abort")),
  };
  return { store, engine };
}
