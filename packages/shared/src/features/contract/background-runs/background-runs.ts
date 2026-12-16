import { z } from "zod";
import { BackgroundMemberViewSchema } from "../../background-runs/background-run";
import { TsSchema } from "../keys";

/** One member of a background run. `hasPrompt` is dropped; tokens and cost may be unreported. */
export const BackgroundMemberSchema = BackgroundMemberViewSchema.omit({
  hasPrompt: true,
  tokens: true,
  cost: true,
}).extend({
  /** Null: not reported (US-2). */
  tokens: z.number().int().min(0).nullable(),
  cost: z.number().min(0).nullable(),
});
export type BackgroundMember = z.infer<typeof BackgroundMemberSchema>;

/** A background run's card. Shown only when `backgroundWork` is on. `deliveredAt` is dropped. */
export const BackgroundRunSchema = z.object({
  runId: z.string().min(1),
  kind: z.string().min(1),
  task: z.string(),
  createdAt: TsSchema,
  members: z.array(BackgroundMemberSchema),
});
export type BackgroundRun = z.infer<typeof BackgroundRunSchema>;

/** `GET /threads/:id/background-runs`, oldest first. */
export const ListBackgroundRunsResponseSchema = z.object({ runs: z.array(BackgroundRunSchema) });
export type ListBackgroundRunsResponse = z.infer<typeof ListBackgroundRunsResponseSchema>;
