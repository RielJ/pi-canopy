import { z } from "zod";
import {
  DriverViewSchema,
  FeatureRootViewSchema,
  PendingCompletionViewSchema,
} from "../../api/views";

/** A feature root's feature (P1, deferred). `budget` has no reader and is dropped. */
export const FeatureViewSchema = FeatureRootViewSchema.omit({ budget: true });
export type FeatureView = z.infer<typeof FeatureViewSchema>;

/** A driver's state (P1, deferred). `waves` has no reader and is dropped. */
export const DriverStateSchema = DriverViewSchema.omit({ waves: true });
export type DriverState = z.infer<typeof DriverStateSchema>;

/** Grow / improve: the driver, its feature, and the Feature complete card (P1, deferred). */
export const GrowViewSchema = z.object({
  driver: DriverStateSchema,
  feature: FeatureViewSchema.optional(),
  /** The newest `propose_complete` waits for confirmation. */
  pendingCompletion: PendingCompletionViewSchema.optional(),
});
export type GrowView = z.infer<typeof GrowViewSchema>;
