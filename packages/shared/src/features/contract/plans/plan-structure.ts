import type { z } from "zod";
import { overlaps, parentStanding, runOrder } from "./plan-chains";
import {
  MAX_BUILD_CHAIN,
  MAX_BUILD_NODES_UNDER_HEAD,
  MAX_CHILDREN,
  MAX_DISCUSS_DEPTH,
  MIN_SUB_HEAD_CHILDREN,
  type ParentStanding,
  type StructureBranch,
  type StructureIssue,
  type StructureThread,
} from "./structure";

/** The structure checks: every rule a plan breaks, and the errors a zod schema rejects. */

/**
 * Every structure rule a plan breaks, all at once (§7), so one revision can fix them all.
 * `thread` reads a `thread` parent; without it (shared schemas) those parents are not checked.
 */
export function planStructureIssues(
  branches: readonly StructureBranch[],
  thread?: (threadId: string) => StructureThread | undefined,
): StructureIssue[] {
  const issues: StructureIssue[] = [];
  const byKey = new Map(branches.map((branch) => [branch.key, branch]));
  const name = (key: string) => `"${byKey.get(key)?.title ?? key}"`;
  const standings = new Map<string, ParentStanding>();
  let buildUnderHead = 0;

  branches.forEach((branch, i) => {
    // ---- FR-P2: owns on Build nodes only ----
    if (branch.mode === "build" && (branch.owns === undefined || branch.owns.length === 0)) {
      issues.push({
        severity: "warning",
        path: [i, "owns"],
        message: `build node ${name(branch.key)} must list the paths it owns`,
      });
    }
    if (branch.mode === "discuss" && branch.owns !== undefined && branch.owns.length > 0) {
      issues.push({
        severity: "warning",
        path: [i, "owns"],
        message: `discuss node ${name(branch.key)} owns no paths; only build nodes change code`,
      });
    }
    issues.push(...acceptIssues(branch, i, name(branch.key)));

    // ---- FR-P1 parents, FR-S2 depth ----
    const above = parentStanding(branch.parent ?? { kind: "head" }, standings, thread);
    if (above === undefined) return;
    if (above.head && branch.mode === "build") buildUnderHead += 1;
    const chainAbove = above.mode === "build" ? above.buildChain : 0;
    const waits = branch.mode === "discuss" && above.mode === "build";
    const standing: ParentStanding = {
      mode: branch.mode,
      head: false,
      depth: above.depth + 1,
      buildChain: branch.mode === "build" ? chainAbove + 1 : 0,
      label: `${branch.mode} node ${name(branch.key)}`,
      waits,
    };
    standings.set(branch.key, standing);
    if (above.waits) {
      // Launch starts a discuss node's children at once, before the build it waits for is Done:
      // the plan cannot run as written, so this one is an error.
      issues.push({
        severity: "error",
        path: [i, "parent"],
        message: `${name(branch.key)} sits under ${above.label}, which waits for a build node; it proposes its own children once it starts`,
      });
    } else if (waits) {
      // FR-P1: a discuss node under a build node waits for it, at any depth: no sub-head rule.
    } else if (branch.mode === "discuss" && standing.depth > MAX_DISCUSS_DEPTH) {
      issues.push({
        severity: "warning",
        path: [i, "parent"],
        message: `discuss node ${name(branch.key)} sits under ${above.label}; discuss sub-heads sit directly under the HEAD`,
      });
    }
    if (standing.buildChain > MAX_BUILD_CHAIN) {
      issues.push({
        severity: "warning",
        path: [i, "parent"],
        message: `${name(branch.key)} is build node ${standing.buildChain} in a row under ${above.label}; a chain of build nodes is at most ${MAX_BUILD_CHAIN} long, so merge serial steps into one node`,
      });
    }
  });

  // ---- FR-S1: group many Build nodes under sub-heads ----
  if (buildUnderHead > MAX_BUILD_NODES_UNDER_HEAD) {
    issues.push({
      severity: "warning",
      path: [],
      message: `${buildUnderHead} build nodes sit directly under the HEAD; group them under discuss sub-heads (at most ${MAX_BUILD_NODES_UNDER_HEAD} under the HEAD)`,
    });
  }

  // ---- FR-P3: parallel Build nodes own disjoint paths ----
  const connected = runOrder(branches);
  const builds = branches
    .map((branch, i) => ({ branch, i }))
    .filter(({ branch }) => branch.mode === "build" && branch.owns !== undefined);
  for (let x = 0; x < builds.length; x += 1) {
    for (let y = x + 1; y < builds.length; y += 1) {
      const a = builds[x];
      const b = builds[y];
      if (a === undefined || b === undefined) continue;
      if (connected(a.branch.key, b.branch.key)) continue;
      const shared = overlaps(a.branch.owns ?? [], b.branch.owns ?? []);
      if (shared.length === 0) continue;
      issues.push({
        severity: "warning",
        path: [b.i, "owns"],
        message: `${name(a.branch.key)} and ${name(b.branch.key)} run in parallel but both own ${shared.join(", ")}; nest one under the other or split the paths`,
      });
    }
  }
  return issues;
}

const hasAcceptBar = (branch: StructureBranch): boolean =>
  (branch.accept?.length ?? 0) > 0 || (branch.acceptManual?.length ?? 0) > 0;

/**
 * K3: Discuss nodes carry no acceptance bar, and Build nodes no review. Whether a Build node has a
 * bar at all is `checkAcceptBars`, which only new plans run.
 */
function acceptIssues(branch: StructureBranch, i: number, title: string): StructureIssue[] {
  if (branch.mode === "build") {
    if (branch.review === undefined) return [];
    return [
      {
        severity: "warning",
        path: [i, "review"],
        message: `build node ${title} has review; its gate is accept, and review is for discuss nodes`,
      },
    ];
  }
  const hasAccept = (branch.accept?.length ?? 0) > 0;
  if (hasAcceptBar(branch))
    return [
      {
        severity: "warning",
        path: [i, hasAccept ? "accept" : "acceptManual"],
        message: `discuss node ${title} has an acceptance bar; only build nodes are gated (use review)`,
      },
    ];
  return [];
}

/** K3: no node parents more than `MAX_CHILDREN`, and a Discuss sub-head groups at least two. */
export function childCountIssues(branches: readonly StructureBranch[]): StructureIssue[] {
  const titles = new Map(branches.map((branch) => [branch.key, branch.title ?? branch.key]));
  const name = (key: string) => `"${titles.get(key) ?? key}"`;
  const children = new Map<string, number>();
  for (const branch of branches) {
    if (branch.parent?.kind !== "branch") continue;
    children.set(branch.parent.key, (children.get(branch.parent.key) ?? 0) + 1);
  }
  const issues: StructureIssue[] = [];
  branches.forEach((branch, i) => {
    const count = children.get(branch.key) ?? 0;
    if (count > MAX_CHILDREN)
      issues.push({
        severity: "warning",
        path: [i],
        message: `${name(branch.key)} has ${count} children; split it so each node has at most ${MAX_CHILDREN}`,
      });
    if (branch.mode === "discuss" && count > 0 && count < MIN_SUB_HEAD_CHILDREN)
      issues.push({
        severity: "warning",
        path: [i],
        message: `discuss node ${name(branch.key)} groups 1 node; put that node under the HEAD instead`,
      });
  });
  return issues;
}

/**
 * Tree workflow U7: a live thread parent may not pass `MAX_CHILDREN` once the plan's nodes join
 * the children it already has. `existing` counts a thread's live children. The issue sits on the
 * first new node under that parent.
 */
export function threadChildCountIssues(
  branches: readonly StructureBranch[],
  existing: (threadId: string) => number,
): StructureIssue[] {
  const added = new Map<string, { first: number; count: number }>();
  branches.forEach((branch, i) => {
    if (branch.parent?.kind !== "thread") return;
    const seen = added.get(branch.parent.threadId);
    added.set(branch.parent.threadId, { first: seen?.first ?? i, count: (seen?.count ?? 0) + 1 });
  });
  const issues: StructureIssue[] = [];
  for (const [threadId, { first, count }] of added) {
    const total = existing(threadId) + count;
    if (total <= MAX_CHILDREN) continue;
    issues.push({
      severity: "warning",
      path: [first, "parent"],
      message: `"${branches[first]?.title ?? branches[first]?.key ?? threadId}" gives its parent ${total} children; a node has at most ${MAX_CHILDREN}, so put the work under a sub-head or another node`,
    });
  }
  return issues;
}

/**
 * Adds every structure error to a zod refinement (the shared plan schemas). Warnings never reject
 * a plan: `planWarnings` lists them for the card.
 */
export function checkPlanStructure(
  branches: readonly StructureBranch[],
  ctx: z.RefinementCtx,
): void {
  for (const issue of planStructureIssues(branches)) {
    if (issue.severity !== "error") continue;
    ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  }
}

/**
 * K3: every Build node carries `accept` or `acceptManual`. Edit plan has no control for the bar,
 * so an edit keeps whatever the node had, and the gate reports `none` for a node without one (K4).
 */
export function missingAcceptBarIssues(branches: readonly StructureBranch[]): StructureIssue[] {
  const issues: StructureIssue[] = [];
  branches.forEach((branch, i) => {
    if (branch.mode !== "build" || hasAcceptBar(branch)) return;
    issues.push({
      severity: "warning",
      path: [i, "accept"],
      message: `build node "${branch.title ?? branch.key}" needs accept commands (or acceptManual for a bar no command can check)`,
    });
  });
  return issues;
}

/** What `planWarnings` reads about the live threads a plan's `thread` parents name. */
export type LiveParents = {
  /** A `thread` parent's mode, depth and Build chain. */
  readonly thread?: (threadId: string) => StructureThread | undefined;
  /** How many live children a thread has now. */
  readonly children?: (threadId: string) => number;
};

/**
 * The policy rules a plan breaks, each once: children per node, Build nodes under the HEAD, chain
 * length, sub-head depth and size, owned paths, and acceptance bars. None of them stops a plan.
 * The card lists them, and Launch needs the user to confirm each one (spec W12.6).
 */
export function planWarnings(
  branches: readonly StructureBranch[],
  live: LiveParents = {},
): string[] {
  const issues = [
    ...planStructureIssues(branches, live.thread),
    ...childCountIssues(branches),
    ...missingAcceptBarIssues(branches),
    ...(live.children === undefined ? [] : threadChildCountIssues(branches, live.children)),
  ];
  return [...new Set(issues.filter((issue) => issue.severity === "warning").map((i) => i.message))];
}
