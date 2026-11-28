/**
 * Tree workflow U5: regression checks for Done nodes.
 *
 * `checkScope` reruns the union of the scope's Done nodes' `accept` commands once at the tree tip,
 * in the tree's check worktree. On a failure it bisects the failing command over the tree's
 * landings since the last passing run (`bisect.ts`):
 * - a named landing: its node owns the failure and is woken with the command and its first lines;
 * - otherwise: the lowest common parent of the suspect nodes is woken to decide.
 *
 * Waking goes through `wake` (reopen a Done node, then the auto-start pass delivers the message).
 */
import type { GateFailure } from "@pi-canopy/shared/gate/gate";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { GateRun } from "@/features/checks/gate";
import type { CommitSha } from "@/lib/git/commit-sha";
import { type Landing, bisectLandings, lowestCommonParent } from "./bisect";

/** Request-id prefix of a regression message (tree metrics can read it). */
export const REGRESSION_REQUEST_PREFIX = "regression:";

/** How many lines of the failing command's output the woken node gets. */
const HEAD_LINES = 20;

export type ScopeThread = { readonly id: string; readonly doc: ThreadDoc };

/** What to check: an area that just finished, or the whole tree. */
export type RegressionScope =
  | { readonly kind: "area"; readonly areaId: string }
  | { readonly kind: "tree" };

export type RegressionOutcome =
  | { readonly kind: "nothing" }
  | { readonly kind: "pass" }
  /** The environment, not the code, failed (a missing module, a refused install): wake nobody. */
  | { readonly kind: "env" }
  | { readonly kind: "woke"; readonly threadId: string; readonly owner: boolean };

export type RegressionDeps = {
  /** A Done node's plan `accept` commands. */
  readonly acceptOf: (thread: ScopeThread) => Promise<readonly string[]>;
  /** Runs commands at a commit in the tree's check worktree. */
  readonly run: (input: {
    readonly commit: string;
    readonly accept: readonly string[];
  }) => Promise<GateRun>;
  /** Reopens `threadId` if Done and has the auto-start pass send it `text`. */
  readonly wake: (input: {
    readonly threadId: string;
    readonly requestId: string;
    readonly text: string;
  }) => Promise<void>;
};

/** A Build node that finished and landed on the tree branch. */
export function landedNode(doc: ThreadDoc): boolean {
  return (
    doc.kind !== "head" &&
    doc.lifecycle === "completed" &&
    doc.build !== undefined &&
    !doc.archived &&
    doc.landing?.sha !== undefined &&
    !doc.landing.toParent
  );
}

/** `threads` inside `areaId`'s subtree (not the area itself). */
export function inArea(threads: readonly ScopeThread[], areaId: string): ScopeThread[] {
  const parent = new Map(threads.map((thread) => [thread.id, thread.doc.parentId]));
  const under = (id: string): boolean => {
    const seen = new Set<string>();
    let at = parent.get(id);
    while (at != null && !seen.has(at)) {
      if (at === areaId) return true;
      seen.add(at);
      at = parent.get(at);
    }
    return false;
  };
  return threads.filter((thread) => under(thread.id));
}

/** The tree's landings, oldest first, after the last passing run's time. */
export function landingsSince(threads: readonly ScopeThread[], after: number): Landing[] {
  return threads
    .filter((thread) => landedNode(thread.doc) && (thread.doc.landing?.at ?? 0) > after)
    .toSorted((a, b) => (a.doc.landing?.at ?? 0) - (b.doc.landing?.at ?? 0))
    .flatMap((thread) => {
      const sha = thread.doc.landing?.sha;
      return sha === undefined ? [] : [{ nodeId: thread.id, sha }];
    });
}

export function regressionText(input: {
  readonly failure: GateFailure;
  readonly landing: Landing | undefined;
  readonly suspects: readonly string[];
}): string {
  const head = input.failure.head.split("\n").slice(0, HEAD_LINES).join("\n").trim();
  const lead =
    input.landing === undefined
      ? `[Regression: \`${input.failure.command}\` fails on the tree branch, and no single landing broke it]`
      : `[Regression: \`${input.failure.command}\` fails since your landing ${input.landing.sha.slice(0, 7)}]`;
  const ask =
    input.landing === undefined
      ? `It may be flaky, or two changes break it only together. Suspects: ${input.suspects.join(", ") || "none"}. Decide who fixes it.`
      : "Call tree_sync, fix it, then call finish.";
  return [lead, "", "```", head === "" ? "(no output)" : head, "```", "", ask].join("\n");
}

export async function checkScope(input: {
  readonly scope: RegressionScope;
  /** The tree's live threads, root included. */
  readonly threads: readonly ScopeThread[];
  readonly rootId: string;
  readonly tip: CommitSha;
  /** When the last passing run of this tree happened; 0 when none is known. */
  readonly lastPassAt: number;
  readonly deps: RegressionDeps;
}): Promise<RegressionOutcome> {
  const { scope, threads, deps } = input;
  const inScope = scope.kind === "area" ? inArea(threads, scope.areaId) : threads;
  const nodes = inScope.filter((thread) => landedNode(thread.doc));
  const accept = [...new Set((await Promise.all(nodes.map(deps.acceptOf))).flat())];
  if (accept.length === 0) return { kind: "nothing" };
  const run = await deps.run({ commit: input.tip, accept });
  const [failure] = run.failed;
  if (run.result === "env") return { kind: "env" };
  if (run.result === "pass" || run.result === "none" || failure === undefined) {
    return { kind: "pass" };
  }
  const landings = landingsSince(threads, input.lastPassAt);
  const found = await bisectLandings({
    landings,
    fails: async (sha) =>
      (await deps.run({ commit: sha, accept: [failure.command] })).result !== "pass",
  });
  const suspects =
    landings.length > 0 ? landings.map(({ nodeId }) => nodeId) : nodes.map(({ id }) => id);
  const parentOf = (id: string) => threads.find((thread) => thread.id === id)?.doc.parentId;
  const owner =
    found.kind === "landing"
      ? found.landing.nodeId
      : (lowestCommonParent(suspects, parentOf) ?? input.rootId);
  const text = regressionText({
    failure,
    landing: found.kind === "landing" ? found.landing : undefined,
    suspects: suspects.map((id) => threads.find((thread) => thread.id === id)?.doc.title ?? id),
  });
  await deps.wake({
    threadId: owner,
    requestId: `${REGRESSION_REQUEST_PREFIX}${owner}:${input.tip}`,
    text,
  });
  return { kind: "woke", threadId: owner, owner: found.kind === "landing" };
}
