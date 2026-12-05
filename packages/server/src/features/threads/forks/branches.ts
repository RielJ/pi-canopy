/**
 * Branch creation (spec W3, W4, FR-2, FR-3, FR-7, FR-11): `POST /threads/:id/fork`, `/side-quest`
 * and `/branches`.
 *
 * Every branch is one creating commit (`Conversation.fork` or `Harness.createConversation` with
 * `init`, `pi-durable/dist/harness/types.d.ts:577-583,901`) that also writes the branch's
 * `canopy.threads` row, adds it to the parent's open fork group in `canopy.forks` (`joinOpenGroup`),
 * and records the `requestId` in `canopy.branchRequests`. A crash leaves either all of it or none.
 *
 * - Idempotency (§5.4): a retried `requestId` returns the thread it created and writes nothing.
 *   Requests run one at a time in this process (the only writer of its harness.sqlite), so the
 *   check and the create cannot interleave.
 * - Fork: shares the parent's history up to the anchor (default: the latest entry). The fork's
 *   `init` copies the parent's `pi.provider` `sessionId`, so a Codex fork reuses the parent's prompt
 *   cache (spike M0.4, spec §11 "Spike results" 10b); Anthropic ignores it.
 * - Side quest: a fresh draft conversation. A `canopy.sideQuestBriefs` member in the same commit
 *   asks for its brief; `side-quest-briefs.ts` has the parent agent write it in a hidden fork (W4).
 *   Add branch: a fresh draft with the user's brief. Its `dependsOn` may name any live thread in
 *   the parent's root (FR-11, `checkDependsOn`); the dialog offers siblings only. A new branch has
 *   no descendants and nothing depends on it yet, so it cannot close a cycle.
 */
import { type RoleLookup, agentRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor } from "@/features/runs/agent-for";
import type { Context } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  type EntryId,
  type Harness,
  ProviderDoc,
  type Tx,
} from "@earendil-works/pi-durable";
import type { AttachedRef } from "@pi-canopy/shared/threads/brief-attachments";
import type { BuildExecution } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc, ThreadSkills } from "@pi-canopy/shared/threads/thread-doc";
import { type ThreadMode, threadTags } from "@pi-canopy/shared/threads/thread-fields";
import { checkDependsOn, dependsOnRejection } from "../dependencies";
import { joinOpenGroup, type SplitRef, splitStillRuns } from "./fork-groups";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import {
  BranchRequests,
  ForksDocs,
  SideQuestBriefs,
  type StoredThreadDoc,
  ThreadDocs,
} from "../thread-docs";

export type BranchResult =
  | { readonly kind: "created"; readonly threadId: string }
  /** The same `requestId` already created this branch; nothing new was written. */
  | { readonly kind: "existing"; readonly threadId: string }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "bad_request"; readonly message: string }
  | { readonly kind: "cycle"; readonly message: string };

export type ForkInput = {
  readonly parentId: string;
  readonly requestId: string;
  readonly title: string;
  readonly anchorEntryId?: string;
  /** Written into the branch's run settings (W10.4); without it the branch inherits. */
  readonly execution?: BuildExecution;
  /** The branch's mode; without it the branch takes its parent's. */
  readonly mode?: ThreadMode;
};

export type SideQuestInput = {
  readonly parentId: string;
  readonly requestId: string;
  readonly title: string;
  readonly instruction?: string;
  /** The quest's mode; without it the quest discusses. */
  readonly mode?: ThreadMode;
  /**
   * The quest's brief as given (W13.3 Improve). Without it the parent agent writes one
   * (`side-quest-briefs.ts`); with it no writer runs.
   */
  readonly brief?: string;
  /**
   * An Improve driver (loop factory FR-I2): the quest branches from the parent's anchor entry but
   * joins no fork group, so the parent never waits on it and gets no synthesis from it.
   */
  readonly standalone?: boolean;
  /** The quest's skills, fixed at creation (FR-I4); without them the row has none. */
  readonly skills?: ThreadSkills;
  /**
   * The quest's extension set, fixed at creation (FR-E8). Without it the extensions feature
   * stamps the project's enabled set when the quest's first run starts.
   */
  readonly extensions?: readonly string[];
  /**
   * Tracker FR-I2: the task the quest takes. Its row gets `taskId`, and `take` marks the task taken
   * in the same creating commit, so a failed create takes nothing.
   */
  readonly task?: {
    readonly taskId: string;
    readonly take: (tx: Tx, threadId: string) => Promise<void>;
  };
};

export type AddBranchInput = {
  readonly parentId: string;
  readonly requestId: string;
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
  readonly dependsOn?: readonly string[];
  /** Written into the branch's run settings (W10.4); without it the branch inherits. */
  readonly execution?: BuildExecution;
  /** Split with AI's draft: created only while that split still runs on its group (W10.4). */
  readonly split?: SplitRef;
  /** The branch's tags (FR-11a); without them the branch copies its parent's. */
  readonly tags?: readonly string[];
  /** W12.2 Launch: the auto-start watcher sends the brief once the branch is Ready (FR-12a). */
  readonly autoStart?: boolean;
  /** W12.2 Launch: the plan the branch came from. */
  readonly planId?: string;
  /** NC6: the files attached to the node's brief, kept as data on the thread. */
  readonly attached?: readonly AttachedRef[];
};

export type BranchService = {
  fork(input: ForkInput): Promise<BranchResult>;
  sideQuest(input: SideQuestInput): Promise<BranchResult>;
  addBranch(input: AddBranchInput): Promise<BranchResult>;
};

/** Durable ids are positive safe integers minted by storage (`Storage.mintId`). */
function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0;
}

/** An entry id from its decimal string form, or undefined. */
export function parseEntryId(text: string): EntryId | undefined {
  if (!/^[0-9]+$/.test(text)) return undefined;
  const id = Number(text);
  return isEntryId(id) ? id : undefined;
}

type Parent = {
  readonly thread: ProjectedThread;
  readonly conversation: Conversation;
  readonly latestEntryId: EntryId;
};

/** The fields every new branch row shares. */
export function branchRow(input: {
  parent: ThreadDoc;
  parentId: string;
  kind: "fork" | "side_quest";
  title: string;
  /** Null for a standalone quest, which joins no group. */
  forkGroupId: string | null;
  anchorEntryId: string | null;
  brief: string | null;
  mode: ThreadMode;
  lifecycle: "draft" | "active";
  dependsOn: string[];
  now: number;
  /** W10.4: the new branch's `buildExecution` override; absent, it inherits. */
  execution?: BuildExecution | undefined;
  /** FR-11a: the branch's tags; absent, it copies the parent's. Written only when not empty. */
  tags?: readonly string[] | undefined;
  autoStart?: boolean | undefined;
  planId?: string | undefined;
  /** NC6: written only when not empty. */
  attached?: readonly AttachedRef[] | undefined;
  /** FR-I4, FR-E8: the branch's skills and extension set, fixed at creation. */
  skills?: ThreadSkills | undefined;
  extensions?: readonly string[] | undefined;
}): ThreadDoc {
  const tags = [...(input.tags ?? threadTags(input.parent))];
  // Tree-roles FR-SH1 (I14): a Build branch of a Build node builds on the parent's work, so it
  // waits on the parent, as `launchDependsOn` does for a plan launch. A HEAD is never waited on.
  const onBuildParent =
    input.mode === "build" &&
    input.parent.kind !== "head" &&
    input.parent.mode === "build" &&
    !input.dependsOn.includes(input.parentId);
  const dependsOn = onBuildParent ? [input.parentId, ...input.dependsOn] : input.dependsOn;
  return {
    kind: input.kind,
    title: input.title,
    rootId: input.parent.rootId,
    parentId: input.parentId,
    forkGroupId: input.forkGroupId,
    anchorEntryId: input.anchorEntryId,
    brief: input.brief,
    mode: input.mode,
    lifecycle: input.lifecycle,
    archived: false,
    dependsOn,
    summary: null,
    dropReason: null,
    createdAt: input.now,
    ...(input.execution === undefined ? {} : { settings: { buildExecution: input.execution } }),
    ...(tags.length === 0 ? {} : { tags }),
    ...(input.autoStart === true ? { autoStart: true } : {}),
    ...(input.planId === undefined ? {} : { planId: input.planId }),
    ...(input.attached === undefined || input.attached.length === 0
      ? {}
      : { attached: input.attached.map((ref) => ({ ...ref })) }),
    ...(input.skills === undefined
      ? {}
      : { skills: { picked: [...input.skills.picked], runFirst: [...input.skills.runFirst] } }),
    ...(input.extensions === undefined ? {} : { extensions: [...input.extensions] }),
  };
}

/** In a creating commit: add the new branch to the parent's open group and write its row. */
export async function writeBranch(
  tx: Tx,
  input: {
    parent: ProjectedThread;
    branchId: string;
    conversationId: ConversationId;
    /** The tree's other rows, for the new branch's role (tree-roles FR-T3). */
    lookup: RoleLookup;
    latestEntryId: EntryId;
    now: number;
    /** Joins no fork group: the row gets `forkGroupId: null` and the parent's forks doc is untouched. */
    standalone?: boolean;
    row: (forkGroupId: string | null) => StoredThreadDoc;
  },
): Promise<string | null> {
  if (input.standalone === true) {
    await writeRow(tx, input, input.row(null));
    return null;
  }
  const forks = await tx.doc(ForksDocs, input.parent.conversationId);
  const group = joinOpenGroup(forks, {
    parentId: input.parent.id,
    branchId: input.branchId,
    latestEntryId: String(input.latestEntryId),
    now: input.now,
  });
  await writeRow(tx, input, input.row(group.id));
  return group.id;
}

/**
 * The branch row and its role's agent selection, in one commit: a fork copies its parent's agent
 * state, so without this a fork of a HEAD or driver would keep their tools (tree-roles FR-T10).
 */
async function writeRow(
  tx: Tx,
  input: { branchId: string; conversationId: ConversationId; lookup: RoleLookup },
  row: StoredThreadDoc,
): Promise<void> {
  await tx.doc(ThreadDocs, input.branchId, row);
  await applyAgentFor(tx, input.conversationId, {
    ...agentRole(row, (id) => (id === input.branchId ? row : input.lookup(id))),
    run: "discuss",
    retract: "all",
  });
}

/** Thrown inside `addBranch`'s create commit to roll it back when its split has stopped. */
class SplitStopped extends Error {}

export function createBranchService({
  harness,
  projection,
  context,
  now = Date.now,
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  now?: () => number;
}): BranchService {
  async function parentOf(
    parentId: string,
  ): Promise<Parent | Exclude<BranchResult, { kind: "created" | "existing" }>> {
    await projection.ready();
    const thread = projection.thread(parentId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) {
      return { kind: "not_found", message: "No such thread" };
    }
    const conversation = await harness.conversation(thread.conversationId, context);
    if (conversation === undefined) return { kind: "not_found", message: "No such thread" };
    const latestEntryId = await harness.commit(
      (tx) => tx.latestEntryId(thread.conversationId),
      context,
    );
    if (latestEntryId === undefined) {
      return { kind: "conflict", message: "The thread has no entries to branch from yet" };
    }
    return { thread, conversation, latestEntryId };
  }

  async function earlier(requestId: string): Promise<BranchResult | undefined> {
    const found = await harness.snapshot(BranchRequests, requestId, context);
    return found === undefined ? undefined : { kind: "existing", threadId: found.threadId };
  }

  async function forkOnce(input: ForkInput): Promise<BranchResult> {
    const seen = await earlier(input.requestId);
    if (seen !== undefined) return seen;
    const parent = await parentOf(input.parentId);
    if (!("conversation" in parent)) return parent;
    let at = parent.latestEntryId;
    if (input.anchorEntryId !== undefined) {
      const anchor = parseEntryId(input.anchorEntryId);
      const visible =
        anchor !== undefined &&
        (await parent.conversation.context(context, { at: anchor }).then(
          () => true,
          () => false,
        ));
      if (anchor === undefined || !visible) {
        return { kind: "bad_request", message: "anchorEntryId is not an entry of this thread" };
      }
      at = anchor;
    }
    const provider = await harness.snapshot(ProviderDoc, parent.thread.conversationId, context);
    const created = now();
    const fork = await parent.conversation.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const branchId = String(conversationId);
          await writeBranch(tx, {
            conversationId,
            lookup: (id) => projection.thread(id)?.doc,
            parent: parent.thread,
            branchId,
            latestEntryId: parent.latestEntryId,
            now: created,
            row: (forkGroupId) =>
              branchRow({
                parent: parent.thread.doc,
                parentId: parent.thread.id,
                kind: "fork",
                title: input.title,
                forkGroupId,
                anchorEntryId: String(at),
                brief: null,
                mode: input.mode ?? parent.thread.doc.mode,
                lifecycle: "active",
                dependsOn: [],
                now: created,
                execution: input.execution,
              }),
          });
          await tx.doc(BranchRequests, input.requestId, { threadId: branchId });
          if (provider !== undefined) {
            const copy = await tx.doc(ProviderDoc, conversationId);
            copy.sessionId = provider.sessionId;
          }
        },
      },
      context,
    );
    await projection.track(fork.id);
    return { kind: "created", threadId: String(fork.id) };
  }

  async function sideQuestOnce(input: SideQuestInput): Promise<BranchResult> {
    const seen = await earlier(input.requestId);
    if (seen !== undefined) return seen;
    const parent = await parentOf(input.parentId);
    if (!("conversation" in parent)) return parent;
    const created = now();
    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const branchId = String(conversationId);
          await writeBranch(tx, {
            conversationId,
            lookup: (id) => projection.thread(id)?.doc,
            parent: parent.thread,
            branchId,
            latestEntryId: parent.latestEntryId,
            now: created,
            standalone: input.standalone === true,
            row: (forkGroupId) => ({
              ...branchRow({
                parent: parent.thread.doc,
                parentId: parent.thread.id,
                kind: "side_quest",
                title: input.title,
                forkGroupId,
                anchorEntryId: null,
                brief: input.brief ?? null,
                mode: input.mode ?? "discuss",
                lifecycle: "draft",
                dependsOn: [],
                now: created,
                skills: input.skills,
                extensions: input.extensions,
              }),
              ...(input.task === undefined ? {} : { taskId: input.task.taskId }),
            }),
          });
          await tx.doc(BranchRequests, input.requestId, { threadId: branchId });
          await input.task?.take(tx, branchId);
          if (input.brief !== undefined) return;
          await tx.doc(SideQuestBriefs, branchId, {
            parentId: parent.thread.id,
            title: input.title,
            instruction: input.instruction ?? null,
            writerId: null,
          });
        },
      },
      context,
    );
    await projection.track(conversation.id);
    return { kind: "created", threadId: String(conversation.id) };
  }

  async function addBranchOnce(input: AddBranchInput): Promise<BranchResult> {
    const seen = await earlier(input.requestId);
    if (seen !== undefined) return seen;
    const parent = await parentOf(input.parentId);
    if (!("conversation" in parent)) return parent;
    const dependsOn = [...(input.dependsOn ?? [])];
    // A new branch has no id yet; any non-id placeholder works (real ids are decimal).
    const check = checkDependsOn({
      projection,
      thread: { id: "(new branch)", rootId: parent.thread.doc.rootId },
      dependsOn,
    });
    if (!check.ok) return dependsOnRejection(check.error);
    const created = now();
    const { split } = input;
    const create = harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const branchId = String(conversationId);
          // Checked in the create commit: a Cancel fork that lands first leaves no draft behind.
          if (split !== undefined) {
            const forks = await tx.doc(ForksDocs, parent.thread.conversationId);
            if (!splitStillRuns(forks, split)) throw new SplitStopped();
          }
          await writeBranch(tx, {
            conversationId,
            lookup: (id) => projection.thread(id)?.doc,
            parent: parent.thread,
            branchId,
            latestEntryId: parent.latestEntryId,
            now: created,
            row: (forkGroupId) =>
              branchRow({
                parent: parent.thread.doc,
                parentId: parent.thread.id,
                kind: "side_quest",
                title: input.title,
                forkGroupId,
                anchorEntryId: null,
                brief: input.brief,
                mode: input.mode,
                lifecycle: "draft",
                dependsOn,
                now: created,
                execution: input.execution,
                tags: input.tags,
                autoStart: input.autoStart,
                planId: input.planId,
                attached: input.attached,
              }),
          });
          await tx.doc(BranchRequests, input.requestId, { threadId: branchId });
        },
      },
      context,
    );
    const conversation = await create.catch((err: unknown) => {
      if (err instanceof SplitStopped) return undefined;
      throw err;
    });
    if (conversation === undefined) {
      return { kind: "conflict", message: "The split was cancelled" };
    }
    await projection.track(conversation.id);
    return { kind: "created", threadId: String(conversation.id) };
  }

  // One request at a time: the `requestId` check and the create must not interleave.
  let queue: Promise<unknown> = Promise.resolve();
  function serial(run: () => Promise<BranchResult>): Promise<BranchResult> {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  }

  return {
    fork: (input) => serial(() => forkOnce(input)),
    sideQuest: (input) => serial(() => sideQuestOnce(input)),
    addBranch: (input) => serial(() => addBranchOnce(input)),
  };
}
