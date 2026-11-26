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
};

/** One broken rule. `path` starts at the branch index, as zod issue paths do. */
export type StructureIssue = { readonly path: (string | number)[]; readonly message: string };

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
        path: [i, "owns"],
        message: `build node ${name(branch.key)} must list the paths it owns`,
      });
    }
    if (branch.mode === "discuss" && branch.owns !== undefined && branch.owns.length > 0) {
      issues.push({
        path: [i, "owns"],
        message: `discuss node ${name(branch.key)} owns no paths; only build nodes change code`,
      });
    }

    // ---- FR-P1 parents, FR-S2 depth ----
    const above = parentStanding(branch.parent ?? { kind: "head" }, standings, thread);
    if (above === undefined) return;
    if (above.head && branch.mode === "build") buildUnderHead += 1;
    const chainAbove = above.mode === "build" ? above.buildChain : 0;
    const standing: ParentStanding = {
      mode: branch.mode,
      head: false,
      depth: above.depth + 1,
      buildChain: branch.mode === "build" ? chainAbove + 1 : 0,
      label: `${branch.mode} node ${name(branch.key)}`,
    };
    standings.set(branch.key, standing);
    if (branch.mode === "discuss" && above.mode === "build") {
      issues.push({
        path: [i, "parent"],
        message: `discuss node ${name(branch.key)} sits under ${above.label}; a build node's children are build nodes that start when it is done`,
      });
    } else if (branch.mode === "discuss" && standing.depth > MAX_DISCUSS_DEPTH) {
      issues.push({
        path: [i, "parent"],
        message: `discuss node ${name(branch.key)} sits under ${above.label}; discuss sub-heads sit directly under the HEAD`,
      });
    }
    if (standing.buildChain > MAX_BUILD_CHAIN) {
      issues.push({
        path: [i, "parent"],
        message: `${name(branch.key)} is build node ${standing.buildChain} in a row under ${above.label}; a chain of build nodes is at most ${MAX_BUILD_CHAIN} long, so merge serial steps into one node`,
      });
    }
  });

  // ---- FR-S1: group many Build nodes under sub-heads ----
  if (buildUnderHead > MAX_BUILD_NODES_UNDER_HEAD) {
    issues.push({
      path: [],
      message: `${buildUnderHead} build nodes sit directly under the HEAD; group them under discuss sub-heads (at most ${MAX_BUILD_NODES_UNDER_HEAD} under the HEAD)`,
    });
  }

  // ---- FR-P3: parallel Build nodes own disjoint paths ----
  const reach = dependencyReach(branches);
  const nested = ancestry(branches);
  const connected = (a: string, b: string) => nested(a, b) || reach(a, b);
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
        path: [b.i, "owns"],
        message: `${name(a.branch.key)} and ${name(b.branch.key)} run in parallel but both own ${shared.join(", ")}; nest one under the other or split the paths`,
      });
    }
  }
  return issues;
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

/** Whether one branch is an ancestor of the other through `branch` parents (FR-P3). */
function ancestry(branches: readonly StructureBranch[]): (a: string, b: string) => boolean {
  const parentOf = new Map<string, string>();
  for (const branch of branches) {
    if (branch.parent?.kind === "branch") parentOf.set(branch.key, branch.parent.key);
  }
  const above = (key: string, ancestor: string): boolean => {
    const seen = new Set<string>();
    for (let at = parentOf.get(key); at !== undefined; at = parentOf.get(at)) {
      if (at === ancestor) return true;
      if (seen.has(at)) return false;
      seen.add(at);
    }
    return false;
  };
  return (a, b) => above(a, b) || above(b, a);
}

/** Whether a `dependsOn` path joins two branches, in either direction (FR-P3, stored plans). */
function dependencyReach(branches: readonly StructureBranch[]): (a: string, b: string) => boolean {
  const edges = new Map(
    branches.map((branch) => [
      branch.key,
      branch.dependsOn.flatMap((dep) => (dep.kind === "branch" ? [dep.key] : [])),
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

/** Adds every structure issue to a zod refinement (the shared plan schemas). */
export function checkPlanStructure(
  branches: readonly StructureBranch[],
  ctx: z.RefinementCtx,
): void {
  for (const issue of planStructureIssues(branches)) {
    ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  }
}
