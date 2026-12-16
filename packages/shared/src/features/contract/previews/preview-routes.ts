import { type ContractRoute, RequestOnlySchema, ThreadParamsSchema } from "../route";
import {
  PreviewLogResponseSchema,
  PreviewParamsSchema,
  PreviewViewSchema,
  StartPreviewRequestSchema,
  ThreadPreviewsResponseSchema,
} from "./preview";

/** P2 previews. Designed and schematized, not built yet. */
export const previewRoutes = {
  threadPreviews: {
    method: "GET",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    response: ThreadPreviewsResponseSchema,
    deferred: true,
  },
  startPreview: {
    method: "POST",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    body: StartPreviewRequestSchema,
    response: PreviewViewSchema,
    deferred: true,
  },
  stopPreview: {
    method: "POST",
    path: "/previews/:previewId/stop",
    params: PreviewParamsSchema,
    body: RequestOnlySchema,
    response: PreviewViewSchema,
    deferred: true,
  },
  refreshPreview: {
    method: "POST",
    path: "/previews/:previewId/refresh",
    params: PreviewParamsSchema,
    body: RequestOnlySchema,
    response: PreviewViewSchema,
    deferred: true,
  },
  previewLog: {
    method: "GET",
    path: "/previews/:previewId/log",
    params: PreviewParamsSchema,
    response: PreviewLogResponseSchema,
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
