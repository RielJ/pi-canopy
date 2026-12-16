// CP3b-2: move schema into the contract
import {
  ListExtensionsResponseSchema,
  ListSkillsResponseSchema,
  ProjectParamsSchema,
  SkillFileParamsSchema,
  SkillFileResponseSchema,
} from "../../api/endpoints";
import {
  ApplyUpdateRequestSchema,
  CheckUpdatesRequestSchema,
  CheckUpdatesResponseSchema,
  InstallPreviewSchema,
  InstallRequestSchema,
  InstallResponseSchema,
  PreviewInstallRequestSchema,
  PreviewUpdateRequestSchema,
  SearchPackagesQuerySchema,
  SearchPackagesResponseSchema,
  SearchSkillsQuerySchema,
  SearchSkillsResponseSchema,
  UninstallRequestSchema,
  UninstallResponseSchema,
  UpdatePreviewSchema,
} from "../../installs/install";
import type { ContractRoute } from "../route";

/** Skills, extensions, the catalogs and installs (`.pi/plans/skills-packages-install-spec.md`). */
export const installRoutes = {
  listSkills: {
    method: "GET",
    path: "/projects/:id/skills",
    params: ProjectParamsSchema,
    response: ListSkillsResponseSchema,
  },
  readSkillFile: {
    method: "GET",
    path: "/projects/:id/skills/:scope/:name/file",
    params: SkillFileParamsSchema,
    response: SkillFileResponseSchema,
  },
  listExtensions: {
    method: "GET",
    path: "/projects/:id/extensions",
    params: ProjectParamsSchema,
    response: ListExtensionsResponseSchema,
  },
  searchSkillCatalog: {
    method: "GET",
    path: "/catalog/skills",
    query: SearchSkillsQuerySchema,
    response: SearchSkillsResponseSchema,
  },
  searchPackageCatalog: {
    method: "GET",
    path: "/catalog/packages",
    query: SearchPackagesQuerySchema,
    response: SearchPackagesResponseSchema,
  },
  previewInstall: {
    method: "POST",
    path: "/installs/preview",
    body: PreviewInstallRequestSchema,
    response: InstallPreviewSchema,
  },
  install: {
    method: "POST",
    path: "/installs",
    body: InstallRequestSchema,
    response: InstallResponseSchema,
  },
  checkInstallUpdates: {
    method: "POST",
    path: "/installs/check-updates",
    body: CheckUpdatesRequestSchema,
    response: CheckUpdatesResponseSchema,
  },
  previewInstallUpdate: {
    method: "POST",
    path: "/installs/update-preview",
    body: PreviewUpdateRequestSchema,
    response: UpdatePreviewSchema,
  },
  applyInstallUpdate: {
    method: "POST",
    path: "/installs/update",
    body: ApplyUpdateRequestSchema,
    response: InstallResponseSchema,
  },
  uninstall: {
    method: "POST",
    path: "/installs/uninstall",
    body: UninstallRequestSchema,
    response: UninstallResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
