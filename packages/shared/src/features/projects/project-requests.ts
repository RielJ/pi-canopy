import { z } from "zod";
import { ProjectIdSchema } from "../keys";
import { RequestIdSchema } from "../route";
import { ModelRefSchema } from "../threads/thread-requests";
import {
  AbsolutePathSchema,
  ArchivedRootSchema,
  BranchNameSchema,
  FsEntrySchema,
  ProjectNameSchema,
  ProjectViewSchema,
} from "./project";

/** `GET /projects`: live projects by `lastUsedAt`, newest first. */
export const ListProjectsResponseSchema = z.object({ projects: z.array(ProjectViewSchema) });
export type ListProjectsResponse = z.infer<typeof ListProjectsResponseSchema>;

/**
 * `POST /projects`. `path` is resolved to its realpath. `name` defaults to the folder name and
 * `baseBranch` to the repo's current branch. A path that belongs to a removed project restores it
 * with its old id and settings. 400 `repo_invalid` for a non-repo, 409 `conflict` for a path inside
 * another project or a canopy worktree.
 */
export const AddProjectRequestSchema = z.object({
  requestId: RequestIdSchema,
  path: AbsolutePathSchema,
  name: ProjectNameSchema.optional(),
  baseBranch: BranchNameSchema.optional(),
});
export type AddProjectRequest = z.infer<typeof AddProjectRequestSchema>;

/** Response of `POST` and `PATCH /projects`. */
export const ProjectResponseSchema = z.object({ project: ProjectViewSchema });
export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;

/**
 * `PATCH /projects/:id`. `touch: true` sets `lastUsedAt` to now (a client switched to the
 * project).
 */
export const UpdateProjectRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    name: ProjectNameSchema.optional(),
    baseBranch: BranchNameSchema.optional(),
    touch: z.literal(true).optional(),
  })
  .refine((b) => b.name !== undefined || b.baseBranch !== undefined || b.touch === true, {
    message: "Nothing to update",
  });
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

/**
 * `POST /projects/:id/locate`: the project's folder moved to `path`. Its trees, worktrees and shells
 * follow. 400 `repo_invalid` for a non-repo or another repo, 409 `conflict` while the old folder is
 * still there or when `path` belongs to another project, 409 `project_busy` with live work.
 */
export const LocateProjectRequestSchema = z.object({
  requestId: RequestIdSchema,
  path: AbsolutePathSchema,
});
export type LocateProjectRequest = z.infer<typeof LocateProjectRequestSchema>;

/** `POST /projects/:id/stop-all` response: thread ids whose run was aborted or build dequeued. */
export const StopAllProjectResponseSchema = z.object({
  ok: z.literal(true),
  aborted: z.array(z.string().min(1)),
  dequeued: z.array(z.string().min(1)),
});
export type StopAllProjectResponse = z.infer<typeof StopAllProjectResponseSchema>;

/** `GET /status?projectId=`. Without `projectId` the counts cover every project. */
export const StatusQuerySchema = z.object({ projectId: ProjectIdSchema.optional() });
export type StatusQuery = z.infer<typeof StatusQuerySchema>;

/** The ⋯ menu status card. The Server row comes from the sync socket, not from here. */
export const StatusViewSchema = z.object({
  /** Short git commit of the running server build. */
  commit: z.string().min(1),
  /** The release the server runs from, or null in a working tree. */
  release: z
    .object({ sha: z.string().min(1), builtAt: z.iso.datetime() })
    .nullable()
    .optional(),
  /** The header chip. */
  env: z.enum(["dev", "prod"]),
  /** Runs working now in the project (every mode). All projects when no `projectId`. */
  running: z.int().min(0),
  /** Build runs of the project waiting for a slot. All projects when no `projectId`. */
  queued: z.int().min(0),
  /** Build runs executing now in the project. All projects when no `projectId`. */
  buildsRunning: z.int().min(0),
  /** Builds the project runs at once. Absent when no `projectId`: projects do not share slots. */
  buildLimit: z.int().min(1).optional(),
  /** The model a new run in the project starts with. Absent when none is configured. */
  model: ModelRefSchema.optional(),
});
export type StatusView = z.infer<typeof StatusViewSchema>;

/** `GET /fs/browse?path=`. Without `path`: the browse roots themselves. */
export const BrowseFsQuerySchema = z.object({ path: AbsolutePathSchema.optional() });
export type BrowseFsQuery = z.infer<typeof BrowseFsQuerySchema>;

/** The child directories of `path`, by name. */
export const BrowseFsResponseSchema = z.object({
  /** The listed folder; null when the response lists the browse roots. */
  path: AbsolutePathSchema.nullable(),
  /** The folder above `path` when it is still under a browse root; null otherwise. */
  parent: AbsolutePathSchema.nullable(),
  entries: z.array(FsEntrySchema),
});
export type BrowseFsResponse = z.infer<typeof BrowseFsResponseSchema>;

/** `GET /fs/search?text=`: folders under the browse roots by a fuzzy match on name or path. */
export const SearchFsQuerySchema = z.object({ text: z.string().trim().min(1).max(200) });
export type SearchFsQuery = z.infer<typeof SearchFsQuerySchema>;

/** Best match first. */
export const SearchFsResponseSchema = z.object({ entries: z.array(FsEntrySchema) });
export type SearchFsResponse = z.infer<typeof SearchFsResponseSchema>;

/** `GET /fs/recent`: git repos under the browse roots, the newest commit or checkout first. */
export const RecentReposResponseSchema = z.object({
  entries: z.array(FsEntrySchema.extend({ changedAt: z.number() })),
});
export type RecentReposResponse = z.infer<typeof RecentReposResponseSchema>;

/** `GET /fs/folder?path=`: a folder under the browse roots, or a project's. */
export const FolderFactsQuerySchema = z.object({ path: AbsolutePathSchema });

/** `POST /fs/git-init`: `git init` a folder under the browse roots, creating it if missing. */
export const GitInitRequestSchema = z.object({
  requestId: RequestIdSchema,
  path: AbsolutePathSchema,
});
export type GitInitRequest = z.infer<typeof GitInitRequestSchema>;

export const GitInitResponseSchema = z.object({ entry: FsEntrySchema });
export type GitInitResponse = z.infer<typeof GitInitResponseSchema>;

/**
 * `GET /projects/:id/branches`: the repo's local git branches, most recent commit first.
 * `current` is the checked-out branch; null on a detached HEAD.
 */
export const ListBranchesResponseSchema = z.object({
  branches: z.array(BranchNameSchema),
  current: BranchNameSchema.nullable(),
});
export type ListBranchesResponse = z.infer<typeof ListBranchesResponseSchema>;

/** `GET /archive/roots`. */
export const ArchivedRootsResponseSchema = z.object({ roots: z.array(ArchivedRootSchema) });
export type ArchivedRootsResponse = z.infer<typeof ArchivedRootsResponseSchema>;
