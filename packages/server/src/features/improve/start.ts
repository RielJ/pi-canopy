/**
 * W13.3 Start: the Improve root (created on the first Start, W13.1), then a side quest of its
 * HEAD whose brief and first message are the whole text, then that message through the runs
 * send path (build → build queue). Each step is idempotent per `requestId`, and Starts run one
 * at a time, so two concurrent first Starts make one root.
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

export type ImproveStarter = (input: StartImproveRequest) => Promise<StartResult>;

/** The root's request id for a Start: within `RequestIdSchema`'s 200 characters for any input. */
function rootRequestId(requestId: RequestId): RequestId {
  const digest = createHash("sha256").update(requestId).digest("hex");
  return RequestIdSchema.parse(`improve-root:${digest}`);
}

/** First line of `text`, cut to {@link IMPROVE_TITLE_MAX} characters (code points). */
export function improveTitle(text: string): string {
  const first = text.trim().split(/\r?\n/, 1)[0] ?? "";
  return Array.from(first.trim()).slice(0, IMPROVE_TITLE_MAX).join("").trimEnd();
}

/** The live Improve root's id, or null before the first Start. */
export function improveRootId(projection: ThreadProjection): string | null {
  const root = projection
    .threads()
    .find(
      (thread) =>
        thread.doc.kind === "head" &&
        thread.doc.system === "improve" &&
        thread.doc.deletedAt === undefined,
    );
  return root?.id ?? null;
}

/** The passive entry that gives a fresh Improve root an entry to branch from. */
export const IMPROVE_ANCHOR_KIND = "canopy.improve.anchor";

export function createImproveStarter({
  harness,
  projection,
  branches,
  send,
  repoPath,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  branches: BranchService;
  send: RunsFeature["send"];
  /** The resolved repo path (W13.1), or null when there is none. */
  repoPath: () => Promise<string | null>;
  context: Context;
}): ImproveStarter {
  const roots = createRootService({ harness, projection, context });

  async function rootFor(
    requestId: RequestId,
  ): Promise<StartResult | { readonly kind: "root"; readonly rootId: string }> {
    await projection.ready();
    const existing = improveRootId(projection);
    if (existing !== null) return { kind: "root", rootId: existing };
    const path = await repoPath();
    if (path === null) return { kind: "not_configured" };
    // Keyed by the Start's request id: a retry finds this root even if it was deleted since.
    const created = await roots.createRoot({
      requestId: rootRequestId(requestId),
      repoPath: path,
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

  async function startOnce(input: StartImproveRequest): Promise<StartResult> {
    const root = await rootFor(input.requestId);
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
