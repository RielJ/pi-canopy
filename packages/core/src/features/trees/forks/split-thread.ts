/**
 * `POST /threads/:id/split`, Split with AI: the harness's small model reads the node's saved
 * transcript and proposes drafts, which join the node's fork group. The user starts them; like the
 * user's own forks, the node does not wait for them (`isUserFork`).
 *
 * The request is answered at once and the model runs after it, so the node's session is never
 * touched. The card shows the split running, then its drafts, or why it failed. A restart cuts the
 * call off, and the next boot makes it again. Cancel fork ends it.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { SplitRequest } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import type { OneShotFailure } from "@/features/harness/port/one-shot";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { badRequest, conflict, notFound } from "../cards/answer-card";
import { placeFields, planPlaces } from "../children/placement";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { conversationText } from "./side-quest-brief";
import {
  parseSplitDrafts,
  SPLIT_SYSTEM_PROMPT,
  type SplitDraft,
  splitRequestText,
} from "./split-drafts";
import type { SplitRecord, SplitRecords } from "./split-records";

const TIMEOUT_MS = 120_000;

type Drafts =
  | { readonly ok: true; readonly drafts: readonly SplitDraft[] }
  | { readonly ok: false; readonly error: string };

const failed = (error: string): Drafts => ({ ok: false, error });

function failureText(failure: OneShotFailure): string {
  switch (failure.reason) {
    case "no_small_model":
      return "No small model is available to split the conversation. Set one in Settings.";
    case "aborted":
      return "The model took too long to answer.";
    case "failed":
      return failure.message;
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

export interface SplitThread {
  /** `saveReply` runs in the transaction that accepts the split. */
  split(args: {
    readonly threadId: ThreadId;
    readonly body: SplitRequest;
    readonly saveReply: () => void;
  }): Promise<void>;
  /** Runs the splits a stopped server cut off. Does not wait for them. */
  start(): void;
}

export function createSplitThread({
  records,
  splits,
  registry,
  readTranscript,
  signal,
  log,
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
}: {
  records: ThreadRecords;
  splits: SplitRecords;
  registry: Pick<HarnessRegistry, "get">;
  /** Opens no session. */
  readTranscript: (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]>;
  /** Aborted when the server closes: nothing is written after that. */
  signal: AbortSignal;
  log: Pick<Logger, "error">;
  now?: () => number;
  timeoutMs?: number;
}): SplitThread {
  function splittable(threadId: ThreadId): ThreadRecord {
    const source = records.getThread(threadId);
    const tree = source === undefined ? undefined : records.getTree(source.treeId);
    if (source === undefined || tree === undefined) throw notFound(`No thread ${threadId}`);
    if (tree.closed !== null) throw conflict("This tree is closed. Reopen it to split this node.");
    if (source.lifecycle === "dropped") throw conflict("This node was removed from its tree.");
    return source;
  }

  async function askForDrafts({ threadId, request, anchor }: SplitRecord): Promise<Drafts> {
    const source = splittable(threadId);
    const tree = records.getTree(source.treeId);
    const harness = tree === undefined ? undefined : registry.get(tree.harness);
    if (harness === undefined || !harness.ok)
      return failed("This tree's harness is not available.");
    const entries = await readTranscript(source);
    const end = entries.findIndex((entry) => entry.key === anchor);
    const read = end === -1 ? entries : entries.slice(0, end + 1);
    const reply = await harness.value.oneShot({
      system: SPLIT_SYSTEM_PROMPT,
      input: splitRequestText(request.hint, conversationText(read)),
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!reply.ok) return failed(failureText(reply.error));
    const drafts = parseSplitDrafts(reply.value);
    return drafts === undefined
      ? failed("The model did not answer with a list of threads.")
      : { ok: true, drafts };
  }

  function createDrafts({ threadId, request, anchor }: SplitRecord, drafts: readonly SplitDraft[]) {
    const source = splittable(threadId);
    const { treeId } = source;
    const members = records.listThreads({ treeId, archived: true });
    const first = members.reduce((max, node) => Math.max(max, node.order + 1), 0);
    const ids = drafts.map(() => randomUUID());
    const createdAt = now();
    const places = planPlaces({
      members,
      parentId: source.id,
      nodes: drafts.map(({ title, dependsOn }, index) => ({
        id: ids[index] ?? randomUUID(),
        title,
        waits: dependsOn.flatMap((on) => ids[on] ?? []),
      })),
    });
    if (!places.ok) throw new Error(places.error);
    for (const [index, draft] of drafts.entries()) {
      const place = places.value[index];
      if (place === undefined) continue;
      // The user's choice for the whole split beats the model's for one draft.
      const mode = request.mode ?? draft.mode;
      records.createThread({
        ...placeFields(place),
        treeId,
        parentId: source.id,
        kind: "fork",
        title: draft.title,
        mode,
        role: mode,
        lifecycle: "draft",
        brief: draft.brief,
        forkAnchor: anchor,
        order: first + index,
        runSettings: {
          ...source.runSettings,
          ...(request.execution === undefined ? {} : { buildExecution: request.execution }),
        },
        createdAt,
      });
    }
  }

  async function run(split: SplitRecord): Promise<void> {
    const { threadId, request } = split;
    let result: Drafts;
    try {
      result = await askForDrafts(split);
    } catch (err) {
      log.error({ err, threadId }, "split: asking for drafts failed");
      result = failed(err instanceof Error ? err.message : String(err));
    }
    if (signal.aborted) return;
    records.batch(() => {
      // Cancelled, or its node is gone.
      const current = splits.get(threadId);
      if (current?.request.requestId !== request.requestId || current.error !== null) return;
      if (result.ok) {
        createDrafts(split, result.drafts);
        splits.remove(threadId);
      } else {
        splits.save({ ...split, error: result.error });
      }
      records.touch(threadId);
    });
  }

  function runInBackground(split: SplitRecord): void {
    run(split).catch((err: unknown) => {
      const { threadId } = split;
      log.error({ err, threadId }, "split: saving the drafts failed");
      if (signal.aborted || splits.get(threadId) === undefined) return;
      splits.save({ ...split, error: err instanceof Error ? err.message : String(err) });
      records.touch(threadId);
    });
  }

  return {
    async split({ threadId, body, saveReply }) {
      const entries = await readTranscript(splittable(threadId));
      const rows = entries.filter((entry) => entry.kind !== "usage");
      const { anchorKey } = body;
      const at =
        anchorKey === undefined ? rows.at(-1) : rows.find((entry) => entry.key === anchorKey);
      if (at === undefined) {
        throw anchorKey === undefined
          ? conflict("This node has said nothing yet.")
          : badRequest("anchorKey is not a row of this thread");
      }
      const split: SplitRecord = { threadId, request: body, anchor: at.key, error: null };
      records.batch(() => {
        // The tree can close, or another split start, while the transcript is read.
        splittable(threadId);
        if (splits.get(threadId)?.error === null) {
          throw conflict("A split of this node is already running.");
        }
        splits.save(split);
        saveReply();
        records.touch(threadId);
      });
      runInBackground(split);
    },

    start() {
      for (const split of splits.running()) runInBackground(split);
    },
  };
}
