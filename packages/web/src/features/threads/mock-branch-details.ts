import type { BranchDetails } from "./fork-group-card";

/**
 * MOCK ONLY. Extra lines for fork branch rows (summary, touched files, waits-on) that the
 * `ForkBranchView` contract does not carry yet. Only `mocks/browser.ts` calls
 * `setMockBranchDetails`, so `just mock` can show the reference layout. Production never sets it:
 * the lookup stays empty and the card renders none of those lines.
 */
let lookup: Readonly<Record<string, BranchDetails>> = {};

/** MOCK ONLY: replaces the details by branch id. Called from `mocks/browser.ts` alone. */
export function setMockBranchDetails(next: Readonly<Record<string, BranchDetails>>): void {
  lookup = next;
}

/** MOCK ONLY: the details set by `setMockBranchDetails`; empty outside `just mock`. */
export function mockBranchDetails(): Readonly<Record<string, BranchDetails>> {
  return lookup;
}
