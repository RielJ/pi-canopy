import { z } from "zod";
import { RunSettingsOverridesSchema } from "./run-settings";

/** Thread metadata stored in the `canopy.threads` document family (spec §5.2). */
export const ThreadDocSchema = z.object({
  kind: z.enum(["head", "fork", "side_quest"]),
  title: z.string(),
  /** Conversation id of the HEAD. */
  rootId: z.string(),
  parentId: z.string().nullable(),
  /** Fork group in the parent. */
  forkGroupId: z.string().nullable(),
  anchorEntryId: z.string().nullable(),
  /** Side quests and proposals. */
  brief: z.string().nullable(),
  mode: z.enum(["discuss", "build"]),
  lifecycle: z.enum(["draft", "active", "completed", "dropped"]),
  archived: z.boolean(),
  dependsOn: z.array(z.string()),
  /**
   * Threads whose summaries were pulled into this thread as `canopy.pulled_summary` entries
   * (W10.2), in pull order. Written in the commit that appends the entry, so a pull is idempotent
   * per source. Absent on rows from before W10.2.
   */
  pulledFrom: z.array(z.string()).optional(),
  summary: z.string().nullable(),
  /** The `requestId` of the latest Reopen (W10.5), so its replay does not reopen the branch again. */
  reopenRequestId: z.string().min(1).optional(),
  dropReason: z.string().nullable(),
  createdAt: z.number(),
  /** Heads only. */
  repo: z
    .object({
      path: z.string(),
      baseBranch: z.string(),
      baseSha: z.string(),
    })
    .optional(),
  build: z
    .object({
      branch: z.string(),
      worktree: z.string(),
      startSha: z.string(),
      headSha: z.string().optional(),
      commits: z.array(z.string()).optional(),
      /** The input `requestId` of the latest build launch (W10.3 auto-complete). */
      requestId: z.string().optional(),
      /** The launch `requestId` auto-complete already started a completion turn for. */
      autoCompletedFor: z.string().optional(),
      /** The latest launch was off-queue (W10.3): its run holds no build slot, also after a restart. */
      offQueue: z.boolean().optional(),
    })
    .optional(),
  deletedAt: z.number().optional(),
  /**
   * Run settings overrides (W10.3). On a HEAD they are the root level: they apply to the HEAD and
   * are the defaults of every thread in its root. Absent on rows from before W10.3.
   */
  settings: RunSettingsOverridesSchema.optional(),
});

export type ThreadDoc = z.infer<typeof ThreadDocSchema>;
