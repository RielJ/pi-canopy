import { z } from "zod";
// CP3b-2: move schema into the contract
import {
  CloseTreeRequestSchema,
  CloseTreeResponseSchema,
  CreateRootRequestSchema,
  ReopenTreeRequestSchema,
  ReopenTreeResponseSchema,
  ThreadParamsSchema,
} from "../../api/endpoints";
import type { ContractRoute } from "../route";
import { TreeSummarySchema } from "./tree";

export const ListTreesQuerySchema = z.object({ projectId: z.string().min(1).optional() });
export const ListTreesResponseSchema = z.object({ trees: z.array(TreeSummarySchema) });
export type ListTreesResponse = z.infer<typeof ListTreesResponseSchema>;
export const CreateTreeResponseSchema = z.object({ tree: TreeSummarySchema });
export type CreateTreeResponse = z.infer<typeof CreateTreeResponseSchema>;

/** Trees: list, create, close and reopen. */
export const treeRoutes = {
  listTrees: {
    method: "GET",
    path: "/roots",
    query: ListTreesQuerySchema,
    response: ListTreesResponseSchema,
  },
  createTree: {
    method: "POST",
    path: "/roots",
    body: CreateRootRequestSchema,
    response: CreateTreeResponseSchema,
  },
  closeTree: {
    method: "POST",
    path: "/threads/:id/close-tree",
    params: ThreadParamsSchema,
    body: CloseTreeRequestSchema,
    response: CloseTreeResponseSchema,
  },
  reopenTree: {
    method: "POST",
    path: "/threads/:id/reopen-tree",
    params: ThreadParamsSchema,
    body: ReopenTreeRequestSchema,
    response: ReopenTreeResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
