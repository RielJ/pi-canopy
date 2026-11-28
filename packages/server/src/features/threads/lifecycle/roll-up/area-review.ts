/**
 * Tree workflow K8b: the area review before the server rolls up a sub-head.
 *
 * A sub-head with 2 or more Done Build children, or whose plan branch sets `review: true`, gets one
 * fresh-context model call before K6 writes its roll-up. The reviewer reads the area brief, each
 * child's note, and each Build child's diff cut down per file. It checks what the gate cannot:
 * design, intent, and mismatches between the children.
 *
 * - `approve`: the roll-up goes ahead.
 * - `reopen`: each named child is reopened through the judge (`reopen_child`), so the per-node
 *   reopen budget and its stop rules apply. The roll-up waits. A reopened child's next note changes
 *   the signature, and the next settle reviews the area again.
 * - The review fails to run, or names no child the judge accepts: the roll-up goes ahead, recorded
 *   as `error`.
 *
 * The record on the sub-head (`ThreadDoc.areaReview`) keeps one review per signature, so a watcher
 * tick never pays for a second call on the same notes.
 */
import { createHash } from "node:crypto";
import type { Models } from "@earendil-works/pi-ai";
import type { DocumentReader } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { AreaReview } from "@pi-canopy/shared/gate/gate";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import {
  type ThreadDoc,
  VerdictTagSchema,
  type VerdictTag,
} from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";
import { askReviewer, cutDiff, replyJson } from "@/features/checks/manual-review";
import { planBranchOf } from "@/features/plans/plan-docs";
import type { git } from "@/features/threads/repo";
import type { ReopenChildHandler } from "../judge";
import type { RollUpView } from "./server-roll-up";

type GitRun = typeof git;
type JudgeApi = Parameters<ReopenChildHandler>[0]["api"];

/** Build children that trigger an area review on their own. */
export const AREA_REVIEW_MIN_BUILDS = 2;
/** Diff lines per file and per child the reviewer sees. */
const AREA_LINES_PER_FILE = 60;
const AREA_LINES_PER_CHILD = 300;

export type AreaChild = {
  readonly id: string;
  readonly title: string;
  readonly build: boolean;
  readonly note: string;
  /** Cut diff of a Build child; empty for a Discuss child. */
  readonly diff: string;
};

export type AreaReviewRequest = {
  readonly threadId: string;
  readonly title: string;
  readonly brief: string;
  readonly children: readonly AreaChild[];
};

export type AreaReopen = {
  /** 1-based index into the request's children. */
  readonly child: number;
  readonly tag: VerdictTag;
  readonly feedback: string;
};

export type AreaVerdict =
  | { readonly verdict: "approve" }
  | { readonly verdict: "reopen"; readonly reopen: readonly AreaReopen[] };

/** Reviews one area. Throws when the review cannot run or its reply is unreadable. */
export type ReviewArea = (request: AreaReviewRequest) => Promise<AreaVerdict>;

export const AREA_REVIEW_SYSTEM_PROMPT = [
  "You review one area of a coding task tree: several nodes built the pieces of one brief, and each one's tests already passed.",
  "You get the area brief, then each node's note and diff (long files are cut).",
  "Check what tests cannot: that the pieces fit together, match the brief's intent, and agree on names, interfaces and data shapes.",
  "Reopen a node only for a concrete defect it can fix. Do not ask for extra work or style changes.",
  'Reply with JSON only: {"verdict":"approve"} or {"verdict":"reopen","reopen":[{"child":<node number>,"tag":"acceptance"|"scope"|"build"|"tests","feedback":"<the defect, the file, and the fix, at most 3 sentences>"}]}.',
].join(" ");

const ReplySchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("approve") }),
  z.object({
    verdict: z.literal("reopen"),
    reopen: z
      .array(
        z.object({
          child: z.int().min(1),
          tag: VerdictTagSchema,
          feedback: z.string().trim().min(1).max(2_000),
        }),
      )
      .min(1),
  }),
]);

/** The verdict in a model reply. Throws when it is unreadable or names a child out of range. */
export function parseAreaReply(reply: string, childCount: number): AreaVerdict {
  const verdict = replyJson(reply, ReplySchema);
  if (verdict.verdict === "reopen") {
    const outOfRange = verdict.reopen.find((item) => item.child > childCount);
    if (outOfRange !== undefined) {
      throw new Error(`review reply: no node ${outOfRange.child} (there are ${childCount})`);
    }
  }
  return verdict;
}

/** The user message for one area review. */
export function areaRequestText(request: AreaReviewRequest): string {
  const children = request.children.map((child, index) => {
    const kind = child.build ? "Build" : "Discuss";
    const lines = [`## Node ${index + 1}: ${child.title} (${kind})`, "", "### Note", child.note];
    if (child.build) lines.push("", "### Diff", child.diff === "" ? "(no changes)" : child.diff);
    return lines.join("\n");
  });
  return [`# Area: ${request.title}`, "", "## Brief", request.brief, "", ...children].join("\n");
}

/** The production {@link ReviewArea}: one call on `modelOf(threadId)`. */
export function createAreaReviewer(
  models: Pick<Models, "getModel" | "completeSimple">,
  modelOf: (threadId: string) => ModelRef | undefined,
): ReviewArea {
  return async (request) => {
    const ref = modelOf(request.threadId);
    if (ref === undefined) throw new Error(`no model for thread ${request.threadId}`);
    const reply = await askReviewer(
      models,
      ref,
      AREA_REVIEW_SYSTEM_PROMPT,
      areaRequestText(request),
    );
    return parseAreaReply(reply, request.children.length);
  };
}

type Child = { readonly id: string; readonly doc: ThreadDoc };

/** The children an area review covers: every live, not dropped child of the sub-head's groups. */
function reviewedChildren(view: RollUpView, threadId: string): Child[] {
  return view
    .forkGroups(threadId)
    .flatMap((group) => group.branchIds)
    .flatMap((id) => {
      const doc = view.thread(id)?.doc;
      return doc === undefined || doc.deletedAt !== undefined || doc.lifecycle === "dropped"
        ? []
        : [{ id, doc }];
    });
}

/** One review per set of child notes: a reopened child's next note changes it. */
export function areaSignature(children: readonly Child[]): string {
  return children.map(({ id, doc }) => `${id}:${doc.noteId ?? "-"}`).join(",");
}

export type AreaGate =
  | { readonly kind: "proceed"; readonly review: AreaReview | undefined }
  | { readonly kind: "wait" };

export type AreaReviewDeps = {
  readonly view: RollUpView;
  readonly read: DocumentReader;
  readonly context: Context;
  readonly noteText: (row: ThreadDoc) => Promise<string>;
  readonly reviewer: ReviewArea | undefined;
  readonly judge: ReopenChildHandler;
  readonly api: JudgeApi;
  /** Stores the record on the sub-head's `ThreadDoc.areaReview`. */
  readonly record: (review: AreaReview) => Promise<void>;
  readonly run: GitRun;
  readonly now: () => number;
};

/** A Build child's diff for the reviewer: its launch start to its recorded head. */
async function childDiff(row: ThreadDoc, run: GitRun): Promise<string> {
  const build = row.build;
  if (build === undefined) return "(no build record)";
  const range = build.headSha === undefined ? [build.startSha] : [build.startSha, build.headSha];
  const diff = await run(build.worktree, ["diff", "--no-color", ...range, "--"]);
  return diff.kind === "ok"
    ? cutDiff(diff.stdout, AREA_LINES_PER_FILE, AREA_LINES_PER_CHILD)
    : "(the diff could not be read)";
}

/**
 * Whether sub-head `threadId` may roll up now, after its area review. Runs the review when the
 * area needs one and its signature has none yet.
 */
export async function areaReviewGate(deps: AreaReviewDeps, threadId: string): Promise<AreaGate> {
  const row = deps.view.thread(threadId)?.doc;
  if (row === undefined) return { kind: "proceed", review: undefined };
  const children = reviewedChildren(deps.view, threadId);
  const builds = children.filter(({ doc }) => doc.mode === "build").length;
  const asked =
    builds < AREA_REVIEW_MIN_BUILDS &&
    (await planBranchOf(deps.read, { threadId, thread: row }, deps.context))?.review === true;
  if (builds < AREA_REVIEW_MIN_BUILDS && !asked) return { kind: "proceed", review: undefined };

  const signature = areaSignature(children);
  const stored = row.areaReview;
  if (stored?.signature === signature) {
    return stored.verdict === "reopen" ? { kind: "wait" } : { kind: "proceed", review: stored };
  }
  if (deps.reviewer === undefined) return { kind: "proceed", review: undefined };

  const settle = async (verdict: AreaReview["verdict"], feedback: string): Promise<AreaGate> => {
    const review: AreaReview = { signature, verdict, feedback, at: deps.now() };
    await deps.record(review);
    return verdict === "reopen" ? { kind: "wait" } : { kind: "proceed", review };
  };

  let verdict: AreaVerdict;
  try {
    verdict = await deps.reviewer({
      threadId,
      title: row.title,
      brief: row.brief ?? "",
      children: await Promise.all(
        children.map(async ({ id, doc }) => ({
          id,
          title: doc.title,
          build: doc.mode === "build",
          note: await deps.noteText(doc),
          diff: doc.mode === "build" ? await childDiff(doc, deps.run) : "",
        })),
      ),
    });
  } catch (err: unknown) {
    return settle("error", err instanceof Error ? err.message : String(err));
  }
  if (verdict.verdict === "approve") return settle("approve", "");

  // Replay-safe call ids: one per signature and reopen, so a retried review reopens nothing twice.
  const key = createHash("sha256").update(signature).digest("hex").slice(0, 12);
  const reopened: string[] = [];
  const refused: string[] = [];
  for (const [index, item] of verdict.reopen.entries()) {
    const child = children[item.child - 1];
    if (child === undefined) continue;
    const result = await deps.judge({
      threadId,
      childId: child.id,
      tag: item.tag,
      feedback: item.feedback,
      callId: `area:${key}:${index}`,
      api: deps.api,
    });
    if (result.ok) reopened.push(`${result.title}: ${item.feedback}`);
    else refused.push(`${child.doc.title}: ${result.message}`);
  }
  return reopened.length > 0
    ? settle("reopen", reopened.join("\n"))
    : settle("error", `The reviewer named no node it could reopen.\n${refused.join("\n")}`);
}
