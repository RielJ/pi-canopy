// CP3b-2: move schema into the contract
import {
  AckResponseSchema,
  AddProjectRequestSchema,
  BrowseFsQuerySchema,
  BrowseFsResponseSchema,
  GitInitRequestSchema,
  GitInitResponseSchema,
  ListBranchesResponseSchema,
  ListProjectsResponseSchema,
  ProjectParamsSchema,
  ProjectResponseSchema,
  RemoveProjectRequestSchema,
  StatusQuerySchema,
  StopAllProjectRequestSchema,
  StopAllProjectResponseSchema,
  UpdateProjectRequestSchema,
} from "../../api/endpoints";
import { ArchivedRootsResponseSchema } from "../../archive/archive-api";
import { StatusViewSchema } from "../../projects/status-view";
import type { ContractRoute } from "../route";

/** Projects, the folder browser, status, branches and archived trees. */
export const projectRoutes = {
  listProjects: {
    method: "GET",
    path: "/projects",
    response: ListProjectsResponseSchema,
  },
  addProject: {
    method: "POST",
    path: "/projects",
    body: AddProjectRequestSchema,
    response: ProjectResponseSchema,
  },
  updateProject: {
    method: "PATCH",
    path: "/projects/:id",
    params: ProjectParamsSchema,
    body: UpdateProjectRequestSchema,
    response: ProjectResponseSchema,
  },
  removeProject: {
    method: "DELETE",
    path: "/projects/:id",
    params: ProjectParamsSchema,
    body: RemoveProjectRequestSchema,
    response: AckResponseSchema,
  },
  stopAllProject: {
    method: "POST",
    path: "/projects/:id/stop-all",
    params: ProjectParamsSchema,
    body: StopAllProjectRequestSchema,
    response: StopAllProjectResponseSchema,
  },
  getStatus: {
    method: "GET",
    path: "/status",
    query: StatusQuerySchema,
    response: StatusViewSchema,
  },
  browseFs: {
    method: "GET",
    path: "/fs/browse",
    query: BrowseFsQuerySchema,
    response: BrowseFsResponseSchema,
  },
  gitInit: {
    method: "POST",
    path: "/fs/git-init",
    body: GitInitRequestSchema,
    response: GitInitResponseSchema,
  },
  listBranches: {
    method: "GET",
    path: "/projects/:id/branches",
    params: ProjectParamsSchema,
    response: ListBranchesResponseSchema,
  },
  /** The archived Durable trees (S45): read-only, shown from their snapshot. */
  listArchivedRoots: {
    method: "GET",
    path: "/archive/roots",
    response: ArchivedRootsResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
