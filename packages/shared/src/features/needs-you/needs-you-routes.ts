import type { ContractRoute } from "../route";
import { ThreadParamsSchema } from "../route";
import { NeedsYouViewSchema } from "./needs-you";

/** A HEAD's Needs-you dock (pi-kit NY-1). Updates arrive as `thread.needsYou` on the thread topic. */
export const needsYouRoutes = {
  needsYou: {
    method: "GET",
    path: "/threads/:id/needs-you",
    params: ThreadParamsSchema,
    response: NeedsYouViewSchema,
    deferred: true,
  },
} as const satisfies Record<string, ContractRoute>;
