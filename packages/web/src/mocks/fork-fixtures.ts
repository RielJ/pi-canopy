import type { ForkBranchView } from "@pi-canopy/shared/contract/cards/fork-group";
import {
  ForkGroupViewSchema,
  type ForkGroupView,
} from "@pi-canopy/shared/contract/cards/fork-group";
import type { ForkGroupState } from "@pi-canopy/shared/threads/fork-group";

/** A branch row with defaults; override what the test or mock cares about. */
export function forkBranch(id: string, overrides: Partial<ForkBranchView> = {}): ForkBranchView {
  return {
    id,
    title: `Branch ${id}`,
    kind: "fork",
    status: { kind: "discussing" },
    canComplete: true,
    canReopen: false,
    pulled: false,
    waitsOn: [],
    ...overrides,
  };
}

/**
 * A group view from its branches: `settled` counts done and dropped rows and `total` is the row
 * count, as the server derives them. Parsed, so a fixture cannot break the contract.
 */
export function forkGroup({
  id,
  anchorKey,
  state = "open",
  branches,
}: {
  id: string;
  /** The key of the row the card sits under, such as `a2`. */
  anchorKey: string;
  state?: ForkGroupState;
  branches: readonly ForkBranchView[];
}): ForkGroupView {
  const settled = branches.filter(
    (branch) => branch.status.kind === "done" || branch.status.kind === "dropped",
  ).length;
  return ForkGroupViewSchema.parse({
    id,
    anchorKey,
    state,
    settled,
    total: branches.length,
    branches,
  });
}
