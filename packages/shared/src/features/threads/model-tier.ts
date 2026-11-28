import { z } from "zod";

/**
 * Tree workflow K9: model sizes a feature tree picks from, configured in `config.json`
 * `roleModels`. Heads use `large`, Build nodes `mid` unless their plan node says otherwise,
 * reviewers `small`.
 */
export const MODEL_TIERS = ["large", "mid", "small"] as const;
export const ModelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof ModelTierSchema>;
