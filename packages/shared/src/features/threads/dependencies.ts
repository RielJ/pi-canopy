/**
 * Write-time checks for `dependsOn` (spec FR-11): a branch may depend only on siblings in its own
 * fork group, and the dependency graph must stay acyclic. Pure functions over plain data so the
 * server runs them inside the write and tests run them without a harness.
 */

/** One thread as the dependency checks see it: its id and `ThreadDoc.dependsOn`. */
export type DependencyNode = { readonly id: string; readonly dependsOn: readonly string[] };

/** Why a `dependsOn` list was rejected. */
export type DependsOnError =
  /** An id appears more than once, listed once each in first-repeat order. */
  | { readonly kind: "duplicate"; readonly ids: readonly string[] }
  /** Ids that are not branches of the same fork group, in list order. */
  | { readonly kind: "not_sibling"; readonly ids: readonly string[] }
  /** The ids along the cycle; the first id is repeated at the end (`a → b → a`). */
  | { readonly kind: "cycle"; readonly cycle: readonly string[] };

export type DependsOnCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: DependsOnError };

/**
 * The first dependency cycle among `nodes`, or null when there is none. Ids that are not nodes are
 * ignored. The path starts at the first node reached on the cycle and repeats it at the end; a
 * self-dependency is `[a, a]`. Nodes are visited in input order, then dependencies in list order.
 */
export function findDependencyCycle(nodes: readonly DependencyNode[]): string[] | null {
  const edges = new Map<string, readonly string[]>();
  for (const node of nodes) edges.set(node.id, node.dependsOn);
  // Absent: unvisited. "open": on the current path. "done": fully explored, no cycle through it.
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];

  function visit(id: string): string[] | null {
    const seen = state.get(id);
    if (seen === "done") return null;
    if (seen === "open") return [...path.slice(path.indexOf(id)), id];
    state.set(id, "open");
    path.push(id);
    for (const dep of edges.get(id) ?? []) {
      if (!edges.has(dep)) continue;
      const cycle = visit(dep);
      if (cycle !== null) return cycle;
    }
    path.pop();
    state.set(id, "done");
    return null;
  }

  for (const node of nodes) {
    const cycle = visit(node.id);
    if (cycle !== null) return cycle;
  }
  return null;
}

/**
 * Checks a new `dependsOn` list for `threadId` before it is written (FR-11).
 *
 * `siblings` are the branches of the thread's fork group with their stored `dependsOn`. The thread
 * itself may be among them (PATCH) or not yet (a new branch); either way its list is judged as
 * `dependsOn`, not as stored. Checks run in order: duplicates, then sibling restriction, then
 * cycles. A self-dependency is reported as the cycle `[threadId, threadId]`.
 */
export function validateDependsOn(input: {
  threadId: string;
  dependsOn: readonly string[];
  siblings: readonly DependencyNode[];
}): DependsOnCheck {
  const { threadId, dependsOn, siblings } = input;

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of dependsOn) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    return { ok: false, error: { kind: "duplicate", ids: [...duplicates] } };
  }

  const groupIds = new Set(siblings.map((s) => s.id));
  groupIds.add(threadId);
  const outside = dependsOn.filter((id) => !groupIds.has(id));
  if (outside.length > 0) return { ok: false, error: { kind: "not_sibling", ids: outside } };

  // The thread first, so any new cycle (which must pass through it) is reported from its id.
  const graph: DependencyNode[] = [
    { id: threadId, dependsOn },
    ...siblings.filter((s) => s.id !== threadId),
  ];
  const cycle = findDependencyCycle(graph);
  if (cycle !== null) return { ok: false, error: { kind: "cycle", cycle } };
  return { ok: true };
}

/** A user- and model-readable message for a rejected `dependsOn`. */
export function formatDependsOnError(error: DependsOnError): string {
  switch (error.kind) {
    case "duplicate":
      return `dependsOn lists a thread more than once: ${error.ids.join(", ")}`;
    case "not_sibling":
      return `dependsOn must name siblings in the same fork group; not siblings: ${error.ids.join(", ")}`;
    case "cycle":
      return `dependsOn would create a cycle: ${error.cycle.join(" → ")}`;
    default: {
      const exhaustive: never = error;
      return exhaustive;
    }
  }
}

/** Why `dependsOnTitles` could not be resolved to sibling ids. */
export type DependsOnTitlesError =
  /** No sibling has this title. */
  | { readonly kind: "unknown_title"; readonly titles: readonly string[] }
  /** More than one sibling has this title. */
  | { readonly kind: "ambiguous_title"; readonly titles: readonly string[] };

export type DependsOnTitlesResolution =
  | { readonly ok: true; readonly ids: readonly string[] }
  | { readonly ok: false; readonly error: DependsOnTitlesError };

/**
 * Maps `propose_threads` `dependsOnTitles` (FR-15) to sibling ids by exact title. `siblings` are
 * the branches of the open fork group, including the ones the same call creates. Unknown titles
 * are reported before ambiguous ones. Run `validateDependsOn` on the resulting ids.
 */
export function resolveDependsOnTitles(input: {
  titles: readonly string[];
  siblings: readonly { readonly id: string; readonly title: string }[];
}): DependsOnTitlesResolution {
  const byTitle = new Map<string, string[]>();
  for (const sibling of input.siblings) {
    const ids = byTitle.get(sibling.title);
    if (ids === undefined) byTitle.set(sibling.title, [sibling.id]);
    else ids.push(sibling.id);
  }
  const unknown: string[] = [];
  const ambiguous: string[] = [];
  const ids: string[] = [];
  for (const title of input.titles) {
    const matches = byTitle.get(title) ?? [];
    const [only, ...rest] = matches;
    if (only === undefined) unknown.push(title);
    else if (rest.length > 0) ambiguous.push(title);
    else ids.push(only);
  }
  if (unknown.length > 0) return { ok: false, error: { kind: "unknown_title", titles: unknown } };
  if (ambiguous.length > 0) {
    return { ok: false, error: { kind: "ambiguous_title", titles: ambiguous } };
  }
  return { ok: true, ids };
}
