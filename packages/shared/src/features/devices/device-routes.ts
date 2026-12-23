import { AckResponseSchema, type ContractRoute, RequestOnlySchema } from "../route";
import { PairLinkViewSchema } from "./pairing";
import { RestartStatusResponseSchema, UpdateStatusSchema } from "./server-update";
import { DeviceParamsSchema, SetDeviceShellsRequestSchema, ThisDeviceSchema } from "./shell-access";

/** Pairing a device, its shell access, and restarting or updating the server. */
export const deviceRoutes = {
  createPairLink: {
    method: "POST",
    path: "/pair-links",
    body: RequestOnlySchema,
    response: PairLinkViewSchema,
  },
  thisDevice: {
    method: "GET",
    path: "/devices/current",
    response: ThisDeviceSchema,
  },
  /** 403 `local_only` unless the request comes from the machine canopy runs on. */
  setDeviceShells: {
    method: "PUT",
    path: "/devices/:id/shells",
    params: DeviceParamsSchema,
    body: SetDeviceShellsRequestSchema,
    response: AckResponseSchema,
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
