/**
 * pi-canopy's session-scoped document families (spec §5.2). Each is a Pi Durable
 * `defineDocFamily({ scope: "session", family: true })` (`pi-durable/dist/documents.d.ts:21`,
 * `SessionDocFamilyToken` at `dist/types.d.ts:98`): written with `tx.doc(token, key, seed)`
 * (`dist/types.d.ts:1000`), which creates the member from `initial(seed)` when it is absent.
 */
import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
import type { ImageAttachment } from "@pi-canopy/shared/api/image-attachment";
import type { ForksDoc } from "@pi-canopy/shared/threads/fork-group";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { type TaskKind, TaskKindSchema } from "@pi-canopy/shared/tasks/task";
import { z } from "zod";

/** Every write is a complete base, never a delta: thread rows are small and change rarely. */
const alwaysCheckpoint = (): boolean => true;

/**
 * A stored `canopy.threads` row: the shared `ThreadDoc` plus server-only fields. `taskId` is the
 * task the thread took (tracker spec FR-T3), set in the commit that sets the task's `takenBy`; the
 * lifecycle reads it to move the task with the thread (FR-T4).
 */
export type StoredThreadDoc = ThreadDoc & {
  taskId?: string;
  /**
   * Tracker FR-G1: the root was started on a new task of this kind (`auto`: the agent picks). The
   * tasks feature's prompt section tells the agent to find or file it while `taskId` is unset.
   */
  taskStart?: TaskKind | "auto";
};

/** Parses a stored row and keeps the server-only fields, which the shared schema would strip. */
export const StoredThreadDocSchema = ThreadDocSchema.extend({
  taskId: z.string().min(1).optional(),
  taskStart: z.union([TaskKindSchema, z.literal("auto")]).optional(),
});

/** `canopy.threads`, keyed by thread id (the thread's `ConversationId` as a decimal string). */
export const ThreadDocs = defineDocFamily<StoredThreadDoc, ThreadDoc>({
  kind: "canopy.threads",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/** `POST /roots` idempotency: keyed by the request's `requestId`, it names the root it created. */
export type RootRequestDoc = { threadId: string };

export const RootRequests = defineDocFamily<RootRequestDoc, RootRequestDoc>({
  kind: "canopy.rootRequests",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/**
 * The optional first message of `POST /roots`, keyed by thread id. M1.3 stores it and runs no
 * model; M1.6 (runs) sends it with `requestId` as the submission's request id, so a retry after a
 * crash cannot send it twice, then retires the member with `tx.retireDoc(PendingFirstMessages, key)`.
 * `images` are the request's attachments, absent when it had none.
 */
export type PendingFirstMessageDoc = {
  requestId: string;
  text: string;
  images?: ImageAttachment[];
};

export const PendingFirstMessages = defineDocFamily<PendingFirstMessageDoc, PendingFirstMessageDoc>(
  {
    kind: "canopy.pendingFirstMessage",
    version: 1,
    scope: "session",
    family: true,
    initial: (seed) => seed,
    checkpointWhen: alwaysCheckpoint,
  },
);

/**
 * `canopy.forks` (spec §5.2): the fork groups of one parent conversation, in creation order.
 * Conversation-scoped with `fork: "initial"`, so a fork of the parent starts with no groups
 * (`pi-durable/dist/types.d.ts:34-45`, copy logic `dist/session/forks.js:19`). FR-7 (at most one
 * open group) is kept by `joinOpenGroup`, the only writer that adds groups.
 */
export const ForksDocs = defineDoc<ForksDoc>({
  kind: "canopy.forks",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ groups: [] }),
  checkpointWhen: alwaysCheckpoint,
});

/**
 * Branch-creating request idempotency (`POST /threads/:id/fork`, `/side-quest`, `/branches`),
 * keyed by `requestId`: the thread the request created. Written in the creating commit.
 */
export type BranchRequestDoc = { threadId: string };

export const BranchRequests = defineDocFamily<BranchRequestDoc, BranchRequestDoc>({
  kind: "canopy.branchRequests",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/**
 * A side quest whose brief the parent agent has not written yet (W4), keyed by the side quest's
 * thread id. Written in the side quest's creating commit and retired in the commit that stores the
 * brief. `writerId` is the hidden fork of the parent that writes it, once made.
 */
export type SideQuestBriefDoc = {
  parentId: string;
  title: string;
  instruction: string | null;
  writerId: string | null;
};

export const SideQuestBriefs = defineDocFamily<SideQuestBriefDoc, SideQuestBriefDoc>({
  kind: "canopy.sideQuestBriefs",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/** A completion turn that ended without `write_summary` (§12.3), until Retry, Complete, or Drop. */
export type CompletionFailureDoc = { requestId: string; error: string };

/**
 * Completion turns (W6.1, FR-16, §12.3), keyed by branch thread id. One session doc, so a commit
 * can ask "is this thread completing?" without creating a family member, and a fork of a completing
 * branch does not inherit the entry (conversation docs are copied into forks).
 *
 * - `active`: thread id → the request id of the completion input in progress. Set in the commit
 *   that submits the input; removed in the commit that completes, drops, or fails the branch.
 *   `write_summary` works only while its thread has an entry.
 * - `failed`: the turn's input settled while it was still `active` (the turn answered without
 *   `write_summary`, failed, or was aborted). Removed by the next completion turn, Complete with a
 *   summary, or Drop. Absent in documents written before it existed.
 */
export type CompletionsDoc = {
  active: Record<string, string>;
  failed?: Record<string, CompletionFailureDoc>;
};

export const Completions = defineDoc<CompletionsDoc>({
  kind: "canopy.completions",
  version: 1,
  scope: "session",
  initial: () => ({ active: {}, failed: {} }),
  checkpointWhen: alwaysCheckpoint,
});

/**
 * Split with AI requests (W10.4, `forks/split.ts`), keyed by `requestId`. Written in the commit that
 * accepts the request and kept afterwards, so a replay of the same `requestId` is acknowledged and
 * starts nothing. `writerId` is the hidden fork of the parent that runs the splitter, once made;
 * `proposed` turns true once its `split_threads` call created the drafts. `mode` is the request's
 * override of every draft's mode, or null to keep the splitter's. `cancelled`: Cancel fork on the
 * job's group stopped it; it creates no drafts and records no failure.
 */
export type SplitJobDoc = {
  parentId: string;
  groupId: string;
  anchorEntryId: string;
  hint: string | null;
  execution: BuildExecution | null;
  mode: ThreadMode | null;
  writerId: string | null;
  state: "running" | "done" | "failed" | "cancelled";
  proposed: boolean;
};

export const SplitJobs = defineDocFamily<SplitJobDoc, SplitJobDoc>({
  kind: "canopy.splitJobs",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: alwaysCheckpoint,
});

/**
 * On a splitter's hidden fork: the split request it serves, so `split_threads` finds its job from
 * the calling conversation. `fork: "initial"`, so nothing forked from the writer inherits it.
 */
export type SplitWriterDoc = { requestId: string };

export const SplitWriters = defineDoc<SplitWriterDoc>({
  kind: "canopy.splitWriter",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ requestId: "" }),
  checkpointWhen: alwaysCheckpoint,
});
