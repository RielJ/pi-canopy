/**
 * Thread updates behind `PATCH /threads/:id` and the tag routes (FR-4, FR-11, FR-11a, FR-12a,
 * W10.3). Each call takes a thread id and a change and returns a result kind; the routes map the
 * kind to HTTP.
 *
 * Updates run one at a time on one queue: two dependency links checked before either commits could
 * close a cycle between them (FR-11). A commit resolves after the thread projection saw it, so the
 * next update in the queue checks against the new rows.
 */
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor } from "@/features/runs/agent-for";
import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import type { Harness } from "@earendil-works/pi-durable";
import type { PatchThreadRequest } from "@pi-canopy/shared/api/endpoints";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { applyRunSettingsPatch } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  MODE_CHANGE_ENTRY_KIND,
  type ModeChangeEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { checkDependsOn, dependsOnRejection } from "../dependencies";
import { acceptTag, dismissTag, editTags, type TagChange } from "../tags/tag-edits";
import { setMode } from "../role-model";
import { ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { closedTreeMessage, closedTreeOf } from "../views/views";

type NotFound = { readonly kind: "not_found"; readonly message: string };

/** A `PATCH` outcome. `updated` carries the thread's chat-list row after the commit. */
export type ThreadUpdateResult =
  | { readonly kind: "updated"; readonly thread: ChatListItem }
  | NotFound
  /** `settings.model` names no model the server knows. */
  | { readonly kind: "invalid_model"; readonly message: string }
  /** `dependsOn` would close a cycle (FR-11). */
  | { readonly kind: "cycle"; readonly message: string }
  /** `dependsOn` is refused for another reason: self, unknown, another root, an ancestor. */
  | { readonly kind: "invalid_dependencies"; readonly message: string }
  /** `archived: false` on a closed tree's root or driver: Reopen restores it, not PATCH. */
  | { readonly kind: "closed"; readonly message: string };

/** Accept or Dismiss of one suggested tag (FR-11a). */
export type TagAction = "accept" | "dismiss";

/** A tag outcome: `conflict` when the tag is not a suggestion, or the thread has no room. */
export type TagUpdateResult =
  | { readonly kind: "updated"; readonly thread: ChatListItem }
  | NotFound
  | { readonly kind: "conflict"; readonly message: string };

export type ThreadUpdates = {
  /** Title, archived, mode, dependencies, tags and run settings. */
  update(input: {
    readonly threadId: string;
    readonly patch: PatchThreadRequest;
  }): Promise<ThreadUpdateResult>;
  tag(input: {
    readonly threadId: string;
    readonly tag: string;
    readonly action: TagAction;
  }): Promise<TagUpdateResult>;
  /**
   * A model-written title: renames the thread to `to` only while its title is still `from`. Runs in
   * the same queue as `update`, so a user rename that reached it first wins.
   */
  renameIfTitle(input: {
    readonly threadId: string;
    readonly from: string;
    readonly to: string;
  }): Promise<"renamed" | "kept" | "not_found">;
};

const NOT_FOUND: NotFound = { kind: "not_found", message: "No such thread" };

type Refusal = Exclude<ThreadUpdateResult, { readonly kind: "updated" } | NotFound>;

/** The row fields a patch sets, other than `mode`. */
function editRow(doc: ThreadDoc, patch: PatchThreadRequest): void {
  if (patch.title !== undefined) doc.title = patch.title;
  if (patch.archived !== undefined) doc.archived = patch.archived;
  // FR-12a: archiving clears auto-start.
  if (patch.archived === true) delete doc.autoStart;
  if (patch.dependsOn !== undefined) doc.dependsOn = [...patch.dependsOn];
  if (patch.tags !== undefined) Object.assign(doc, editTags(doc, patch.tags));
  if (patch.settings !== undefined) {
    doc.settings = applyRunSettingsPatch(doc.settings, patch.settings);
  }
}

const TAG_EDITS = {
  accept: acceptTag,
  dismiss: dismissTag,
} as const satisfies Record<TagAction, (doc: ThreadDoc, tag: string) => TagChange>;

export function createThreadUpdates({
  harness,
  projection,
  models,
  row,
  context,
}: {
  readonly harness: Harness;
  readonly projection: ThreadProjection;
  /** Checks that `settings.model` names a model the server knows. */
  readonly models: Pick<Models, "getModel">;
  /** The chat-list row of a thread, with its effective run settings. */
  readonly row: (thread: ProjectedThread) => ChatListItem;
  readonly context: Context;
}): ThreadUpdates {
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  }

  /** The live thread, or undefined for an unknown or deleted one. */
  async function liveThread(threadId: string): Promise<ProjectedThread | undefined> {
    await projection.ready();
    const thread = projection.thread(threadId);
    return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
  }

  /** The thread after a commit. The commit resolves after publication, where the projection runs. */
  function committed(threadId: string): ProjectedThread {
    const updated = projection.thread(threadId);
    if (updated === undefined) throw new Error(`thread ${threadId} left the projection`);
    return updated;
  }

  /** Why `patch` is refused for `thread`, or undefined when it may commit. */
  function refusal(thread: ProjectedThread, patch: PatchThreadRequest): Refusal | undefined {
    if (patch.archived === false && thread.doc.archived) {
      const tree = closedTreeOf(projection, thread);
      if (tree !== undefined) return { kind: "closed", message: closedTreeMessage(tree) };
    }
    const model = patch.settings?.model;
    if (model != null && models.getModel(model.provider, model.id) === undefined) {
      return {
        kind: "invalid_model",
        message: `settings.model: no model ${model.provider}/${model.id}`,
      };
    }
    if (patch.dependsOn === undefined) return undefined;
    const check = checkDependsOn({
      projection,
      thread: { id: thread.id, rootId: thread.doc.rootId },
      dependsOn: patch.dependsOn,
    });
    if (check.ok) return undefined;
    const rejected = dependsOnRejection(check.error);
    return rejected.kind === "cycle"
      ? { kind: "cycle", message: rejected.message }
      : { kind: "invalid_dependencies", message: rejected.message };
  }

  async function update(threadId: string, patch: PatchThreadRequest): Promise<ThreadUpdateResult> {
    const thread = await liveThread(threadId);
    if (thread === undefined) return NOT_FOUND;
    const refused = refusal(thread, patch);
    if (refused !== undefined) return refused;
    const modeChange: ModeChangeEntryData | undefined =
      patch.mode === undefined || patch.mode === thread.doc.mode
        ? undefined
        : { from: thread.doc.mode, to: patch.mode };
    const conversation =
      modeChange === undefined
        ? undefined
        : await harness.conversation(thread.conversationId, context);
    await harness.commit(async (tx) => {
      // The row exists, so the seed is never used to create one.
      const doc = await tx.doc(ThreadDocs, threadId, thread.doc);
      if (modeChange !== undefined) {
        setMode(doc, modeChange.to, (id) => projection.thread(id)?.doc);
        // The Phase line in the transcript (FR-4); the model does not see it.
        await conversation?.submit(tx, {
          type: "write",
          entry: { kind: MODE_CHANGE_ENTRY_KIND, data: modeChange },
        });
      }
      editRow(doc, patch);
      if (modeChange !== undefined) {
        // Tree-roles FR-T3 (G7 I16): a mode change can change the role's tools.
        await applyAgentFor(tx, thread.conversationId, {
          ...agentRole(doc, (id) => (id === threadId ? doc : projection.thread(id)?.doc)),
        });
      }
    }, context);
    const updated = committed(threadId);
    return { kind: "updated", thread: row(updated) };
  }

  async function tag(threadId: string, name: string, action: TagAction): Promise<TagUpdateResult> {
    const thread = await liveThread(threadId);
    if (thread === undefined) return NOT_FOUND;
    const edit = TAG_EDITS[action];
    const outcome = await harness.commit(async (tx): Promise<TagChange> => {
      const doc = await tx.doc(ThreadDocs, threadId, thread.doc);
      const result = edit(doc, name);
      if (result.kind === "changed") Object.assign(doc, result.fields);
      return result;
    }, context);
    if (outcome.kind === "conflict") return outcome;
    return { kind: "updated", thread: row(committed(threadId)) };
  }

  return {
    update: (input) => serial(() => update(input.threadId, input.patch)),
    tag: (input) => serial(() => tag(input.threadId, input.tag, input.action)),
    renameIfTitle: ({ threadId, from, to }) =>
      serial(async () => {
        const thread = await liveThread(threadId);
        if (thread === undefined) return "not_found";
        if (thread.doc.title !== from) return "kept";
        const result = await update(threadId, {
          requestId: RequestIdSchema.parse(`model-title:${threadId}`),
          title: to,
        });
        return result.kind === "updated" ? "renamed" : "not_found";
      }),
  };
}
