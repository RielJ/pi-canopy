import { z } from "zod";

/**
 * The checks a Build node's finish runs.
 * - `pass`: every check passed.
 * - `fail`: a check ran and failed, or the reviewer found a manual bar unmet.
 * - `env`: a check could not run as written. The parent decides, not the node.
 * - `none`: the node had no checks. The parent judges it.
 */
export const GateResultSchema = z.enum(["pass", "fail", "env", "none"]);
export type GateResult = z.infer<typeof GateResultSchema>;

/** A check that passed on an earlier run of the same code, so it was not run again. */
export const GateReuseSchema = z.strictObject({
  command: z.string().min(1),
  at: z.number(),
  /** Who ran it first, for display. */
  callerRef: z.string().optional(),
  label: z.string().optional(),
  logPath: z.string(),
  durationMs: z.number().nonnegative(),
});
export type GateReuse = z.infer<typeof GateReuseSchema>;

/**
 * The latest checks as the chat header shows them, one line. `failed` is the first check that did
 * not pass; absent on a pass, or when only a reviewer's verdict failed.
 */
export const GateViewSchema = z.strictObject({
  result: GateResultSchema,
  failed: z.string().min(1).optional(),
  reused: z.array(GateReuseSchema).optional(),
});
export type GateView = z.infer<typeof GateViewSchema>;

/** The latest checks' failed commands, with the tail of each one's log. */
export const GateLogResponseSchema = z.strictObject({
  entries: z.array(
    z.strictObject({
      command: z.string().min(1),
      exitCode: z.int().nullable(),
      /** The last lines of the command's output; the head when the log is gone. */
      log: z.string(),
    }),
  ),
});
export type GateLogResponse = z.infer<typeof GateLogResponseSchema>;
