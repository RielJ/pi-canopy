/**
 * W13.3 Start: the Improve root (created on the first Start, W13.1), then a side quest of its
 * HEAD whose brief and first message are the whole text, then that message through the runs
 * send path (build → build queue). Each step is idempotent per `requestId`, and Starts run one
 * at a time, so two concurrent first Starts make one root.
 *
 * Loop factory (FR-I1, FR-I2): with a `projectId` the root is that project's Improve root, made
 * on the project's first Start with the project path and base branch, and the quest is the
 * project's Discuss driver.
 */
import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { StartImproveRequest } from "@pi-canopy/shared/api/endpoints";
import { type RequestId, RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { RunsFeature } from "@/features/runs/feature";
import type { BranchService } from "@/features/threads/forks/branches";
import { createRootService } from "@/features/threads/roots";
import type { ThreadProjection } from "@/features/threads/views/projection";

/** The most characters of the text's first line a quest title keeps. */
export const IMPROVE_TITLE_MAX = 80;
export const IMPROVE_ROOT_TITLE = "Improve";

export type StartResult =
  | {
      readonly kind: "started";
      readonly threadId: string;
      readonly rootId: string;
      /** False for a retried request: the quest existed already. */
      readonly created: boolean;
    }
  | { readonly kind: "not_configured" }
  | { readonly kind: "repo_invalid"; readonly message: string }
  | { readonly kind: "not_found" | "conflict" | "bad_request" | "cycle"; readonly message: string }
  | { readonly kind: "waiting_on_sibling"; readonly message: string };

/** A Start. `projectId` set: a project Start (FR-I1); absent: the deprecated W13 Start. */
export type StartInput = StartImproveRequest & { readonly projectId?: string };

export type ImproveStarter = (input: StartInput) => Promise<StartResult>;

/** Where a new Improve root points. */
export type ImproveTarget = { readonly repoPath: string; readonly baseBranch?: string };

/** The root's request id for a Start: within `RequestIdSchema`'s 200 characters for any input. */
function rootRequestId(requestId: RequestId, projectId: string | undefined): RequestId {
  const key = projectId === undefined ? requestId : `${projectId}\n${requestId}`;
  const digest = createHash("sha256").update(key).digest("hex");
  return RequestIdSchema.parse(`improve-root:${digest}`);
}

/** First line of `text`, cut to {@link IMPROVE_TITLE_MAX} characters (code points). */
export function improveTitle(text: string): string {
  const first = text.trim().split(/\r?\n/, 1)[0] ?? "";
  return Array.from(first.trim()).slice(0, IMPROVE_TITLE_MAX).join("").trimEnd();
}

/**
 * The live Improve root's id, or null before the first Start. With `projectId`, only that
 * project's root (FR-I1); without it, any Improve root (the deprecated W13 routes).
 */
export function improveRootId(projection: ThreadProjection, projectId?: string): string | null {
  const root = projection
    .threads()
    .find(
      (thread) =>
        thread.doc.kind === "head" &&
        thread.doc.system === "improve" &&
        thread.doc.deletedAt === undefined &&
        (projectId === undefined || thread.doc.projectId === projectId),
    );
  return root?.id ?? null;
}

/** A driver (FR-I2) is a non-HEAD thread under a live project's Improve root. */
export function isDriver(projection: Pick<ThreadProjection, "thread">, threadId: string): boolean {
  const thread = projection.thread(threadId);
  if (thread === undefined || thread.doc.kind === "head") return false;
  const root = projection.thread(thread.doc.rootId);
  return root?.doc.system === "improve" && root.doc.projectId !== undefined;
}

/** The passive entry that gives a fresh Improve root an entry to branch from. */
export const IMPROVE_ANCHOR_KIND = "canopy.improve.anchor";

export function createImproveStarter({
  harness,
  projection,
  branches,
  send,
  target,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  branches: BranchService;
  send: RunsFeature["send"];
  /** Where a new root for `projectId` (or the W13 root) points, or null when there is none. */
  target: (projectId: string | undefined) => Promise<ImproveTarget | null>;
  context: Context;
}): ImproveStarter {
  const roots = createRootService({ harness, projection, context });

  async function rootFor(
    requestId: RequestId,
    projectId: string | undefined,
  ): Promise<StartResult | { readonly kind: "root"; readonly rootId: string }> {
    await projection.ready();
    const existing = improveRootId(projection, projectId);
    if (existing !== null) return { kind: "root", rootId: existing };
    const found = await target(projectId);
    if (found === null) return { kind: "not_configured" };
    // Keyed by the Start's request id: a retry finds this root even if it was deleted since.
    const created = await roots.createRoot({
      requestId: rootRequestId(requestId, projectId),
      repoPath: found.repoPath,
      ...(found.baseBranch === undefined ? {} : { baseBranch: found.baseBranch }),
      ...(projectId === undefined ? {} : { projectId }),
      title: IMPROVE_ROOT_TITLE,
      system: "improve",
    });
    return created.kind === "repo_invalid" ? created : { kind: "root", rootId: created.rootId };
  }

  /**
   * A fresh root has no entries, and a fork needs one to branch from. A passive write (`kind` and
   * `data` only) is appended at once, and the model never sees it (pi-durable 1.6.0
   * `harness/types.d.ts:861-866`). The root id keys the request, so it is written once.
   */
  async function ensureAnchor(rootId: string): Promise<void> {
    const thread = projection.thread(rootId);
    if (thread === undefined) return;
    const latest = await harness.commit((tx) => tx.latestEntryId(thread.conversationId), context);
    if (latest !== undefined) return;
    const conversation = await harness.conversation(thread.conversationId, context);
    if (conversation === undefined) return;
    const submission = await conversation.submit(
      {
        type: "write",
        requestId: `improve-anchor:${rootId}`,
        entry: { kind: IMPROVE_ANCHOR_KIND, data: { system: "improve" } },
      },
      context,
    );
    await submission.wait(context);
  }

  async function startOnce(input: StartInput): Promise<StartResult> {
    const root = await rootFor(input.requestId, input.projectId);
    if (root.kind !== "root") return root;
    await ensureAnchor(root.rootId);
    const quest = await branches.sideQuest({
      parentId: root.rootId,
      requestId: input.requestId,
      title: improveTitle(input.text),
      brief: input.text,
      mode: input.mode,
    });
    if (quest.kind !== "created" && quest.kind !== "existing") return quest;
    const sent = await send(quest.threadId, {
      requestId: input.requestId,
      text: input.text,
      mode: input.mode,
      ...(input.images === undefined ? {} : { images: input.images }),
    });
    if (sent.kind === "not_found") return { kind: "not_found", message: "No such thread" };
    if (sent.kind !== "accepted") return sent;
    return {
      kind: "started",
      threadId: quest.threadId,
      rootId: root.rootId,
      created: quest.kind === "created",
    };
  }

  // One Start at a time: the root lookup and its creation must not interleave. This process is the
  // only writer of its harness.sqlite, so an in-process queue is enough.
  let queue: Promise<unknown> = Promise.resolve();
  return (input) => {
    const run = queue.then(() => startOnce(input));
    queue = run.catch(() => undefined);
    return run;
  };
}
