/**
 * Tree workflow K9: model per role in a feature tree. Heads and area sub-heads plan and judge, so
 * they use the large model; Build nodes use the mid model unless their plan node asked for another
 * size; reviewers use the small one. Only sizes set in `config.json` `roleModels` apply, and a
 * thread's own model setting still wins (`effectiveSettings`).
 */
import type { ModelTier } from "@pi-canopy/shared/threads/model-tier";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";

export type RoleModels = Partial<Record<ModelTier, ModelRef>>;

/**
 * The size a node's role asks for (tree-roles FR-RL1); undefined outside a HEAD-led tree or with
 * no role size. `modelTier` is the size the node's plan picked.
 */
export function roleTier(
  role: ThreadRole,
  modelTier: ModelTier | undefined,
): ModelTier | undefined {
  switch (role) {
    case "feature_head":
      return "large";
    case "feature_build":
      return modelTier ?? "mid";
    case "sub_head":
      return modelTier ?? "large";
    case "helper":
      return modelTier;
    case "improve_head":
    case "driver":
    case "plain_root":
    case "plain_discuss":
    case "plain_build":
      return undefined;
  }
}

/** The configured model for the node's role, or undefined to keep its usual settings. */
export function roleModel(input: {
  readonly role: ThreadRole;
  readonly modelTier: ModelTier | undefined;
  readonly models: RoleModels | undefined;
}): ModelRef | undefined {
  const tier = roleTier(input.role, input.modelTier);
  return tier === undefined ? undefined : input.models?.[tier];
}
