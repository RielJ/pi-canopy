import type { ContractRoute } from "../route";
import { ProjectParamsSchema } from "../route";
import { ProjectSetupViewSchema, PutProjectSetupRequestSchema } from "./project-setup";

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
} as const satisfies Record<string, ContractRoute>;
