import { z } from "zod";
import { LiveThreadRefSchema } from "../projects/project";

/** `GET /server/restart`: what the restart dialog lists. */
export const RestartStatusResponseSchema = z.object({
  runningThreads: z.array(LiveThreadRefSchema),
  /** False when the server was not started by a recipe that relaunches it. */
  supervised: z.boolean(),
});
export type RestartStatusResponse = z.infer<typeof RestartStatusResponseSchema>;

/**
 * The ⋯ menu's update row: `GET /server/update` and `POST /server/update`. The server builds the
 * repo's local `main` into a release, then restarts onto it.
 */

/** A commit of the repo's local `main`: what an update would build. */
export const UpdateCommitSchema = z.object({
  sha: z.string().min(1),
  /** The first line of its message. */
  subject: z.string(),
  /** Committer date, ISO 8601. */
  committedAt: z.string().min(1),
});
export type UpdateCommit = z.infer<typeof UpdateCommitSchema>;

/** The started update's fields. */
const StartedFields = {
  /** The sha of `main` when the update started. */
  target: z.string().min(1),
  /** When the update started, ISO 8601. */
  startedAt: z.iso.datetime(),
};

/**
 * The last update: none or done (`idle`), the build running (`building`), built and waiting for
 * the restart (`restarting`), or the build failed (`failed`, with the log's last lines).
 */
const IdleJob = z.object({ state: z.literal("idle") });
const BuildingJob = z.object({ state: z.literal("building"), ...StartedFields });
const RestartingJob = z.object({ state: z.literal("restarting"), ...StartedFields });
const FailedJob = z.object({
  state: z.literal("failed"),
  ...StartedFields,
  /** The last lines of the update log. */
  error: z.string(),
});
export const UpdateJobSchema = z.discriminatedUnion("state", [
  IdleJob,
  BuildingJob,
  RestartingJob,
  FailedJob,
]);
export type UpdateJob = z.infer<typeof UpdateJobSchema>;
export type UpdateState = UpdateJob["state"];

/** What the server runs and what `main` is, next to the job's state. */
const AvailableFields = {
  available: z.literal(true),
  /** The full sha of the release the server runs. */
  running: z.string().min(1),
  /** The repo's local `main`. No fetch. */
  latest: UpdateCommitSchema,
  /** Commits in `running..main`; null when git can't count them. */
  behind: z.int().min(0).nullable(),
};

export const UpdateStatusSchema = z.union([
  /** Not a supervised production release with a known repo: the menu offers only Reload. */
  z.object({ available: z.literal(false), reason: z.string().min(1) }),
  IdleJob.extend(AvailableFields),
  BuildingJob.extend(AvailableFields),
  RestartingJob.extend(AvailableFields),
  FailedJob.extend(AvailableFields),
]);
export type UpdateStatus = z.infer<typeof UpdateStatusSchema>;
export type AvailableUpdateStatus = Extract<UpdateStatus, { available: true }>;
