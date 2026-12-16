import { z } from "zod";

/** `details.kind` of a discuss tool result that asks the user to allow reading a folder. */
export const OUTSIDE_READ_REQUEST_KIND = "outside-read-request";

/**
 * `details` of that tool result (`read`, `ls`, `grep`, `run`): the path the model asked for, as
 * written, and the real folder a grant would cover.
 */
export const OutsideReadRequestDetailsSchema = z.object({
  kind: z.literal(OUTSIDE_READ_REQUEST_KIND),
  path: z.string(),
  dir: z.string().startsWith("/"),
});
export type OutsideReadRequestDetails = z.infer<typeof OutsideReadRequestDetailsSchema>;

export const OutsideReadDecisionSchema = z.enum(["allow", "deny"]);
export type OutsideReadDecision = z.infer<typeof OutsideReadDecisionSchema>;
