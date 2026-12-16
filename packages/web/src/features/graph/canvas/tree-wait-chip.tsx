import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

type TreeWait = NonNullable<TreeNode["waitsFor"]>;

/** The chip's lead: "Waiting for" while the blockers run, "Blocked:" once one closed (AC-7). */
export function treeWaitLead(wait: Pick<TreeWait, "status">): string {
  return wait.status === "blocked" ? "Blocked:" : "Waiting for";
}

/** The chip's tail: blocked trees read "<title> closed". */
export function treeWaitTail(wait: Pick<TreeWait, "status">): string {
  return wait.status === "blocked" ? " closed" : "";
}

/** The whole wait as one sentence, for the card's accessible name. */
export function treeWaitText(wait: TreeWait): string {
  return `${treeWaitLead(wait)} ${wait.trees.map((tree) => tree.title).join(", ")}${treeWaitTail(wait)}`;
}

/**
 * Multi-tree Grow FR-V3: a chip above a waiting root HEAD that names the trees it waits for, each
 * a link to that tree's HEAD. No edge joins two trees, so this is the cue. It sits outside the
 * card's button (a link cannot nest in a button) and above it, where a root has no edges.
 */
export function TreeWaitChip({ wait }: { wait: TreeWait }) {
  return (
    <span
      data-testid="tree-wait-chip"
      className={cn(
        "absolute bottom-full left-0 mb-1 flex max-w-full items-center whitespace-pre rounded-full px-2 py-0.5 text-micro font-medium",
        wait.status === "blocked"
          ? "bg-destructive/15 text-destructive"
          : "border border-dashed border-foreground/40 bg-muted text-foreground",
      )}
    >
      <span className="shrink-0">{treeWaitLead(wait)} </span>
      {wait.trees.map((tree, index) => (
        <span key={tree.rootId} className="flex min-w-0 items-center">
          {index > 0 ? ", " : null}
          <Link
            from="/p/$projectId"
            to="/p/$projectId/r/$rootId/t/$threadId"
            params={{ rootId: tree.rootId, threadId: tree.rootId }}
            className="truncate underline underline-offset-2"
          >
            {tree.title}
          </Link>
        </span>
      ))}
      {wait.status === "blocked" ? <span className="shrink-0">{treeWaitTail(wait)}</span> : null}
    </span>
  );
}
