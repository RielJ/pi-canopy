/**
 * The server's side of a pi node's `wrote` hook (slice 35b). The host reports the repository paths
 * a tool call changed; a path inside another live node's `owns` (`pi-owns.ts`) gets a warning in
 * the tool result, and its owner a notice it reads at the start of its next run. Nothing blocks.
 *
 * The host reports writes only on runs whose `before_agent_start` reply set `watchWrites`
 * ({@link watchesWrites}), so a tree with no other owners costs no `git status` per call.
 */
import { z } from "zod";
import { docKind, type TreeReader, type TreeStore } from "@/features/engine/ports/tree-store";
import { ownsHits, ownsWarning } from "@/features/runs/owns-guard";
import { nodeWrites } from "../tools/tool-list";
import { piNodeOwns } from "./pi-owns";

/**
 * A notice for a node's next run. Scope: the node that reads it. Key: unique per write and path,
 * so a replayed hook stores nothing new.
 */
export const PiNoticeDocs = docKind(
  "pi.notice",
  z.object({ text: z.string().min(1), at: z.int() }),
);

/** True when `nodeId` writes and another live node in its tree owns paths. */
export async function watchesWrites(reader: TreeReader, nodeId: string): Promise<boolean> {
  const node = await reader.node(nodeId);
  if (node === undefined || !nodeWrites(node.role)) return false;
  return ((await piNodeOwns(reader, nodeId))?.others.length ?? 0) > 0;
}

/** The warning for `paths`, written by `nodeId` in `toolCallId`; undefined when none is owned. */
export async function answerWrote(input: {
  store: TreeStore;
  nodeId: string;
  toolCallId: string;
  paths: readonly string[];
  now: () => number;
}): Promise<string | undefined> {
  const { store, nodeId, toolCallId, paths, now } = input;
  const owns = await piNodeOwns(store, nodeId);
  if (owns === undefined) return undefined;
  const hits = ownsHits(owns, paths);
  if (hits.length === 0) return undefined;
  const members = await store.members(owns.rootId);
  const titles = new Map(members.map((node) => [node.id, node.title]));
  const name = (id: string) => `"${titles.get(id) ?? id}" (${id})`;
  const at = now();
  await store.transact(async (tx) => {
    for (const hit of hits) {
      await tx.put(
        PiNoticeDocs,
        { scope: hit.ownerId, key: `owner-notice/${nodeId}/${toolCallId}/${hit.path}` },
        { text: `Node ${name(nodeId)} changed ${hit.path} (your owns).`, at },
      );
    }
  });
  return ownsWarning(hits, name);
}

/** Takes `nodeId`'s notices, oldest first, and removes them. */
export async function drainNotices(store: TreeStore, nodeId: string): Promise<string[]> {
  return store.transact(async (tx) => {
    const notices = await tx.list(PiNoticeDocs, nodeId);
    for (const { key } of notices) await tx.remove(PiNoticeDocs, { scope: nodeId, key });
    return notices.toSorted((a, b) => a.value.at - b.value.at).map(({ value }) => value.text);
  });
}
