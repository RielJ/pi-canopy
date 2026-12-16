// CP3b-2: move schema into the contract
import { ThreadParamsSchema } from "../../api/endpoints";
import {
  BackgroundMemberFileResponseSchema,
  BackgroundMemberParamsSchema,
} from "../../background-runs/background-run";
import type { ContractRoute } from "../route";
import { ListBackgroundRunsResponseSchema } from "./background-runs";

/** Background runs a pi node or a Terminal tab started, and one member's prompt or output. */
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
