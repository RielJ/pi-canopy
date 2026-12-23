import {
  AckResponseSchema,
  type ContractRoute,
  ProjectParamsSchema,
  RequestOnlySchema,
} from "../route";
import {
  AddProjectRequestSchema,
  ArchivedRootsResponseSchema,
  BrowseFsQuerySchema,
  BrowseFsResponseSchema,
  SearchFsQuerySchema,
  SearchFsResponseSchema,
  GitInitRequestSchema,
  GitInitResponseSchema,
  ListBranchesResponseSchema,
  ListProjectsResponseSchema,
  ProjectResponseSchema,
  StatusQuerySchema,
  StatusViewSchema,
  StopAllProjectResponseSchema,
  UpdateProjectRequestSchema,
} from "./project-requests";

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
    body: RequestOnlySchema,
    response: AckResponseSchema,
  },
  stopAllProject: {
    method: "POST",
    path: "/projects/:id/stop-all",
    params: ProjectParamsSchema,
    body: RequestOnlySchema,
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
  searchFs: {
    method: "GET",
    path: "/fs/search",
    query: SearchFsQuerySchema,
    response: SearchFsResponseSchema,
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
  /** The trees archived read-only, shown from their snapshot. */
  listArchivedRoots: {
    method: "GET",
    path: "/archive/roots",
    response: ArchivedRootsResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
