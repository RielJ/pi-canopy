import { z } from "zod";

/**
 * The ⋯ menu status card (loop factory spec FR-U1, FR-Q3): `GET /status?projectId=`. The Server row
 * (connected, reconnecting, offline) comes from the sync socket, not from here.
 */
export const StatusViewSchema = z.object({
  /** Short git commit of the running server build (Version row). */
  commit: z.string().min(1),
  /** The header chip. */
  env: z.enum(["dev", "prod"]),
  /** Runs row: runs working now in the project (every mode). All projects when no `projectId`. */
  running: z.int().min(0),
  /** Queue row: build runs of the project waiting for a slot. All projects when no `projectId`. */
  queued: z.int().min(0),
  /** Queue row: build runs executing now across all projects (FR-Q1). */
  globalRunning: z.int().min(0),
  /** Queue row: the global build cap. */
  globalCap: z.int().min(1),
});
export type StatusView = z.infer<typeof StatusViewSchema>;
