// CP3b-2: move schema into the contract
import {
  CleanupFeatureRequestSchema,
  ConfirmFeatureCompleteRequestSchema,
  CreatedThreadResponseSchema,
  AckResponseSchema,
  MergeFeatureRequestSchema,
  ProjectParamsSchema,
  StartProjectImproveRequestSchema,
  ThreadParamsSchema,
} from "../../api/endpoints";
import {
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "../../feature-roots/feature-root";
import type { ContractRoute } from "../route";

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
    body: ConfirmFeatureCompleteRequestSchema,
    response: AckResponseSchema,
    deferred: true,
  },
  mergeFeature: {
    method: "POST",
    path: "/roots/:id/merge-feature",
    params: ThreadParamsSchema,
    body: MergeFeatureRequestSchema,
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
