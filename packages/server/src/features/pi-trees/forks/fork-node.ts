/**
 * Fork for pi nodes (option1-rewrite.md S34): a new node below the source whose conversation is
 * the source's up to an entry. The row records where its session comes from (`NodeRow.fork`) and
 * the node opens at once; the host writes the fork file into the node's own session folder under
 * the source's pi session id, so the prompt cache carries over (SP2). If the server dies between
 * the host writing the file and the row recording it, `NodeRuntime.reattach` opens the node again
 * and the host returns the file it already wrote.
 */
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { Logger } from "pino";
import type { BranchResult, ForkInput } from "@/features/threads/forks/branches";
import type { PiForks } from "@/features/threads/forks/pi-forks";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import { isDropped } from "../children/children";
import { nodeWrites } from "../tools/tool-list";
import type { NodeRow, TreeRows } from "../tree-rows";

/** The fork's role: the source's, moved to a discuss or build role when `mode` asks for one. */
export function forkRole(source: ThreadRole, root: ThreadRole, mode?: ThreadMode): ThreadRole {
  const writes = mode === undefined ? nodeWrites(source) : mode === "build";
  if (writes) {
    if (source === "feature_build" || source === "plain_build") return source;
    return root === "feature_head" ? "feature_build" : "plain_build";
  }
  if (source === "sub_head" || source === "helper" || source === "plain_discuss") return source;
  return "plain_discuss";
}

/** The pi entry id at `anchor` (a position in the source's file), or its newest entry's. */
async function leafAt(
  file: string,
  anchor: string | undefined,
): Promise<{ ok: true; leaf: string } | { ok: false; result: BranchResult }> {
  const { entries } = await readSessionFile(file);
  if (anchor === undefined) {
    const newest = entries.at(-1);
    if (newest === undefined) {
      return {
        ok: false,
        result: { kind: "conflict", message: "This node has said nothing yet." },
      };
    }
    return { ok: true, leaf: newest.entry.id };
  }
  const entry = /^[0-9]+$/.test(anchor) ? entries[Number(anchor)] : undefined;
  if (entry === undefined) {
    return {
      ok: false,
      result: { kind: "bad_request", message: "anchorEntryId is not an entry of this thread" },
    };
  }
  return { ok: true, leaf: entry.entry.id };
}

export function createPiForks({
  rows,
  reader,
  open,
  log,
}: {
  readonly rows: TreeRows;
  readonly reader: TreeReader;
  /** Opens the node's session; for a fork, the host writes the fork file. */
  readonly open: (nodeId: string) => Promise<unknown>;
  readonly log: Logger;
}): PiForks {
  function opened(node: NodeRow): void {
    open(node.id).catch((err: unknown) =>
      log.warn({ err, nodeId: node.id }, "could not open a forked pi node"),
    );
  }

  return {
    async fork(input: ForkInput): Promise<BranchResult> {
      const done = rows.nodeByRequest(input.requestId);
      if (done !== undefined) return { kind: "existing", threadId: done.id };
      const source = rows.node(input.parentId);
      if (source === undefined) return { kind: "not_found", message: "Unknown thread." };
      if (rows.tree(source.treeId)?.archived === true) {
        return { kind: "conflict", message: "This tree is closed. Reopen it to fork." };
      }
      const record = await reader.node(source.id);
      if (record !== undefined && (await isDropped(reader, record))) {
        return { kind: "conflict", message: "This node was removed from its tree." };
      }
      if (source.sessionFile === undefined) {
        return { kind: "conflict", message: "This node has said nothing yet." };
      }
      const leaf = await leafAt(source.sessionFile, input.anchorEntryId);
      if (!leaf.ok) return leaf.result;
      const root = rows.nodes(source.treeId).find((node) => node.parentId === undefined);

      // Checked again after the read above: no await between this check and the insert.
      const raced = rows.nodeByRequest(input.requestId);
      if (raced !== undefined) return { kind: "existing", threadId: raced.id };
      const [node] = rows.addNodes(source.treeId, [
        {
          parentId: source.id,
          role: forkRole(source.role, root?.role ?? source.role, input.mode),
          title: input.title,
          fork: { from: source.sessionFile, leaf: leaf.leaf },
          requestId: input.requestId,
        },
      ]);
      if (node === undefined) throw new Error("addNodes returned no node");
      opened(node);
      return { kind: "created", threadId: node.id };
    },
  };
}
