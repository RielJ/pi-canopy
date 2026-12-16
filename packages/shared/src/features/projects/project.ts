import { z } from "zod";

/**
 * Projects (loop factory spec FR-P1–P7, §6.1). A project is a registered repo path with a name, a
 * base branch and settings (`./settings`). Every root belongs to one project. Projects live in the
 * session singleton document `canopy.projects`; settings live in `projects/<id>.json`.
 */

/** An absolute filesystem path (§8 of the base spec: the server never resolves relative paths). */
export const AbsolutePathSchema = z.string().startsWith("/", { message: "path must be absolute" });

export const ProjectIdSchema = z.string().min(1);

export const ProjectNameSchema = z.string().trim().min(1).max(200);

/** A git branch name as the user typed it; the server checks it exists. */
export const BranchNameSchema = z.string().trim().min(1).max(255);

/** One project record in `canopy.projects` (FR-P1). */
export const ProjectSchema = z.object({
  id: ProjectIdSchema,
  /** Realpath of the repo, unique among projects without `removedAt` (FR-P1). */
  path: AbsolutePathSchema,
  name: ProjectNameSchema,
  baseBranch: BranchNameSchema,
  createdAt: z.number(),
  /** Set by Remove (FR-P7). Adding the same realpath again clears it and keeps `id`. */
  removedAt: z.number().optional(),
  /** Last time a client switched to the project; the switcher sorts by it, newest first (FR-U4). */
  lastUsedAt: z.number(),
});
export type Project = z.infer<typeof ProjectSchema>;

/**
 * A project as the switcher and menu show it (FR-U1, FR-U4, FR-P5): the record plus the repo's
 * current state. `branch` and `shortSha` are read from the project path; both are null when
 * `pathMissing`, `branch` is null on a detached HEAD and `shortSha` is null before the first commit.
 */
export const ProjectViewSchema = ProjectSchema.extend({
  branch: z.string().min(1).nullable(),
  shortSha: z.string().min(1).nullable(),
  /** Threads of this project whose status needs the user (FR-P5). */
  needsYou: z.int().min(0),
  /** The project path no longer exists or is no longer a git repo. */
  pathMissing: z.boolean(),
});
export type ProjectView = z.infer<typeof ProjectViewSchema>;

/**
 * A thread that blocks Remove (FR-P6): running, queued, waiting on a merge conflict, or an awake
 * driver. Listed in the 409 `project_busy` body of `DELETE /projects/:id` and `stop-all` results.
 */
export const LiveThreadRefSchema = z.object({
  id: z.string().min(1),
  rootId: z.string().min(1),
  title: z.string(),
  /**
   * `background_run`: a pi node has a `plan_multi`, review or headless subagent going. Close
   * refuses it unless the request says `force` (option1-rewrite.md S42a).
   */
  reason: z.enum(["running", "queued", "merge_conflict", "driver_awake", "background_run"]),
});
export type LiveThreadRef = z.infer<typeof LiveThreadRefSchema>;

/** One switcher dot (FR-P5): how many threads of `projectId` need the user. */
export const ProjectNeedsYouSchema = z.object({
  projectId: ProjectIdSchema,
  needsYou: z.int().min(0),
});
export type ProjectNeedsYou = z.infer<typeof ProjectNeedsYouSchema>;
