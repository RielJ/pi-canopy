import { z } from "zod";
import { ProjectIdSchema } from "../keys";

/**
 * Projects: a registered repo path with a name, a base branch and settings. Every root belongs to
 * one project.
 */

/** One switcher dot: how many threads of `projectId` need the user. */
export const ProjectNeedsYouSchema = z.object({
  projectId: ProjectIdSchema,
  needsYou: z.number().int().min(0),
});
export type ProjectNeedsYou = z.infer<typeof ProjectNeedsYouSchema>;

/** An absolute filesystem path. The server never resolves a relative one. */
export const AbsolutePathSchema = z.string().startsWith("/", { message: "path must be absolute" });
export type AbsolutePath = z.infer<typeof AbsolutePathSchema>;

export const ProjectNameSchema = z.string().trim().min(1).max(200);

/** A git branch name as the user typed it; the server checks it exists. */
export const BranchNameSchema = z.string().trim().min(1).max(255);

/** One project record. */
export const ProjectSchema = z.object({
  id: ProjectIdSchema,
  /** Realpath of the repo, unique among live projects. */
  path: AbsolutePathSchema,
  name: ProjectNameSchema,
  baseBranch: BranchNameSchema,
  createdAt: z.number(),
  /** Set by Remove. Adding the same realpath again clears it and keeps `id`. */
  removedAt: z.number().optional(),
  /** Last time a client switched to the project; the switcher sorts by it, newest first. */
  lastUsedAt: z.number(),
});
export type Project = z.infer<typeof ProjectSchema>;

/**
 * A project as the switcher and menu show it: the record plus the repo's current state. `branch`
 * and `shortSha` are read from the project path; both are null when `pathMissing`, `branch` is
 * null on a detached HEAD and `shortSha` is null before the first commit.
 */
export const ProjectViewSchema = ProjectSchema.extend({
  branch: z.string().min(1).nullable(),
  shortSha: z.string().min(1).nullable(),
  /** Threads of this project whose status needs the user. */
  needsYou: z.int().min(0),
  /** The project path no longer exists or is no longer a git repo. */
  pathMissing: z.boolean(),
});
export type ProjectView = z.infer<typeof ProjectViewSchema>;

/**
 * A thread that blocks Remove: running, queued, waiting on a merge conflict, or an awake driver.
 * Listed in the 409 `project_busy` body of `DELETE /projects/:id` and `stop-all` results.
 */
export const LiveThreadRefSchema = z.object({
  id: z.string().min(1),
  rootId: z.string().min(1),
  title: z.string(),
  /**
   * `background_run`: the thread has background work going, such as parallel planning, a review
   * or a headless sub-agent. Close refuses it unless the request says `force`.
   */
  reason: z.enum(["running", "queued", "merge_conflict", "driver_awake", "background_run"]),
});
export type LiveThreadRef = z.infer<typeof LiveThreadRefSchema>;

/** A folder the Add project browser lists. Only directories under the browse roots appear. */
export const FsEntrySchema = z.object({
  /** The folder's base name. */
  name: z.string().min(1),
  /** Absolute realpath. */
  path: AbsolutePathSchema,
  /** The folder is a git repo (has `.git`). */
  isGit: z.boolean(),
});
export type FsEntry = z.infer<typeof FsEntrySchema>;

/** A tree archived read-only. `GET /archive/roots` names them so the web shows them read-only. */
export const ArchivedRootSchema = z.object({
  rootId: z.string().min(1),
  projectId: z.string().min(1).optional(),
  title: z.string(),
  /** When the tree was copied into the archive (epoch ms). */
  exportedAt: z.number().int(),
});
export type ArchivedRoot = z.infer<typeof ArchivedRootSchema>;
