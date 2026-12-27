import {
  AckResponseSchema,
  type ContractRoute,
  RequestOnlySchema,
  ThreadParamsSchema,
} from "../route";
import {
  CleanupFeatureRequestSchema,
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "./grow";

/** The feature root, and a session's word that all it started is finished. Clean up is designed and schematized, not built yet. */
export const growRoutes = {
  confirmFeatureComplete: {
    method: "POST",
    path: "/threads/:id/feature-complete",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  dismissFeatureComplete: {
    method: "POST",
    path: "/threads/:id/feature-complete/dismiss",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  mergeFeature: {
    method: "POST",
    path: "/roots/:id/merge-feature",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: MergeFeatureResultSchema,
  },
  cleanupFeature: {
    method: "POST",
    path: "/roots/:id/cleanup",
    params: ThreadParamsSchema,
    body: CleanupFeatureRequestSchema,
    response: CleanupFeatureResultSchema,
  },
} as const satisfies Record<string, ContractRoute>;
