import { z } from "zod";
import { ModelRefSchema } from "../threads/run-settings";

/**
 * The ⋯ menu status card (loop factory spec FR-U1, FR-Q3): `GET /status?projectId=`. The Server row
 * (connected, reconnecting, offline) comes from the sync socket, not from here.
 */
/** The release the server runs from: the `sha=` and `built=` lines of its `RELEASE` file. */
export const ReleaseInfoSchema = z.object({
  /** Full git sha the release was built from. */
  sha: z.string().min(1),
  /** When `just release` built it, ISO 8601 UTC. */
  builtAt: z.iso.datetime(),
});
export type ReleaseInfo = z.infer<typeof ReleaseInfoSchema>;

export const StatusViewSchema = z.object({
  /** Short git commit of the running server build (Version row). */
  commit: z.string().min(1),
  /**
   * Version row: the release the server runs from, or null in a working tree (no `RELEASE` file).
   * Optional so an older server or mock still parses.
   */
  release: ReleaseInfoSchema.nullable().optional(),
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
  /**
   * Model row: the model a new run in the project starts with (project settings, then global
   * settings, then the pi CLI default). Absent when none of them names one. Optional so an older
   * server or mock still parses.
   */
  model: ModelRefSchema.optional(),
});
export type StatusView = z.infer<typeof StatusViewSchema>;
