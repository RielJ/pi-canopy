import type { ContractRoute } from "../route";
import { ThreadParamsSchema } from "../route";
import {
  ChangesQuerySchema,
  ChangesResponseSchema,
  TreeChangesQuerySchema,
  TreeChangesResponseSchema,
} from "./changes";

/** The Changes view: snapshot diffs for a node, or grouped by node for a HEAD (pi-kit RV-1, RV-2). */
export const changesRoutes = {
  /** Cumulative across the node's turns unless `turn` or `commit` narrows it. */
  changes: {
    method: "GET",
    path: "/threads/:id/changes",
    params: ThreadParamsSchema,
    query: ChangesQuerySchema,
    response: ChangesResponseSchema,
    deferred: true,
  },
  /** A HEAD's or sub-head's subtree, grouped by node. */
  treeChanges: {
    method: "GET",
    path: "/threads/:id/changes/tree",
    params: ThreadParamsSchema,
    query: TreeChangesQuerySchema,
    response: TreeChangesResponseSchema,
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
