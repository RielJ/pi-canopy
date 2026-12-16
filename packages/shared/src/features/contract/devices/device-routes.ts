// CP3b-2: move schema into the contract
import { AckResponseSchema } from "../../api/endpoints";
import { CreatePairLinkRequestSchema } from "../../auth/pair-link";
import { RestartRequestSchema, RestartStatusResponseSchema } from "../../installs/install";
import { UpdateRequestSchema, UpdateStatusSchema } from "../../update/update";
import type { ContractRoute } from "../route";
import { PairLinkViewSchema } from "./pairing";

/** Pairing a device, and restarting or updating the server. */
export const deviceRoutes = {
  createPairLink: {
    method: "POST",
    path: "/pair-links",
    body: CreatePairLinkRequestSchema,
    response: PairLinkViewSchema,
  },
  restartStatus: {
    method: "GET",
    path: "/server/restart",
    response: RestartStatusResponseSchema,
  },
  restartServer: {
    method: "POST",
    path: "/server/restart",
    body: RestartRequestSchema,
    response: AckResponseSchema,
  },
  updateStatus: {
    method: "GET",
    path: "/server/update",
    response: UpdateStatusSchema,
  },
  startUpdate: {
    method: "POST",
    path: "/server/update",
    body: UpdateRequestSchema,
    response: UpdateStatusSchema,
  },
} as const satisfies Record<string, ContractRoute>;
