import { z } from "zod";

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
  summary: z.string().nullable(),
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
    })
    .optional(),
  deletedAt: z.number().optional(),
});

export type ThreadDoc = z.infer<typeof ThreadDocSchema>;
