import { z } from "zod";

/** A slash command of a session's harness. Sending `/name` as a message runs it. */
export const SessionCommandSchema = z.object({
  /** Without the slash, e.g. `skill:tdd`. */
  name: z.string().min(1),
  description: z.string().optional(),
  source: z.enum(["extension", "prompt", "skill"]),
});
export type SessionCommand = z.infer<typeof SessionCommandSchema>;

export const SessionCommandsResponseSchema = z.object({ commands: z.array(SessionCommandSchema) });
export type SessionCommandsResponse = z.infer<typeof SessionCommandsResponseSchema>;
