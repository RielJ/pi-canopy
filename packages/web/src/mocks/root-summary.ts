import type { ThreadStatus } from "@pi-canopy/shared/contract/threads/thread-fields";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";

/**
 * A mock root: the fixtures' one row, from which the mock server projects the contract's
 * `TreeSummary` (`treeSummaryOf`). It is not a wire type. `archived` stands for the harness block's
 * `archived`, and `statusCounts` feeds the chat list's counts.
 */
export type RootSummary = Omit<TreeSummary, "tree"> & {
  statusCounts: Partial<Record<ThreadStatus["kind"], number>>;
  /** The root's HEAD is archived. */
  archived?: true;
};
