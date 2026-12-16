import { z } from "zod";
import { HarnessIdSchema } from "../harness";
import type { ContractRoute } from "../route";
import { ListHarnessesResponseSchema, SetSmallModelRequestSchema } from "./harness-settings";
import { ModelsViewSchema } from "./models";
import { SetDenyListRequestSchema } from "./pi-panel";

export const ModelsQuerySchema = z.object({ harness: HarnessIdSchema });
export type ModelsQuery = z.infer<typeof ModelsQuerySchema>;

export const HarnessParamsSchema = z.object({ harness: HarnessIdSchema });

/** Models and harnesses (`?harness=` picks whose models). */
export const modelRoutes = {
  listModels: {
    method: "GET",
    path: "/models",
    query: ModelsQuerySchema,
    response: ModelsViewSchema,
  },
  listHarnesses: {
    method: "GET",
    path: "/harnesses",
    response: ListHarnessesResponseSchema,
  },
  setSmallModel: {
    method: "PUT",
    path: "/harnesses/:harness/small-model",
    params: HarnessParamsSchema,
    body: SetSmallModelRequestSchema,
    response: ListHarnessesResponseSchema,
  },
  /**
   * Replaces one host class's deny-list. Sessions opened afterwards use it; running sessions keep
   * their extensions.
   */
  setDenyList: {
    method: "PUT",
    path: "/harnesses/pi/deny-list",
    body: SetDenyListRequestSchema,
    response: ListHarnessesResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
