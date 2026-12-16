import type { PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import { createContext, use, type ReactNode } from "react";
import { PlanCardWithActions } from "./plan-actions";

/** The open thread's plans, by the `propose_threads` tool call each one renders at (W12.2). */
const PlansContext = createContext<ReadonlyMap<string, PlanView> | null>(null);

/** A plan still waiting on Launch or Discard draws under the transcript's last row, not at its call. */
export function drawsAtBottom(plan: PlanView): boolean {
  return plan.state === "pending";
}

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

/**
 * The plan card for a `propose_threads` call once it is launched or discarded, or nothing when the
 * call has no plan (yet) or the plan is still pending (it draws in `PendingPlans`). `frame` wraps
 * the card, such as a transcript step with its gutter icon, and is skipped when there is no card.
 */
export function PlanAtToolCall({
  toolCallId,
  frame = (card) => card,
}: {
  toolCallId: string;
  frame?: (card: ReactNode) => ReactNode;
}) {
  const plan = use(PlansContext)?.get(toolCallId);
  return plan === undefined || drawsAtBottom(plan)
    ? null
    : frame(<PlanCardWithActions plan={plan} />);
}

/**
 * The plans still waiting on Launch or Discard, oldest first, for the slot under the last row: the
 * reader acts on them there instead of scrolling up to the call that proposed them.
 */
export function PendingPlans() {
  const plans = use(PlansContext);
  if (plans === null) return null;
  const pending = [...plans.values()].filter(drawsAtBottom);
  return pending.map((plan) => <PlanCardWithActions key={plan.id} plan={plan} />);
}
