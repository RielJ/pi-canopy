// CP3b-2: move schema into the contract
import { FileQuerySchema, FileViewSchema, ThreadParamsSchema } from "../../api/endpoints";
import { GateLogResponseSchema } from "../../gate/gate";
import type { ContractRoute } from "../route";
import { DiffViewSchema, ThreadOverviewSchema } from "./side-panel";

/** The chat side panel: one thread's overview, diff, files and gate log. */
export const sidePanelRoutes = {
  overview: {
    method: "GET",
    path: "/threads/:id/overview",
    params: ThreadParamsSchema,
    response: ThreadOverviewSchema,
  },
  diff: {
    method: "GET",
    path: "/threads/:id/diff",
    params: ThreadParamsSchema,
    response: DiffViewSchema,
  },
  file: {
    method: "GET",
    path: "/threads/:id/files",
    params: ThreadParamsSchema,
    query: FileQuerySchema,
    response: FileViewSchema,
  },
  gateLog: {
    method: "GET",
    path: "/threads/:id/gate-log",
    params: ThreadParamsSchema,
    response: GateLogResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
