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

/** Grow / improve and the feature root (P1). Designed and schematized, not built yet. */
export const growRoutes = {
  startProjectImprove: {
    method: "POST",
    path: "/projects/:id/improve",
    params: ProjectParamsSchema,
    body: StartProjectImproveRequestSchema,
    response: CreatedThreadResponseSchema,
    deferred: true,
  },
  confirmFeatureComplete: {
    method: "POST",
    path: "/threads/:id/feature-complete",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
    deferred: true,
  },
  mergeFeature: {
    method: "POST",
    path: "/roots/:id/merge-feature",
    params: ThreadParamsSchema,
    body: RequestOnlySchema,
    response: MergeFeatureResultSchema,
    deferred: true,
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
