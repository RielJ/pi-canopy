import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeEdge } from "@pi-canopy/shared/tree/tree";

/** Each session that another one started, by its HEAD's id, with the thread that started it. */
export type StartedBy = ReadonlyMap<string, string>;

export const NONE_STARTED: StartedBy = new Map();

export function startedBy(
  roots: readonly { readonly id: string; readonly feature?: Pick<FeatureView, "of"> }[] | undefined,
): StartedBy {
  return new Map(
    (roots ?? []).flatMap(({ id, feature }) =>
      feature?.of === undefined ? [] : [[id, feature.of] as const],
    ),
  );
}

/** The edges that hang a started session under its starter; the graph itself holds none of them. */
export function startedEdges(
  started: StartedBy,
): Pick<TreeEdge, "id" | "kind" | "source" | "target">[] {
  return [...started].map(([target, source]) => ({
    id: `started:${source}:${target}`,
    kind: "parent",
    source,
    target,
  }));
}
