import type {
  DriverProgress,
  DriverTree,
  FeatureStatus,
} from "@pi-canopy/shared/contract/grow/grow";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon, NetworkIcon } from "lucide-react";

/** Thread-structure FR-D1: a HEAD-led feature's state, as its Improve list item shows it. */
export const FEATURE_STATUS_LABEL: Record<FeatureStatus, string> = {
  waiting: "Waiting",
  blocked: "Blocked",
  running: "Running",
  needs_you: "Your turn",
  done: "Done",
  merged: "Merged",
};

/** FR-I12: `3/7 nodes done · 1 need you`. */
export function driverProgressText({ done, total, needsYou }: DriverProgress): string {
  return `${done}/${total} nodes done · ${needsYou} need you`;
}

const TREE_LINK =
  "relative z-10 -my-2 inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline-offset-4 outline-none focus-visible:underline pointer-coarse:min-h-10 [@media(hover:hover)]:hover:underline";

/**
 * Why a tree has not started, or nothing: "Waiting for A, B" while its blockers are open,
 * "Blocked: A closed" when one closed without merging (multi-tree Grow FR-W6).
 */
export function treeWaitText(tree: Pick<DriverTree, "status" | "waitsOn">): string | undefined {
  const titles = tree.waitsOn.map((blocker) => blocker.title).join(", ");
  if (titles === "") return undefined;
  if (tree.status === "blocked") return `Blocked: ${titles} closed`;
  if (tree.status === "waiting") return `Waiting for ${titles}`;
  return undefined;
}

/**
 * Multi-tree Grow FR-V2: a driver's trees on its Improve list item, oldest first. Each line names
 * the tree, its status and progress, and links its graph and its HEAD's chat. The links sit above
 * the row's cover link (`z-10`) like the single-tree links in `DriverRow`.
 */
export function DriverTrees({ trees }: { trees: readonly DriverTree[] }) {
  return (
    <ul aria-label="Trees" className="flex flex-col gap-1 text-xs text-muted-foreground">
      {trees.map((tree) => {
        const wait = treeWaitText(tree);
        return (
          <li
            key={tree.rootId}
            data-tree-status={tree.status}
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
          >
            <span className="min-w-0 truncate font-medium text-foreground" title={tree.title}>
              {tree.title}
            </span>
            <span className="font-medium text-foreground">{FEATURE_STATUS_LABEL[tree.status]}</span>
            {wait === undefined ? (
              <span className="tabular-nums">{driverProgressText(tree.progress)}</span>
            ) : (
              <span>{wait}</span>
            )}
            <Link
              from="/p/$projectId"
              to="/p/$projectId/r/$rootId"
              params={{ rootId: tree.rootId }}
              aria-label={`${tree.title} graph`}
              className={TREE_LINK}
            >
              <NetworkIcon aria-hidden className="size-3.5 shrink-0" />
              Graph
            </Link>
            <Link
              from="/p/$projectId"
              to="/p/$projectId/r/$rootId/t/$threadId"
              params={{ rootId: tree.rootId, threadId: tree.rootId }}
              aria-label={`${tree.title} HEAD chat`}
              className={TREE_LINK}
            >
              <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
              HEAD chat
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
