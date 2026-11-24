import type { GraphNode } from "@pi-canopy/shared/api/views";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { formatThreadStatus, type ThreadStatus } from "@pi-canopy/shared/threads/thread-status";

/**
 * The open thread's ancestry from the root's HEAD down to the thread itself (W10.1), from the root
 * graph topic's `parentId` chain. A parent the topic doesn't list (not loaded yet) ends the walk,
 * so the path starts at the highest known ancestor. Empty until the thread itself is listed.
 */
export function threadPath(nodes: ReadonlyMap<string, GraphNode>, threadId: string): GraphNode[] {
  const path: GraphNode[] = [];
  const seen = new Set<string>();
  let node = nodes.get(threadId);
  // `seen` guards a malformed chain; the server rejects parent cycles, so it never trips in use.
  while (node !== undefined && !seen.has(node.id)) {
    seen.add(node.id);
    path.push(node);
    node = node.parentId === null ? undefined : nodes.get(node.parentId);
  }
  return path.toReversed();
}

/** One position in the breadcrumb row: a thread, or the `…` button holding the hidden ones. */
export type CrumbItem =
  | { readonly kind: "crumb"; readonly node: GraphNode }
  | { readonly kind: "more"; readonly nodes: readonly GraphNode[] };

/** Crumbs a wide row shows in full; a longer path collapses its middle into `…`. */
export const MAX_WIDE_CRUMBS = 4;

/**
 * What the breadcrumb row shows for a path (W10.1). A root shows none: its title is the heading.
 * Wide: every crumb up to {@link MAX_WIDE_CRUMBS}, else `Root › … › Parent › Current`. Narrow
 * (phones): `… › Parent › Current`, or `Root › Current` when the parent is the root.
 */
export function crumbLayout(path: readonly GraphNode[], narrow: boolean): CrumbItem[] {
  if (path.length <= 1) return [];
  const crumb = (node: GraphNode): CrumbItem => ({ kind: "crumb", node });
  const parent = path.at(-2);
  const current = path.at(-1);
  if (parent === undefined || current === undefined) return [];
  if (narrow) {
    const hidden = path.slice(0, -2);
    return hidden.length === 0
      ? [crumb(parent), crumb(current)]
      : [{ kind: "more", nodes: hidden }, crumb(parent), crumb(current)];
  }
  if (path.length <= MAX_WIDE_CRUMBS) return path.map(crumb);
  const [root] = path;
  if (root === undefined) return [];
  return [crumb(root), { kind: "more", nodes: path.slice(1, -2) }, crumb(parent), crumb(current)];
}

/** How a thread's runs execute: Discuss runs in parallel; Build waits for a slot unless off-queue. */
export type Execution = "parallel" | "queued" | "off-queue";

/**
 * The thread's execution label (W10.6). Discuss is always `parallel`. Build follows the thread's
 * effective `buildExecution` setting (W10.3).
 */
export function executionOf(mode: ThreadMode, buildExecution: BuildExecution): Execution {
  if (mode === "discuss") return "parallel";
  return buildExecution === "off_queue" ? "off-queue" : "queued";
}

const MODE_LABEL: Record<ThreadMode, string> = { discuss: "Discuss", build: "Build" };

/**
 * The header subline (W10.6): `model · Mode · execution`, plus `about <short SHA>` on a root.
 * An Improve chat (W13.4) passes `status`, which takes the execution's place:
 * `model · Mode · status`. A thread with no model yet leaves the model out.
 */
export function headerSubline({
  model,
  mode,
  buildExecution,
  status,
  baseShortSha,
}: {
  model: string | null;
  mode: ThreadMode;
  buildExecution: BuildExecution;
  /** The thread's status, shown instead of the execution (Improve chats only). */
  status?: ThreadStatus;
  /** The root's abbreviated base commit; only a root passes it. */
  baseShortSha?: string;
}): string {
  const third =
    status === undefined ? executionOf(mode, buildExecution) : formatThreadStatus(status);
  const parts = [model, MODE_LABEL[mode], third];
  if (baseShortSha !== undefined && baseShortSha !== "") parts.push(`about ${baseShortSha}`);
  return parts.filter((part) => part !== null && part !== "").join(" · ");
}

/**
 * The composer's placeholder (W10.6), from the thread's mode and execution: Discuss runs are
 * parallel and never queue; Build says whether it waits for a slot.
 */
export function composerPlaceholder(mode: ThreadMode, buildExecution: BuildExecution): string {
  return mode === "build"
    ? `Build (${executionOf(mode, buildExecution)})…`
    : `Discuss (${executionOf(mode, buildExecution)}, off-queue)…`;
}
