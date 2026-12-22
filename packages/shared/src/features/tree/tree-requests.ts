import { z } from "zod";
import { HarnessIdSchema } from "../harness";
import { ProjectIdSchema, ThreadIdSchema, TreeIdSchema } from "../keys";
import { RequestIdSchema } from "../route";
import { TaskIdSchema, TaskKindSchema } from "../tasks/task";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "../threads/image-attachment";
import { CloseOutcomeSchema } from "../threads/thread-fields";
import { NewThreadSettingsSchema, TextSchema, TitleSchema } from "../threads/thread-requests";
import { ClosedTreeViewSchema } from "../threads/thread-summary";

/** Bodies and responses of the tree routes (`tree-routes.ts`). */

export const MAX_CLOSE_REASON_LENGTH = 2000;

/**
 * Close a whole tree. `:id` is a root HEAD, or a feature's driver (which closes its feature root).
 * Close freezes the tree, archives its root, and removes every build worktree, keeping uncommitted
 * work as a WIP commit on the branch. The same `requestId` again returns the same close.
 */
export const CloseTreeRequestSchema = z.object({
  requestId: RequestIdSchema,
  outcome: CloseOutcomeSchema,
  reason: z.string().trim().max(MAX_CLOSE_REASON_LENGTH).optional(),
  /** Close even while a node has background runs going; they are killed. */
  force: z.boolean().optional(),
});
export type CloseTreeRequest = z.infer<typeof CloseTreeRequestSchema>;

/** A WIP commit Close made on a build branch to keep a dirty worktree's work. */
export const WipCommitSchema = z.object({
  threadId: ThreadIdSchema,
  branch: z.string().min(1),
  sha: z.string().min(1),
});
export type WipCommit = z.infer<typeof WipCommitSchema>;

/** A worktree Close could not remove; the same `requestId` again retries it. */
export const WorktreeFailureSchema = z.object({
  threadId: ThreadIdSchema,
  message: z.string(),
});
export type WorktreeFailure = z.infer<typeof WorktreeFailureSchema>;

export const CloseTreeResponseSchema = z.object({
  /** The closed root HEAD (the feature root when `:id` was its driver). */
  rootId: TreeIdSchema,
  closed: ClosedTreeViewSchema,
  /** Every WIP commit this close made, across retries. */
  wipCommits: z.array(WipCommitSchema),
  /** Worktrees still in place. Empty when every one is gone. */
  worktreeFailures: z.array(WorktreeFailureSchema),
});
export type CloseTreeResponse = z.infer<typeof CloseTreeResponseSchema>;

/** Undo Close. `:id` is the closed root HEAD or its driver. */
export const ReopenTreeRequestSchema = z.object({ requestId: RequestIdSchema });
export type ReopenTreeRequest = z.infer<typeof ReopenTreeRequestSchema>;

export const ReopenTreeResponseSchema = z.object({ rootId: TreeIdSchema });
export type ReopenTreeResponse = z.infer<typeof ReopenTreeResponseSchema>;

/** `auto`: the agent picks the kind. */
export const NewTaskKindSchema = z.union([TaskKindSchema, z.literal("auto")]);
export type NewTaskKind = z.infer<typeof NewTaskKindSchema>;

/**
 * The task a new root works on.
 * - `existing`: that task. The server puts its title and body ahead of the first message.
 * - `new`: the root's first turn searches the tasks, then takes a match or files one of this kind.
 *   Needs a first message.
 */
export const RootTaskRequestSchema = z.discriminatedUnion("from", [
  z.object({ from: z.literal("existing"), taskId: TaskIdSchema }),
  z.object({ from: z.literal("new"), kind: NewTaskKindSchema }),
]);
export type RootTaskRequest = z.infer<typeof RootTaskRequestSchema>;

export const CreateRootRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    /**
     * When absent, the root starts titled with the first message's first line, and the root's model
     * then writes a short title in the background. A rename before that lands wins.
     */
    title: TitleSchema.optional(),
    repoPath: z.string().startsWith("/", { message: "repoPath must be absolute" }),
    /** The git branch the root's work starts from. Absent: the repo's checked-out branch. */
    baseBranch: z.string().min(1).optional(),
    /** Optional first message, sent in the same request. */
    message: TextSchema.optional(),
    /** Images on the first message. Only with `message`. */
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /** The root's run settings, set before the first message runs. */
    settings: NewThreadSettingsSchema.optional(),
    /**
     * The project the root belongs to; `repoPath` must be its path. When absent, the server uses
     * the project whose path is `repoPath` and refuses when there is none.
     */
    projectId: ProjectIdSchema.optional(),
    /** The task the root works on. Absent: none. */
    task: RootTaskRequestSchema.optional(),
    /** The harness the tree runs on, fixed for the tree's life. Absent: the server's default. */
    harness: HarnessIdSchema.optional(),
  })
  .refine((b) => b.title !== undefined || b.message !== undefined || b.task?.from === "existing", {
    message: "Give a title or a first message",
    path: ["title"],
  })
  .refine((b) => b.images === undefined || b.message !== undefined, {
    message: "Images need a first message",
    path: ["images"],
  })
  .refine((b) => b.task?.from !== "new" || b.message !== undefined, {
    message: "A new task needs a first message",
    path: ["task"],
  });
export type CreateRootRequest = z.infer<typeof CreateRootRequestSchema>;
