/**
 * Tree workflow K9: model per role in a feature tree. Heads and area sub-heads plan and judge, so
 * they use the large model; Build nodes use the mid model unless their plan node asked for another
 * size; reviewers use the small one. Only sizes set in `config.json` `roleModels` apply, and a
 * thread's own model setting still wins (`effectiveSettings`).
 */
import type { ModelTier } from "@pi-canopy/shared/threads/model-tier";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";

export type RoleModels = Partial<Record<ModelTier, ModelRef>>;

type RoleDoc = Pick<ThreadDoc, "kind" | "mode" | "modelTier">;
type RootDoc = Pick<ThreadDoc, "featureOf" | "lead">;

/** The size a node's role asks for; undefined outside a feature tree or with no role size. */
export function roleTier(thread: RoleDoc, root: RootDoc | undefined): ModelTier | undefined {
  if (root?.featureOf === undefined) return undefined;
  if (thread.kind === "head") return "large";
  if (thread.mode === "build") return thread.modelTier ?? "mid";
  // FR-L2's area sub-head: a Discuss fork under a HEAD-led feature root.
  if (thread.kind === "fork" && isHeadLed(root)) return thread.modelTier ?? "large";
  return thread.modelTier;
}

/** The configured model for the node's role, or undefined to keep its usual settings. */
export function roleModel(input: {
  readonly thread: RoleDoc;
  readonly root: RootDoc | undefined;
  readonly models: RoleModels | undefined;
}): ModelRef | undefined {
  const tier = roleTier(input.thread, input.root);
  return tier === undefined ? undefined : input.models?.[tier];
}
