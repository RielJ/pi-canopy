/** The agents of a proposed split while the user reviews them (SP-1). */
import type { SplitAgent } from "@pi-canopy/shared/cards/split";

export type DraftAgent = Omit<SplitAgent, "dependsOn"> & {
  /** Its index in the proposal. Stays the same when others are removed. */
  readonly key: number;
  /** The keys of the agents it waits for. */
  readonly waitsFor: readonly number[];
};

export type SplitDraft = readonly DraftAgent[];

export function draftOf(agents: readonly SplitAgent[]): SplitDraft {
  return agents.map(({ dependsOn, ...agent }, key) => ({
    ...agent,
    key,
    waitsFor: dependsOn ?? [],
  }));
}

/** The agents as the answer carries them: what each waits for is an index in this list again. */
export function agentsOf(draft: SplitDraft): SplitAgent[] {
  const indexOf = new Map(draft.map(({ key }, index) => [key, index]));
  return draft.map(({ key: _key, waitsFor, ...agent }) => {
    const dependsOn = waitsFor.flatMap((key) => indexOf.get(key) ?? []);
    return dependsOn.length === 0 ? agent : { ...agent, dependsOn };
  });
}

/** The agents that wait for this one, directly or through another agent. */
export function waitingOn(draft: SplitDraft, key: number): SplitDraft {
  const found = new Set([key]);
  let size = 0;
  while (size !== found.size) {
    size = found.size;
    for (const agent of draft) {
      if (agent.waitsFor.some((need) => found.has(need))) found.add(agent.key);
    }
  }
  found.delete(key);
  return draft.filter((agent) => found.has(agent.key));
}

/** Drops these agents. The ones left no longer wait for them. */
export function without(draft: SplitDraft, keys: readonly number[]): SplitDraft {
  return draft
    .filter(({ key }) => !keys.includes(key))
    .map((agent) => ({
      ...agent,
      waitsFor: agent.waitsFor.filter((need) => !keys.includes(need)),
    }));
}

/** The titles of everything an agent waits for. */
export function waitTitles(draft: SplitDraft, agent: DraftAgent): readonly string[] {
  return [
    ...draft.filter(({ key }) => agent.waitsFor.includes(key)).map(({ title }) => title),
    ...(agent.dependsOnTitles ?? []),
  ];
}
