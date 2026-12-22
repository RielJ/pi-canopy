import { type ContractRoute, RequestOnlySchema, ThreadParamsSchema } from "../route";
import {
  PreviewLogResponseSchema,
  PreviewParamsSchema,
  PreviewViewSchema,
  StartPreviewRequestSchema,
  ThreadPreviewsResponseSchema,
} from "./preview";

/** P2 previews: run a project's app command for a thread. */
export const previewRoutes = {
  threadPreviews: {
    method: "GET",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    response: ThreadPreviewsResponseSchema,
  },
  startPreview: {
    method: "POST",
    path: "/threads/:id/previews",
    params: ThreadParamsSchema,
    body: StartPreviewRequestSchema,
    response: PreviewViewSchema,
  },
  stopPreview: {
    method: "POST",
    path: "/previews/:previewId/stop",
    params: PreviewParamsSchema,
    body: RequestOnlySchema,
    response: PreviewViewSchema,
  },
  refreshPreview: {
    method: "POST",
    path: "/previews/:previewId/refresh",
    params: PreviewParamsSchema,
    body: RequestOnlySchema,
    response: PreviewViewSchema,
  },
  previewLog: {
    method: "GET",
    path: "/previews/:previewId/log",
    params: PreviewParamsSchema,
    response: PreviewLogResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
