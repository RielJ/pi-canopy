import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { parseThreadLinkShortId } from "@pi-canopy/shared/contract/threads/short-id";

/** A Markdown link target that names a thread (W12.5). */
export type ThreadLinkTarget =
  | { kind: "route"; rootId: string; threadId: string }
  | { kind: "short-id"; shortId: string };

/** A thread link target that names a thread the graph knows. */
export type ResolvedThreadLink = { rootId: string; threadId: string; title: string };

const ROUTE = /^\/r\/([^/?#\s]+)\/t\/([^/?#\s]+)\/?$/;

/** The thread a link target names (`/r/<rootId>/t/<threadId>` or `thread:<shortId>`), or `null`. */
export function parseThreadLinkTarget(href: string): ThreadLinkTarget | null {
  const route = ROUTE.exec(href);
  if (route !== null) {
    const [, rootId = "", threadId = ""] = route;
    return { kind: "route", rootId, threadId };
  }
  const shortId = parseThreadLinkShortId(href);
  return shortId === null ? null : { kind: "short-id", shortId };
}

/** The thread `target` names among `nodes`, or `null` when it is unknown or deleted. */
export function resolveThreadLink(
  target: ThreadLinkTarget,
  nodes: ReadonlyMap<string, TreeNode>,
): ResolvedThreadLink | null {
  const node =
    target.kind === "route"
      ? nodes.get(target.threadId)
      : [...nodes.values()].find((candidate) => candidate.shortId === target.shortId);
  if (node === undefined) return null;
  if (target.kind === "route" && node.rootId !== target.rootId) return null;
  return { rootId: node.rootId, threadId: node.id, title: node.title };
}
