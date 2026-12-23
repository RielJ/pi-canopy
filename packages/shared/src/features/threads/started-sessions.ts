import { z } from "zod";
import { ThreadIdSchema, TreeIdSchema } from "../keys";
import { ThreadStatusSchema } from "./thread-fields";

/** A session this one started. */
export const StartedSessionSchema = z.object({
  rootId: TreeIdSchema,
  headId: ThreadIdSchema,
  title: z.string(),
  /** Of the whole session: `merged` or `done` at the end, else what in it needs the user first. */
  status: ThreadStatusSchema,
});
export type StartedSession = z.infer<typeof StartedSessionSchema>;

/** The sessions a session started, and its word that all of them are finished. */
export const StartedSessionsSchema = z.object({
  /** Oldest first, without abandoned and archived ones. */
  sessions: z.array(StartedSessionSchema),
  /** The summary waiting for the user's confirmation. */
  completeSummary: z.string().min(1).optional(),
});
export type StartedSessions = z.infer<typeof StartedSessionsSchema>;
