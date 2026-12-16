import { type ContractRoute, ThreadParamsSchema } from "../route";
import {
  BackgroundMemberFileResponseSchema,
  BackgroundMemberParamsSchema,
  ListBackgroundRunsResponseSchema,
} from "./background-runs";

/** Background runs a node or a Terminal tab started, and one member's prompt or output. */
export const backgroundRunRoutes = {
  /** Oldest first. Empty for a thread that started none. */
  listBackgroundRuns: {
    method: "GET",
    path: "/threads/:id/background-runs",
    params: ThreadParamsSchema,
    response: ListBackgroundRunsResponseSchema,
  },
  /** One member's prompt or final output, as markdown. */
  backgroundMemberFile: {
    method: "GET",
    path: "/threads/:id/background-runs/:runId/members/:key/:file",
    params: BackgroundMemberParamsSchema,
    response: BackgroundMemberFileResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
