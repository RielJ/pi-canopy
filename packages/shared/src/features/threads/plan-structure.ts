import { z } from "zod";

/**
 * Plan structure rules (thread-structure spec §4.1, §4.2): who may be a parent, how deep a plan
 * goes, how many Build nodes sit directly under the HEAD, and which paths each Build node owns.
 * Order comes from nesting (FR-P1): a Discuss node's children start at once, a Build node's
 * children start when it is Done. Pure. The shared plan schemas run them on every new or edited
 * plan (`NewPlanBranchesSchema`, `PlanBranchesInputSchema`); stored plans parse without them, so
 * plans written before these rules still load. The server adds what only it knows: a `thread`
 * parent's mode, depth and Build chain.
 */

/** FR-S2: Discuss nodes sit directly under the HEAD (HEAD → sub-head), never deeper. */
export const MAX_DISCUSS_DEPTH = 1;

/** FR-S2: longest chain of Build nodes, each the child of the one before. */
export const MAX_BUILD_CHAIN = 3;

/** FR-S1: most Build nodes directly under the HEAD before the plan must group them. */
export const MAX_BUILD_NODES_UNDER_HEAD = 5;

/**
 * Tree workflow K3: most children of one node in a plan. The HEAD keeps its own rule
 * (`MAX_BUILD_NODES_UNDER_HEAD`), because grouping is how a plan gets under it.
 */
export const MAX_CHILDREN = 4;

/** K3: a Discuss sub-head with children groups at least this many nodes. */
export const MIN_SUB_HEAD_CHILDREN = 2;

const GLOB_CHARACTERS = /[*?[\]{}!]/;

/**
 * FR-P4: one `owns` entry, normalized: no leading `./`, no trailing `/`, no empty or `.` segments.
 * A leading `/` (an absolute path), a `..` segment or a glob character is rejected (§8).
 */
export const OwnedPathSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((raw, ctx) => {
    if (raw.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(raw)) {
      ctx.addIssue({ code: "custom", message: `"${raw}" is absolute; use a repository path` });
    }
    if (GLOB_CHARACTERS.test(raw)) {
      ctx.addIssue({ code: "custom", message: `"${raw}" has a glob character; use a path prefix` });
    }
    if (raw.split(/[\\/]/).includes("..")) {
      ctx.addIssue({ code: "custom", message: `"${raw}" leaves its directory with ..` });
    }
  })
  .transform(normalizeOwnedPath)
  .pipe(z.string().min(1, { message: "an owned path names a file or directory" }));

/** FR-P4: the path's segments joined by `/`, without `.` and empty segments. */
export function normalizeOwnedPath(path: string): string {
  return path
    .trim()
    .split(/[\\/]/)
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

/**
 * A node's whole `owns`: its plan branch's paths, then the ones its parent granted after Launch
 * (`ThreadDoc.ownsGranted`). Normalized, first occurrence kept.
 */
export function ownsWithGranted(input: {
  readonly planned: readonly string[] | undefined;
  readonly granted: readonly string[] | undefined;
}): string[] {
  const all = [...(input.planned ?? []), ...(input.granted ?? [])]
    .map(normalizeOwnedPath)
    .filter((path) => path !== "");
  return [...new Set(all)];
}

/** FR-P3: `a` equals `b`, or one is a path-segment prefix of the other (`a/b` ⊃ `a/b/c`). */
export function ownedPathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** The parts of a plan branch the structure rules read. */
export type StructureBranch = {
  readonly key: string;
  /** Names the node in errors; the key when absent. */
  readonly title?: string | undefined;
  readonly mode: "discuss" | "build";
  readonly parent?:
    | { readonly kind: "head" }
    | { readonly kind: "thread"; readonly threadId: string }
    | { readonly kind: "branch"; readonly key: string }
    | undefined;
  readonly dependsOn: readonly (
    | { readonly kind: "branch"; readonly key: string }
    | { readonly kind: "thread"; readonly threadId: string }
  )[];
  readonly owns?: readonly string[] | undefined;
  /** K3. Absent on plans stored before it. */
  readonly accept?: readonly string[] | undefined;
  readonly acceptManual?: readonly unknown[] | undefined;
  readonly review?: boolean | undefined;
};

/** A live thread a branch names as its parent, as the server sees it. */
export type StructureThread = {
  /** True for the feature root's HEAD: it may parent any node. */
  readonly head: boolean;
  readonly mode: "discuss" | "build";
  /** Distance from the HEAD (the HEAD is 0). */
  readonly depth: number;
  /** Build nodes in a row ending at this thread, itself included; 0 for a Discuss thread. */
  readonly buildChain: number;
  /** Names the thread in errors. */
  readonly title: string;
};

/** How a parent stands for the rules: its mode, depth and Build chain. */
type ParentStanding = {
  readonly mode: "discuss" | "build";
  readonly head: boolean;
  readonly depth: number;
  readonly buildChain: number;
  /** Names the parent in errors: `build node "API"`, `discuss thread "Area"`, `the HEAD`. */
  readonly label: string;
  /** A discuss node of this plan under a build node: it waits for that build (FR-P1). */
  readonly waits?: boolean;
};

/**
 * Whether a broken rule stops the plan. An `error` plan cannot launch as written, so the model
 * gets it back. A `warning` breaks a policy the tree still builds without: the plan is written,
 * and its card asks the user to launch anyway or replan (`planWarnings`).
 */
export type IssueSeverity = "error" | "warning";

/** One broken rule. `path` starts at the branch index, as zod issue paths do. */
export type StructureIssue = {
  readonly path: (string | number)[];
  readonly message: string;
  readonly severity: IssueSeverity;
};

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
 * Whether `branch` waits for a node besides its parent. Naming only its parent in `dependsOn`
 * changes nothing: it waits for its parent anyway.
 */
function waitsBeyondParent(branch: StructureBranch): boolean {
  const parentKey = branch.parent?.kind === "branch" ? branch.parent.key : undefined;
  return branch.dependsOn.some((dep) => dep.kind !== "branch" || dep.key !== parentKey);
}

/**
 * K3, for U6: strict linear chains in the plan, each as its keys from the top. A chain is two or
 * more nodes where each is the only child of the one before. U6 runs a chain in one conversation.
 * A node that waits for a node besides its parent (fan-in) starts no chain and joins none.
 */
export function planChains(branches: readonly StructureBranch[]): string[][] {
  const children = new Map<string, string[]>();
  const waits = new Set(branches.filter(waitsBeyondParent).map((branch) => branch.key));
  for (const branch of branches) {
    if (branch.parent?.kind !== "branch") continue;
    const list = children.get(branch.parent.key) ?? [];
    list.push(branch.key);
    children.set(branch.parent.key, list);
  }
  const onlyChild = (key: string): string | undefined => {
    const list = children.get(key);
    const only = list?.length === 1 ? list[0] : undefined;
    return only === undefined || waits.has(only) ? undefined : only;
  };
  const parentOf = new Map(
    branches.flatMap((branch) =>
      branch.parent?.kind === "branch" ? [[branch.key, branch.parent.key] as const] : [],
    ),
  );
  const chains: string[][] = [];
  for (const branch of branches) {
    // A chain starts at a node that is not itself the only child of its parent.
    const parent = parentOf.get(branch.key);
    if (parent !== undefined && onlyChild(parent) === branch.key) continue;
    if (waits.has(branch.key)) continue;
    const chain = [branch.key];
    for (let next = onlyChild(branch.key); next !== undefined; next = onlyChild(next)) {
      if (chain.includes(next)) break;
      chain.push(next);
    }
    if (chain.length > 1) chains.push(chain);
  }
  return chains;
}

/**
 * Tree workflow U6: the plan's chains of Build nodes that run as one chain, each as its keys from
 * the top. A {@link planChains} chain is split at its Discuss nodes; runs of 2 or more Build nodes
 * are kept.
 */
export function buildChains(branches: readonly StructureBranch[]): string[][] {
  const modeOf = new Map(branches.map((branch) => [branch.key, branch.mode]));
  const runs: string[][] = [];
  for (const chain of planChains(branches)) {
    let run: string[] = [];
    for (const key of chain) {
      if (modeOf.get(key) === "build") {
        run.push(key);
        continue;
      }
      if (run.length > 1) runs.push(run);
      run = [];
    }
    if (run.length > 1) runs.push(run);
  }
  return runs;
}

/** The overlapping pairs of two `owns` lists, as `a ~ b` (or one path when equal). */
function overlaps(a: readonly string[], b: readonly string[]): string[] {
  const found: string[] = [];
  for (const left of a.map(normalizeOwnedPath)) {
    for (const right of b.map(normalizeOwnedPath)) {
      if (!ownedPathsOverlap(left, right)) continue;
      found.push(left === right ? `"${left}"` : `"${left}" ~ "${right}"`);
    }
  }
  return found;
}

/**
 * How a branch's parent stands, or undefined when the rules cannot tell: a `branch` parent that is
 * not an earlier key (the plan schema reports that), or a `thread` parent without a lookup.
 */
function parentStanding(
  parent: NonNullable<StructureBranch["parent"]>,
  standings: ReadonlyMap<string, ParentStanding>,
  thread: ((threadId: string) => StructureThread | undefined) | undefined,
): ParentStanding | undefined {
  switch (parent.kind) {
    case "head":
      return { mode: "discuss", head: true, depth: 0, buildChain: 0, label: "the HEAD" };
    case "branch": {
      const known = standings.get(parent.key);
      return known;
    }
    case "thread": {
      const row = thread?.(parent.threadId);
      if (row === undefined) return undefined;
      if (row.head)
        return { mode: "discuss", head: true, depth: 0, buildChain: 0, label: "the HEAD" };
      return {
        mode: row.mode,
        head: false,
        depth: row.depth,
        buildChain: row.buildChain,
        label: `${row.mode} thread "${row.title}"`,
      };
    }
    default: {
      const exhaustive: never = parent;
      return exhaustive;
    }
  }
}

/**
 * Whether one branch always finishes before the other starts (FR-P3): a path of `dependsOn` and
 * `branch` parent links joins them, in either direction. A node starts after everything it
 * depends on is Done, and after its parent starts (a Discuss parent) or is Done (a Build parent),
 * so it also waits for whatever its parent waits for. Discuss nodes own no paths, so every Build
 * node such a path reaches is Done first. Example: 11 depends on 02, which is nested under 01
 * under 00, so 11 runs after 00.
 */
function runOrder(branches: readonly StructureBranch[]): (a: string, b: string) => boolean {
  const edges = new Map(
    branches.map((branch) => [
      branch.key,
      [
        ...branch.dependsOn.flatMap((dep) => (dep.kind === "branch" ? [dep.key] : [])),
        ...(branch.parent?.kind === "branch" ? [branch.parent.key] : []),
      ],
    ]),
  );
  const reach = new Map<string, Set<string>>();
  function from(key: string): Set<string> {
    const known = reach.get(key);
    if (known !== undefined) return known;
    const seen = new Set<string>();
    reach.set(key, seen);
    const stack = [...(edges.get(key) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop();
      if (next === undefined || seen.has(next)) continue;
      seen.add(next);
      stack.push(...(edges.get(next) ?? []));
    }
    return seen;
  }
  return (a, b) => from(a).has(b) || from(b).has(a);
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
