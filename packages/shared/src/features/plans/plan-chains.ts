import { normalizeOwnedPath, ownedPathsOverlap } from "./owned-path";
import type { ParentStanding, StructureBranch, StructureThread } from "./structure";

/** Who waits for whom in a plan, its Build chains, and how a parent stands for the rules. */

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
export function overlaps(a: readonly string[], b: readonly string[]): string[] {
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
export function parentStanding(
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
export function runOrder(branches: readonly StructureBranch[]): (a: string, b: string) => boolean {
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
