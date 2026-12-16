/**
 * Fork for a pi node (option1-rewrite.md S34). `POST /threads/:id/fork` hands a `pt_` id here
 * instead of to the Durable branch service; the pi-trees feature implements it.
 */
import type { BranchResult, ForkInput } from "./branches";

export interface PiForks {
  /**
   * Adds a node below `parentId` whose conversation is the parent's up to `anchorEntryId` (an
   * entry's position in the parent's transcript), or all of it. Idempotent on `requestId`.
   */
  fork(input: ForkInput): Promise<BranchResult>;
}
