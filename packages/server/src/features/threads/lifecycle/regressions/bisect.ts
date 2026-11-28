/**
 * Tree workflow U5: who owns a regression.
 *
 * `bisectLandings` reruns the failing command at landing commits, oldest first, and names the first
 * landing that fails. It binary-searches, so 8 landings cost about 4 runs, plus one rerun of the
 * landing it names: a second pass there means the failure is flaky, and nobody is named.
 *
 * When no single landing can be named (flaky, or the failure shows at no landing alone, e.g. it
 * came with a base merge), `lowestCommonParent` of the suspect nodes decides.
 */

export type Landing = {
  readonly nodeId: string;
  /** The landing commit on the tree branch. */
  readonly sha: string;
};

export type BisectResult =
  | { readonly kind: "landing"; readonly landing: Landing }
  | { readonly kind: "unclear" };

/**
 * The first of `landings` (oldest first) where `fails` holds, assuming a failure, once in, stays.
 * The commit before the first landing is taken to pass (the last passing run).
 */
export async function bisectLandings(input: {
  readonly landings: readonly Landing[];
  readonly fails: (sha: string) => Promise<boolean>;
}): Promise<BisectResult> {
  const { landings, fails } = input;
  const last = landings.at(-1);
  if (last === undefined || !(await fails(last.sha))) return { kind: "unclear" };
  // Invariant: landings[high] fails; every landing before `low` passes.
  let low = 0;
  let high = landings.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const probe = landings[middle];
    if (probe === undefined) break;
    if (await fails(probe.sha)) high = middle;
    else low = middle + 1;
  }
  const found = landings[high];
  if (found === undefined) return { kind: "unclear" };
  // One confirming rerun: a pass now means the command is flaky, not that this landing broke it.
  if (!(await fails(found.sha))) return { kind: "unclear" };
  return { kind: "landing", landing: found };
}

/**
 * The deepest thread that is an ancestor of (or is) every suspect, from each thread's parent.
 * Undefined when they share none.
 */
export function lowestCommonParent(
  suspects: readonly string[],
  parentOf: (id: string) => string | null | undefined,
): string | undefined {
  const chains = suspects.map((id) => {
    const chain: string[] = [];
    const seen = new Set<string>();
    let at: string | null | undefined = id;
    while (at != null && !seen.has(at)) {
      seen.add(at);
      chain.push(at);
      at = parentOf(at);
    }
    return chain;
  });
  const [first, ...rest] = chains;
  if (first === undefined) return undefined;
  const shared = rest.map((chain) => new Set(chain));
  return first.find((id) => shared.every((chain) => chain.has(id)));
}
