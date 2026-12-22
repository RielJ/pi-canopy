import {
  AckResponseSchema,
  type ContractRoute,
  ProjectParamsSchema,
  RequestOnlySchema,
  ThreadParamsSchema,
} from "../route";
import { CreatedThreadResponseSchema } from "../threads/thread-requests";
import {
  CleanupFeatureRequestSchema,
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
  StartProjectImproveRequestSchema,
} from "./grow";

/** Grow / improve and the feature root (P1). Clean up is designed and schematized, not built yet. */
export const growRoutes = {
  startProjectImprove: {
    method: "POST",
    path: "/projects/:id/improve",
    params: ProjectParamsSchema,
    body: StartProjectImproveRequestSchema,
    response: CreatedThreadResponseSchema,
  },
  confirmFeatureComplete: {
    method: "POST",
    path: "/threads/:id/feature-complete",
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
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
