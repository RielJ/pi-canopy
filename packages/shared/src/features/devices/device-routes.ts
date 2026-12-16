import { AckResponseSchema, type ContractRoute, RequestOnlySchema } from "../route";
import { PairLinkViewSchema } from "./pairing";
import { RestartStatusResponseSchema, UpdateStatusSchema } from "./server-update";

/** Pairing a device, and restarting or updating the server. */
export const deviceRoutes = {
  createPairLink: {
    method: "POST",
    path: "/pair-links",
    body: RequestOnlySchema,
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
    body: RequestOnlySchema,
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
    body: RequestOnlySchema,
    response: UpdateStatusSchema,
  },
} as const satisfies Record<string, ContractRoute>;
