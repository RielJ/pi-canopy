import type { ContractRoute } from "../route";
import { AckResponseSchema, ProjectParamsSchema, RequestOnlySchema } from "../route";
import {
  ProjectSetupViewSchema,
  PutProjectSetupRequestSchema,
  SendSetupMessageRequestSchema,
} from "./project-setup";

/** First-time project setup (pi-kit PS). Settings → Projects edits the same records (PS-6). */
export const projectSetupRoutes = {
  getProjectSetup: {
    method: "GET",
    path: "/projects/:id/setup",
    params: ProjectParamsSchema,
    response: ProjectSetupViewSchema,
  },
  putProjectSetup: {
    method: "PUT",
    path: "/projects/:id/setup",
    params: ProjectParamsSchema,
    body: PutProjectSetupRequestSchema,
    response: ProjectSetupViewSchema,
  },
  /** The reply arrives over sync, on `setupThreadId`. */
  sendSetupMessage: {
    method: "POST",
    path: "/projects/:id/setup/messages",
    params: ProjectParamsSchema,
    body: SendSetupMessageRequestSchema,
    response: AckResponseSchema,
  },
  abortSetupAgent: {
    method: "POST",
    path: "/projects/:id/setup/abort",
    params: ProjectParamsSchema,
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
