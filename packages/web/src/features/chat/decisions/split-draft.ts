/** The agents of a proposed split while the user reviews them (SP-1). */
import type { SplitAgent } from "@pi-canopy/shared/cards/split";

export type DraftAgent = Omit<SplitAgent, "dependsOn"> & {
  /** Its index in the proposal. Stays the same when others are removed. */
  readonly key: number;
  /** What `after` and `needs` of the others call it, also once the user renamed it. */
  readonly proposedTitle: string;
  /** The keys of the agents it waits for. */
  readonly waitsFor: readonly number[];
};

export type SplitDraft = readonly DraftAgent[];

export function draftOf(agents: readonly SplitAgent[]): SplitDraft {
  return agents.map(({ dependsOn, ...agent }, key) => ({
    ...agent,
    key,
    proposedTitle: agent.title,
    waitsFor: dependsOn ?? [],
  }));
}

/** The agents as the answer carries them: what each waits for is an index in this list again. */
export function agentsOf(draft: SplitDraft): SplitAgent[] {
  const indexOf = new Map(draft.map(({ key }, index) => [key, index]));
  const titles = new Map(draft.map(({ proposedTitle, title }) => [proposedTitle, title]));
  const titleNow = (name: string): string => titles.get(name) ?? name;
  return draft.map(({ key: _key, proposedTitle: _proposedTitle, waitsFor, ...agent }) => {
    const { after, needs } = agent;
    const dependsOn = waitsFor.flatMap((key) => indexOf.get(key) ?? []);
    return {
      ...agent,
      ...(dependsOn.length === 0 ? {} : { dependsOn }),
      ...(after === undefined ? {} : { after: titleNow(after) }),
      ...(needs === undefined
        ? {}
        : { needs: needs.map(({ node, need }) => ({ node: titleNow(node), need })) }),
    };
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
  const gone = new Set(
    draft.filter(({ key }) => keys.includes(key)).map(({ proposedTitle }) => proposedTitle),
  );
  return draft
    .filter(({ key }) => !keys.includes(key))
    .map(({ after, needs, ...agent }) => {
      const kept = needs?.filter(({ node }) => !gone.has(node)) ?? [];
      return {
        ...agent,
        waitsFor: agent.waitsFor.filter((need) => !keys.includes(need)),
        ...(after === undefined || gone.has(after) ? {} : { after }),
        ...(kept.length === 0 ? {} : { needs: kept }),
      };
    });
}

/** The titles of everything an agent waits for. */
export function waitTitles(draft: SplitDraft, agent: DraftAgent): readonly string[] {
  return [
    ...draft.filter(({ key }) => agent.waitsFor.includes(key)).map(({ title }) => title),
    ...(agent.dependsOnTitles ?? []),
  ];
}
