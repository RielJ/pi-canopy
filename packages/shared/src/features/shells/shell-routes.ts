import {
  AckResponseSchema,
  type ContractRoute,
  ProjectParamsSchema,
  RequestOnlySchema,
} from "../route";
import {
  CreateShellRequestSchema,
  ProjectShellsResponseSchema,
  RenameShellRequestSchema,
  ShellParamsSchema,
  ShellSchema,
  ShellsByDeviceResponseSchema,
} from "./shell";

/** Every write answers 403 `shells_off` on a device without shell access (SH-7). */
export const shellRoutes = {
  projectShells: {
    method: "GET",
    path: "/projects/:id/shells",
    params: ProjectParamsSchema,
    response: ProjectShellsResponseSchema,
  },
  shellsByDevice: {
    method: "GET",
    path: "/shells/by-device",
    response: ShellsByDeviceResponseSchema,
  },
  /** Starts no process: the shell starts at the first key press (SH-2). */
  createShell: {
    method: "POST",
    path: "/projects/:id/shells",
    params: ProjectParamsSchema,
    body: CreateShellRequestSchema,
    response: ShellSchema,
  },
  renameShell: {
    method: "PATCH",
    path: "/shells/:shellId",
    params: ShellParamsSchema,
    body: RenameShellRequestSchema,
    response: ShellSchema,
  },
  /** Ends whatever runs in it. */
  closeShell: {
    method: "POST",
    path: "/shells/:shellId/close",
    params: ShellParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
