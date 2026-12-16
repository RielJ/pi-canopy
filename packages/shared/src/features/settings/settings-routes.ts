import { z } from "zod";
import { type ContractRoute, ProjectParamsSchema, RequestIdSchema } from "../route";
import {
  GlobalSettingsViewSchema,
  ProjectChecksViewSchema,
  ProjectSettingsViewSchema,
} from "./project-settings";

export const ProjectSettingsResponseSchema = z.object({ settings: ProjectSettingsViewSchema });
export type ProjectSettingsResponse = z.infer<typeof ProjectSettingsResponseSchema>;
export const PutProjectSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: ProjectSettingsViewSchema,
});
export type PutProjectSettingsRequest = z.infer<typeof PutProjectSettingsRequestSchema>;

export const GlobalSettingsResponseSchema = z.object({ settings: GlobalSettingsViewSchema });
export type GlobalSettingsResponse = z.infer<typeof GlobalSettingsResponseSchema>;
export const PutGlobalSettingsRequestSchema = z.object({
  requestId: RequestIdSchema,
  settings: GlobalSettingsViewSchema,
});
export type PutGlobalSettingsRequest = z.infer<typeof PutGlobalSettingsRequestSchema>;

export const ProjectChecksResponseSchema = z.object({
  available: z.boolean(),
  config: ProjectChecksViewSchema,
  errors: z.array(z.string()),
});
export type ProjectChecksResponse = z.infer<typeof ProjectChecksResponseSchema>;
export const PutProjectChecksRequestSchema = z.object({
  requestId: RequestIdSchema,
  config: ProjectChecksViewSchema,
});
export type PutProjectChecksRequest = z.infer<typeof PutProjectChecksRequestSchema>;

/** Project settings, project check config and global settings. */
export const settingsRoutes = {
  getProjectSettings: {
    method: "GET",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    response: ProjectSettingsResponseSchema,
  },
  putProjectSettings: {
    method: "PUT",
    path: "/projects/:id/settings",
    params: ProjectParamsSchema,
    body: PutProjectSettingsRequestSchema,
    response: ProjectSettingsResponseSchema,
  },
  getProjectChecks: {
    method: "GET",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    response: ProjectChecksResponseSchema,
  },
  putProjectChecks: {
    method: "PUT",
    path: "/projects/:id/check-config",
    params: ProjectParamsSchema,
    body: PutProjectChecksRequestSchema,
    response: ProjectChecksResponseSchema,
  },
  getGlobalSettings: {
    method: "GET",
    path: "/settings",
    response: GlobalSettingsResponseSchema,
  },
  putGlobalSettings: {
    method: "PUT",
    path: "/settings",
    body: PutGlobalSettingsRequestSchema,
    response: GlobalSettingsResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
