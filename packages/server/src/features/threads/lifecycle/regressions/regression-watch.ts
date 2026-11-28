/**
 * Tree workflow U5: when regression checks run, and what they write.
 *
 * After every projection change (and once at boot), each live feature tree is checked for due
 * scopes (`dueScopes`):
 * - an area: a HEAD-led sub-head that is Done, whose landings changed since its last check;
 * - the tree: the root reported tree done (`featureDone`), with landings since its last check;
 * - the tree again after tree upkeep merged base into the tree branch (`queueTree`).
 *
 * A check (`checkScope`) runs in the tree's check worktree at the tree tip. Its result lands on
 * the scope's row as `regressionCheck`, so a restart does not rerun it. A failure's owner gets a
 * reopen (when Done) and its message as `rebaseMessage`, which the auto-start pass delivers.
 * The check worktree is removed after the tree-done check.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import type { TreeCheck } from "@/features/checks/tree-check";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import { type LandingTarget, branchTip } from "@/features/feature-roots/merge/landing";
import { isCommitSha } from "@/lib/git/commit-sha";
import { ThreadDocs } from "../../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../../views/projection";
import { closedTreeOf } from "../../views/views";
import { doneWaiters, reopenInTx } from "../lifecycle";
import {
  type RegressionScope,
  type ScopeThread,
  checkScope,
  inArea,
  landingsSince,
} from "./regression-check";

export type DueScope = {
  /** The row the result is stored on: the area sub-head, or the root. */
  readonly rowId: string;
  readonly scope: RegressionScope;
  readonly key: string;
};

function landingKey(threads: readonly ScopeThread[]): string {
  return landingsSince(threads, -1)
    .map(({ sha }) => sha)
    .join(",");
}

/** A tree's due scopes, areas first, from its live threads (root included). */
export function dueScopes(rootId: string, threads: readonly ScopeThread[]): DueScope[] {
  const due: DueScope[] = [];
  const root = threads.find(({ id }) => id === rootId);
  // FR-L2's sub-head (`isHeadLedSubHead`): a Discuss fork under a HEAD-led feature root.
  const headLed = root !== undefined && isHeadLed(root.doc);
  for (const area of threads) {
    const { doc } = area;
    const subHead = headLed && doc.kind === "fork" && doc.mode === "discuss";
    if (!subHead || doc.lifecycle !== "completed" || doc.archived) continue;
    const key = landingKey(inArea(threads, area.id));
    if (key === "" || doc.regressionCheck?.key === key) continue;
    due.push({ rowId: area.id, scope: { kind: "area", areaId: area.id }, key });
  }
  const landed = landingKey(threads);
  const key = `tree:${landed}`;
  if (
    root?.doc.featureDone !== undefined &&
    landed !== "" &&
    root.doc.regressionCheck?.key !== key
  ) {
    due.push({ rowId: rootId, scope: { kind: "tree" }, key });
  }
  return due;
}

/** When the tree's latest passing check ran; 0 when none did. */
export function lastPassAt(threads: readonly ScopeThread[]): number {
  let at = 0;
  for (const { doc } of threads) {
    const check = doc.regressionCheck;
    if (check?.result === "pass" && check.at > at) at = check.at;
  }
  return at;
}

function resultOf(kind: "woke" | "pass" | "nothing"): "pass" | "fail" | "none" {
  switch (kind) {
    case "woke":
      return "fail";
    case "pass":
      return "pass";
    case "nothing":
      return "none";
  }
}

export type RegressionWatch = {
  /** Tree upkeep merged base into the tree branch: check the whole tree again. */
  queueTree(rootId: string): void;
  stop(): void;
  settled(): Promise<void>;
};

export function watchRegressions(input: {
  readonly harness: Pick<Harness, "commit">;
  readonly projection: Pick<
    ThreadProjection,
    "threads" | "thread" | "forkGroup" | "subscribe" | "ready"
  >;
  readonly treeCheck: Pick<TreeCheck, "run" | "remove">;
  readonly acceptOf: (thread: ScopeThread) => Promise<readonly string[]>;
  readonly log: Logger;
  readonly context: Context;
  readonly tipOf?: (target: LandingTarget) => ReturnType<typeof branchTip>;
  readonly now?: () => number;
}): RegressionWatch {
  const { harness, projection, treeCheck, log, context } = input;
  const tipOf = input.tipOf ?? ((target: LandingTarget) => branchTip(target));
  const now = input.now ?? Date.now;
  const known = (id: string) => projection.thread(id);
  /** Trees tree upkeep asked to check again, with the tip it merged base into. */
  const forced = new Set<string>();
  let stopped = false;
  let passQueued = false;
  let pass: Promise<void> = Promise.resolve();

  function treeThreads(rootId: string): ProjectedThread[] {
    return projection
      .threads()
      .filter(
        (thread) => (thread.id === rootId || thread.doc.rootId === rootId) && !thread.doc.archived,
      );
  }

  async function record(rowId: string, key: string, result: "pass" | "fail" | "none") {
    const thread = projection.thread(rowId);
    if (thread === undefined) return;
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, rowId, thread.doc);
      row.regressionCheck = { key, result, at: now() };
    }, context);
  }

  async function wake(target: { threadId: string; requestId: string; text: string }) {
    const thread = projection.thread(target.threadId);
    if (thread === undefined) return;
    const { forkGroupId } = thread.doc;
    const located = forkGroupId === null ? undefined : projection.forkGroup(forkGroupId);
    const parent = located === undefined ? undefined : projection.thread(located.parentId);
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, target.threadId, thread.doc);
      if (row.rebaseMessage?.requestId === target.requestId) return;
      if (row.lifecycle === "completed") {
        if (parent === undefined) return;
        const outcome = await reopenInTx(tx, {
          threadId: target.threadId,
          requestId: target.requestId,
          parentId: parent.conversationId,
          parentThreadId: parent.id,
          known,
          waiters: doneWaiters(projection.threads(), target.threadId),
        });
        if (outcome.kind === "conflict") {
          log.warn(
            { threadId: target.threadId, message: outcome.message },
            "regression reopen refused",
          );
          return;
        }
      }
      row.rebaseMessage = { requestId: target.requestId, text: target.text };
    }, context);
  }

  async function checkTree(root: ProjectedThread): Promise<void> {
    const doc = root.doc;
    if (!isFeatureRoot(doc) || doc.repo === undefined) return;
    const threads = treeThreads(root.id);
    const due = dueScopes(root.id, threads);
    const force = forced.delete(root.id);
    if (due.length === 0 && !force) return;
    const target = { repoPath: doc.repo.path, branch: doc.featureBranch };
    const tip = await tipOf(target);
    if (tip === undefined) return;
    if (force && !due.some(({ scope }) => scope.kind === "tree")) {
      due.push({ rowId: root.id, scope: { kind: "tree" }, key: `base:${tip}` });
    }
    for (const { rowId, scope, key } of due) {
      if (stopped) return;
      const outcome = await checkScope({
        scope,
        threads: treeThreads(root.id),
        rootId: root.id,
        tip,
        lastPassAt: lastPassAt(treeThreads(root.id)),
        deps: {
          acceptOf: input.acceptOf,
          run: async ({ commit, accept }) =>
            isCommitSha(commit)
              ? treeCheck.run({
                  repoPath: target.repoPath,
                  rootId: root.id,
                  commit,
                  accept,
                  context,
                })
              : { result: "none", failed: [], passed: [] },
          wake,
        },
      });
      await record(rowId, key, resultOf(outcome.kind));
      if (outcome.kind === "woke") {
        log.info(
          { rootId: root.id, scope: scope.kind, owner: outcome.threadId },
          "regression woke a node",
        );
      }
      if (scope.kind === "tree" && doc.featureDone !== undefined) {
        await treeCheck.remove({ repoPath: target.repoPath, rootId: root.id }, context);
      }
    }
  }

  async function check(): Promise<void> {
    for (const thread of projection.threads()) {
      if (stopped) return;
      if (!isFeatureRoot(thread.doc) || thread.doc.archived) continue;
      if (closedTreeOf(projection, thread) !== undefined) continue;
      try {
        await checkTree(thread);
      } catch (err: unknown) {
        log.error({ err, rootId: thread.id }, "regression check failed");
      }
    }
  }

  /** One pass at a time; changes during a pass queue one more pass, not one per change. */
  function schedule(): void {
    if (stopped || passQueued) return;
    passQueued = true;
    pass = pass.then(async () => {
      passQueued = false;
      await projection.ready();
      await check();
    });
  }

  const unsubscribe = projection.subscribe(() => schedule());
  schedule();
  return {
    queueTree(rootId) {
      forced.add(rootId);
      schedule();
    },
    stop() {
      stopped = true;
      unsubscribe();
    },
    settled: () => pass,
  };
}
