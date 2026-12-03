import type { Plan } from "@pi-canopy/shared/threads/plan";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";

/**
 * The proposals a user's follow-up message supersedes: the thread's pending plans, which the
 * follow-up discards. A driver keeps its proposal, because its `launch_plan` needs the user's
 * reply ("yes, launch it"). A spawn (`autoLaunch`) launches on its own when the run ends.
 */
export function supersededByFollowUp(plans: readonly Plan[], role: ThreadRole | undefined): Plan[] {
  if (role === "driver") return [];
  return plans.filter((plan) => plan.state === "pending" && plan.autoLaunch !== true);
}
