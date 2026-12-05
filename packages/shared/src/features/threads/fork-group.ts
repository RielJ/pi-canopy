import { z } from "zod";
import type { ThreadLifecycle } from "./thread-fields";

/** Fork group state (FR-6). */
export const ForkGroupStateSchema = z.enum(["open", "settled", "cancelled"]);
export type ForkGroupState = z.infer<typeof ForkGroupStateSchema>;

/**
 * The latest Split with AI request on a group (W10.4), as stored. Absent when none ran or once the
 * latest one succeeded. `ForkGroupView.split` shows it.
 */
const ForkGroupSplitSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running"), requestId: z.string().min(1) }),
  z.object({ state: z.literal("failed"), requestId: z.string().min(1), error: z.string() }),
]);

/**
 * One fork group of a parent thread (spec §5.2, FR-6, FR-7). Anchored at one parent entry, with
 * its branches in order. A fork at an older entry joins the open group but keeps its own
 * `ThreadDoc.anchorEntryId`.
 */
export const ForkGroupSchema = z.object({
  id: z.string().min(1),
  anchorEntryId: z.string().min(1),
  /** Branch thread ids in the order they joined. */
  branchIds: z.array(z.string().min(1)),
  state: ForkGroupStateSchema,
  createdAt: z.number(),
  settledAt: z.number().optional(),
  split: ForkGroupSplitSchema.optional(),
  /**
   * How many times a Reopen reopened the group after it settled (W10.5). Absent means 0. Settle
   * round `n > 0` submits its synthesis as `synth:<id>:<n>`, so each round settles exactly once.
   */
  round: z.int().min(1).optional(),
  /**
   * Branches reopened since the group last settled, in reopen order (W10.5). The next synthesis
   * lists only these. Absent once that synthesis is submitted.
   */
  reopened: z.array(z.string().min(1)).optional(),
});
export type ForkGroup = z.infer<typeof ForkGroupSchema>;

/**
 * The `canopy.forks` document: one per conversation that has branches (`fork: "initial"`, §5.2).
 * Groups are in creation order. FR-7 allows at most one `open` group per parent.
 */
export const ForksDocSchema = z
  .object({ groups: z.array(ForkGroupSchema) })
  .refine((doc) => doc.groups.filter((g) => g.state === "open").length <= 1, {
    message: "a parent has at most one open fork group (FR-7)",
    path: ["groups"],
  });
export type ForksDoc = z.infer<typeof ForksDocSchema>;

/**
 * A dropped node is settled and lands nothing on the feature branch, so Merge into base leaves it
 * out (`featureProgress`, `featureMergeBlocker`). It reads the lifecycle, not the derived status: a
 * status such as `archived` outranks `dropped`.
 */
export function landsNothing(lifecycle: ThreadLifecycle): boolean {
  return lifecycle === "dropped";
}

/**
 * FR-9: a branch counts as settled when it is completed or dropped. The HEAD's tree-done check
 * (`finishedTree`) reads this, and Merge into base skips the same dropped nodes (`landsNothing`),
 * so the two agree on a tree with dropped nodes.
 */
export function isSettledLifecycle(lifecycle: ThreadLifecycle): boolean {
  return lifecycle === "completed" || landsNothing(lifecycle);
}
