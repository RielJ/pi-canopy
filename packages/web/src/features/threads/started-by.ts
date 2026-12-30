import type { FeatureView } from "@pi-canopy/shared/grow/grow";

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
