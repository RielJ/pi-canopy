import { Button } from "@/components/ui/button";
import type { GraphSync } from "@/features/sync/graph-store";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { FileDiffIcon } from "lucide-react";
import { useHasNodesBelow } from "./changes-dialog";

/** Opens the Changes view, on a thread that can have changes: a build node, or one with nodes below. */
export function ChangesButton({
  graph,
  node,
  onOpen,
}: {
  graph: GraphSync;
  node: TreeNode | undefined;
  onOpen: () => void;
}) {
  const hasNodesBelow = useHasNodesBelow(graph, node?.id ?? "");
  if (node === undefined || (node.mode !== "build" && !hasNodesBelow)) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label="Changes"
      className="shrink-0 pointer-coarse:-my-1.5 pointer-coarse:h-11 max-sm:pointer-coarse:w-11"
      onClick={onOpen}
    >
      <FileDiffIcon aria-hidden />
      <span className="max-sm:hidden">Changes</span>
    </Button>
  );
}
