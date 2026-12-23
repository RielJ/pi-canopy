/** Several features, each built in a session of its own (GR-1), as the user reviews them. */
import { z } from "zod";

/** Sessions one proposal may start. */
export const MAX_NEW_SESSIONS = 6;

export const NewSessionPlanSchema = z.object({
  title: z.string().trim().min(1).max(200),
  /** Its first message, and all it sees of the conversation. */
  brief: z.string().trim().min(1),
});
export type NewSessionPlan = z.infer<typeof NewSessionPlanSchema>;

export const NewSessionPlansSchema = z.array(NewSessionPlanSchema).min(1).max(MAX_NEW_SESSIONS);
