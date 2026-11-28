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
  /** Queue row: build runs executing now in the project. All projects when no `projectId`. */
  buildsRunning: z.int().min(0),
  /**
   * Queue row: builds the project runs at once (its `buildLimit`, else the global default).
   * Absent when no `projectId`: projects do not share slots, so there is no total limit.
   */
  buildLimit: z.int().min(1).optional(),
  /**
   * Model row: the model a new run in the project starts with (project settings, then global
   * settings, then the pi CLI default). Absent when none of them names one. Optional so an older
   * server or mock still parses.
   */
  model: ModelRefSchema.optional(),
});
export type StatusView = z.infer<typeof StatusViewSchema>;
