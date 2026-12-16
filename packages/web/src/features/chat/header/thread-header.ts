import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";

/**
 * The open thread's ancestry from the root's HEAD down to the thread itself (W10.1), from the root
 * graph topic's `parentId` chain. A parent the topic doesn't list (not loaded yet) ends the walk,
 * so the path starts at the highest known ancestor. Empty until the thread itself is listed.
 */
export function threadPath(nodes: ReadonlyMap<string, TreeNode>, threadId: string): TreeNode[] {
  const path: TreeNode[] = [];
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

/** One position in the parent line: a thread, or the `…` button holding the hidden ones. */
export type CrumbItem =
  | { readonly kind: "crumb"; readonly node: TreeNode }
  | { readonly kind: "more"; readonly nodes: readonly TreeNode[] };

/** Ancestors a wide parent line shows in full; more collapse their middle into `…`. */
export const MAX_WIDE_CRUMBS = 3;

/**
 * The parent line above the header title (W10.1): the thread's ancestors, without the thread
 * itself, whose title is the heading below. A root shows none. Wide: every ancestor up to
 * {@link MAX_WIDE_CRUMBS}, else `Root › … › Parent`. Narrow (phones): `… › Parent`, or only the
 * parent when it is the root.
 */
export function crumbLayout(path: readonly TreeNode[], narrow: boolean): CrumbItem[] {
  const ancestors = path.slice(0, -1);
  const parent = ancestors.at(-1);
  if (parent === undefined) return [];
  const crumb = (node: TreeNode): CrumbItem => ({ kind: "crumb", node });
  if (narrow) {
    const hidden = ancestors.slice(0, -1);
    return hidden.length === 0 ? [crumb(parent)] : [{ kind: "more", nodes: hidden }, crumb(parent)];
  }
  if (ancestors.length <= MAX_WIDE_CRUMBS) return ancestors.map(crumb);
  const [root] = ancestors;
  if (root === undefined) return [];
  return [crumb(root), { kind: "more", nodes: ancestors.slice(1, -1) }, crumb(parent)];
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

/** The header's mode chip: a short label, and the full `Mode · execution` for its tooltip. */
export type ModeChip = { readonly label: string; readonly title: string };

/**
 * The mode chip before the header title (W10.6). Discuss always runs in parallel and Build queues
 * by default, so the label adds the execution only for an off-queue Build; the tooltip always
 * names it. An Improve chat (W13.4) never queues, so its chip leaves the execution out. The model
 * is not here: the composer's model chip shows it (DR.6).
 */
export function modeChip({
  mode,
  buildExecution,
  withExecution = true,
}: {
  mode: ThreadMode;
  buildExecution: BuildExecution;
  /** False leaves the execution out (Improve chats, which never queue). */
  withExecution?: boolean;
}): ModeChip {
  const label = MODE_LABEL[mode];
  if (!withExecution) return { label, title: label };
  const execution = executionOf(mode, buildExecution);
  const full = `${label} · ${execution}`;
  return { label: execution === "off-queue" ? full : label, title: full };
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
