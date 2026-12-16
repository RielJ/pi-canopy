import { z } from "zod";
import { ForkGroupStateSchema } from "../../threads/fork-group";
import { ForkBranchViewSchema, SplitViewSchema } from "../../api/views";
import { KeySchema } from "../keys";

/**
 * A fork group as the parent transcript renders it: the card sits at the row `anchorKey`. The
 * branch rows are unchanged from the old contract.
 */
export const ForkGroupViewSchema = z
  .object({
    id: z.string().min(1),
    anchorKey: KeySchema,
    state: ForkGroupStateSchema,
    settled: z.number().int().min(0),
    /** Equals `branches.length`. */
    total: z.number().int().min(0),
    branches: z.array(ForkBranchViewSchema),
    split: SplitViewSchema.optional(),
  })
  .refine((g) => g.total === g.branches.length, {
    message: "total must equal the number of branches",
    path: ["total"],
  })
  .refine((g) => g.settled <= g.total, {
    message: "settled must not exceed total",
    path: ["settled"],
  });
export type ForkGroupView = z.infer<typeof ForkGroupViewSchema>;
