/**
 * The Next rows (W11.2), built from the thread projection and the pending plans. Pure: the caller
 * passes the needs-you meta lines it loaded (they come from transcripts and the build conflicts).
 *
 * A row per live, unarchived thread that is `Needs you`, `Failed`, `Behind dep`, or `Ready`
 * without `autoStart`, plus one per pending plan whose thread is live and unarchived. Archive hides
 * a thread and its subtree (spec §3), so a thread under an archived ancestor gets no row.
 */
import type { ThreadProjection, ProjectedThread } from "@/features/threads/views/projection";
import { liveShortIds, shortIdOf } from "@/features/threads/views/short-ids";
import { byLastActivity, isArchivedInTree, isLive } from "@/features/threads/views/views";
import type { NextRow } from "@pi-canopy/shared/api/views";
import { sortNextRows } from "@pi-canopy/shared/api/views";
import type { Plan } from "@pi-canopy/shared/threads/plan";
import { threadAutoStart } from "@pi-canopy/shared/threads/thread-fields";

/** What `buildNextRows` reads from the projection. */
export type NextProjection = ThreadProjection;

/** What `buildNextRows` reads from the plan store. */
export type NextPlans = { all(): readonly Plan[] };

export type NextRowsOptions = {
  /** Only rows of threads in this root; every root when absent. */
  readonly rootId?: string;
  /** The needs-you meta line of a thread; "" when absent. */
  readonly needsYouMeta?: (threadId: string) => string | undefined;
};

/** The longest meta line taken from free text (a message or a brief). */
export const MAX_META_LENGTH = 200;

/** The first non-blank line of `text`, trimmed and capped at {@link MAX_META_LENGTH}. */
export function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.length > 0) ?? "";
  return line.length > MAX_META_LENGTH ? `${line.slice(0, MAX_META_LENGTH - 1)}…` : line;
}

function activityOf(thread: ProjectedThread) {
  return { id: thread.id, createdAt: thread.doc.createdAt, lastActivityAt: thread.lastActivityAt };
}

/**
 * The dependency that moved for a `Behind dep` thread. The projection does not hold the git
 * answer, so this picks the live build dependency whose recorded head differs from the thread's
 * start point and that was active last; else the first live dependency.
 */
function movedDependency(
  projection: NextProjection,
  thread: ProjectedThread,
): ProjectedThread | undefined {
  const deps = thread.doc.dependsOn
    .map((id) => projection.thread(id))
    .filter((dep): dep is ProjectedThread => dep !== undefined && isLive(dep));
  const start = thread.doc.build?.startSha;
  const moved = deps
    .filter((dep) => {
      const head = dep.doc.build?.headSha;
      return dep.doc.lifecycle !== "dropped" && head !== undefined && head !== start;
    })
    .toSorted((a, b) => byLastActivity(activityOf(a), activityOf(b)));
  return moved[0] ?? deps[0];
}

/** W11.2 rows for `options.rootId` (or every root), sorted with `sortNextRows`. */
export function buildNextRows(
  projection: NextProjection,
  plans: NextPlans,
  options: NextRowsOptions = {},
): NextRow[] {
  const short = liveShortIds(projection);
  const shown = (thread: ProjectedThread) =>
    isLive(thread) &&
    !isArchivedInTree(projection, thread) &&
    (options.rootId === undefined || thread.doc.rootId === options.rootId);
  const base = (thread: ProjectedThread, meta: string) => ({
    threadId: thread.id,
    shortId: shortIdOf(short, thread.id),
    rootId: thread.doc.rootId,
    title: thread.doc.title,
    lastActivityAt: thread.lastActivityAt,
    meta,
  });

  const rows: NextRow[] = [];
  for (const thread of projection.threads()) {
    if (!shown(thread)) continue;
    const status = projection.status(thread.id);
    switch (status?.kind) {
      case "needs_you":
        rows.push({ ...base(thread, options.needsYouMeta?.(thread.id) ?? ""), group: "needs-you" });
        break;
      case "failed":
        rows.push({ ...base(thread, firstLine(status.reason)), group: "failed" });
        break;
      case "behind_dep": {
        const dep = movedDependency(projection, thread);
        if (dep === undefined) break;
        rows.push({
          ...base(thread, dep.doc.title),
          group: "behind-dep",
          dependency: { id: dep.id, shortId: shortIdOf(short, dep.id), title: dep.doc.title },
        });
        break;
      }
      case "ready":
        if (threadAutoStart(thread.doc)) break;
        rows.push({ ...base(thread, firstLine(thread.doc.brief ?? "")), group: "ready" });
        break;
      default:
        break;
    }
  }

  for (const plan of plans.all()) {
    if (plan.state !== "pending") continue;
    const thread = projection.thread(plan.threadId);
    if (thread === undefined || !shown(thread)) continue;
    const branchCount = plan.branches.length;
    rows.push({
      ...base(thread, `Plan: ${branchCount} ${branchCount === 1 ? "branch" : "branches"}`),
      group: "plan",
      planId: plan.id,
      toolCallId: plan.toolCallId,
      branchCount,
    });
  }

  return sortNextRows(rows);
}
