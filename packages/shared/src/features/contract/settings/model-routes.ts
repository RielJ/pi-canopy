import { z } from "zod";
// CP3b-2: move schema into the contract
import { SetDenyListRequestSchema, EngineStatusSchema } from "../../engine/engine-status";
import { HarnessIdSchema } from "../harness";
import type { ContractRoute } from "../route";
import { ListHarnessesResponseSchema, SetSmallModelRequestSchema } from "./harness-settings";
import { ModelsViewSchema } from "./models";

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
   * their extensions. Pi's extension deny-lists: the typed pi panel keeps its editor.
   */
  setDenyList: {
    method: "PUT",
    path: "/engine/deny-list",
    body: SetDenyListRequestSchema,
    response: EngineStatusSchema,
  },
} as const satisfies Record<string, ContractRoute>;
