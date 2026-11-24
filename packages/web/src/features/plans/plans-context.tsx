import type { PlanView } from "@pi-canopy/shared/api/views";
import { createContext, use, type ReactNode } from "react";
import { PlanCardWithActions } from "./plan-actions";

/** The open thread's plans, by the `propose_threads` tool call each one renders at (W12.2). */
const PlansContext = createContext<ReadonlyMap<string, PlanView> | null>(null);

export function PlansProvider({
  plans,
  children,
}: {
  plans: readonly PlanView[];
  children: ReactNode;
}) {
  const byCall = new Map(plans.map((plan) => [plan.toolCallId, plan]));
  return <PlansContext value={byCall}>{children}</PlansContext>;
}

/** The plan card for a `propose_threads` call, or nothing when the call has no plan (yet). */
export function PlanAtToolCall({ toolCallId }: { toolCallId: string }) {
  const plan = use(PlansContext)?.get(toolCallId);
  return plan === undefined ? null : <PlanCardWithActions plan={plan} />;
}
