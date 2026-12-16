import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";

type ChainView = NonNullable<TreeNode["chain"]>;

/** Tree workflow U6: where a Build node sits in its chain, and what it waits for. */
export function chainLineText(chain: ChainView): string {
  const step = `Chain step ${chain.step} of ${chain.of}, shared worktree`;
  return chain.after === undefined ? step : `${step} · waits for "${chain.after.title}"`;
}

/** Under a chain node's title: its step, and the earlier node that must be Done first. */
export function ChainLine({ chain }: { chain: ChainView }) {
  return <p className="truncate text-xs leading-5 text-muted-foreground">{chainLineText(chain)}</p>;
}
