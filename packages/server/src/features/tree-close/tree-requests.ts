/**
 * Close and Reopen idempotency: `canopy.treeRequests`, keyed by the request's `requestId`, written
 * in the commit that closes or reopens the tree. A replay finds it and returns the same result; a
 * Close replay also retries the worktrees still in place. Close's WIP commits are appended as the
 * git step makes them, so every replay lists all of them.
 */
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { WipCommit } from "@pi-canopy/shared/api/endpoints";
import type { ClosedTreeView } from "@pi-canopy/shared/api/views";

export type TreeRequestDoc =
  | {
      readonly kind: "close";
      readonly rootId: string;
      readonly closed: ClosedTreeView;
      wipCommits: WipCommit[];
    }
  | { readonly kind: "reopen"; readonly rootId: string };

export const TreeRequests = defineDocFamily<TreeRequestDoc, TreeRequestDoc>({
  kind: "canopy.treeRequests",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});
