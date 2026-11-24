import {
  ForkGroupViewSchema,
  type ForkBranchView,
  type ForkGroupView,
} from "@pi-canopy/shared/api/views";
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
  anchorEntryId,
  state = "open",
  branches,
}: {
  id: string;
  anchorEntryId: string;
  state?: ForkGroupState;
  branches: readonly ForkBranchView[];
}): ForkGroupView {
  const settled = branches.filter(
    (branch) => branch.status.kind === "done" || branch.status.kind === "dropped",
  ).length;
  return ForkGroupViewSchema.parse({
    id,
    anchorEntryId,
    state,
    settled,
    total: branches.length,
    branches,
  });
}
