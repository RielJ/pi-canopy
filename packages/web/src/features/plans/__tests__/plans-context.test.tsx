import { launchPlan, pendingPlan } from "@/mocks/plans-mock";
import type { PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PendingPlans, PlanAtToolCall, PlansProvider } from "../plans-context";

vi.mock("../plan-actions", () => ({
  PlanCardWithActions: ({ plan }: { plan: PlanView }) => (
    <p data-testid="plan">{`${plan.id} ${plan.state}`}</p>
  ),
}));

const pending = pendingPlan({ id: "p-open", toolCallId: "call-open" });
const launched = launchPlan(pendingPlan({ id: "p-done", toolCallId: "call-done" }));

function renderWith(plans: readonly PlanView[], children: React.ReactNode) {
  return render(<PlansProvider plans={plans}>{children}</PlansProvider>);
}

describe("PlanAtToolCall", () => {
  it("draws a launched plan at its call", () => {
    renderWith([launched], <PlanAtToolCall toolCallId="call-done" />);
    expect(screen.getByTestId("plan")).toHaveTextContent("p-done launched");
  });

  it("draws nothing at the call of a pending plan, which draws at the bottom instead", () => {
    renderWith([pending], <PlanAtToolCall toolCallId="call-open" />);
    expect(screen.queryByTestId("plan")).toBeNull();
  });
});

describe("PendingPlans", () => {
  it("lists only the plans still waiting on Launch or Discard", () => {
    renderWith([launched, pending], <PendingPlans />);
    expect(screen.getAllByTestId("plan").map((p) => p.textContent)).toEqual(["p-open pending"]);
  });
});
