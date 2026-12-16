import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import { RocketIcon } from "lucide-react";
import { useState } from "react";
import { branchCount } from "./plan-card";
import { useLaunchPlan } from "./plan-queries";

/** "Launch 1 branch", "Launch 3 branches"; "Launch anyway" when the plan has warnings. */
export function launchLabel(n: number, warned = false): string {
  return warned ? "Launch anyway" : `Launch ${branchCount(n)}`;
}

/** W12.6: the recommendations a pending plan breaks, as the card shows them. */
export function planWarningsOf(plan: PlanView): readonly string[] {
  return plan.state === "pending" ? (plan.warnings ?? []) : [];
}

/**
 * Launch with this card's `requestId`, so a retry or a double tap gets the first result. A plan
 * with warnings reads "Launch anyway" and confirms the warnings the card lists.
 */
export function LaunchButton({ plan, disabled = false }: { plan: PlanView; disabled?: boolean }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const launch = useLaunchPlan(plan.id);
  const warnings = planWarningsOf(plan);
  return (
    <Button
      type="button"
      disabled={disabled || launch.isPending || plan.branches.length === 0}
      onClick={() => launch.mutate({ requestId, confirmedWarnings: warnings })}
    >
      {launch.isPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RocketIcon data-icon="inline-start" />
      )}
      {launchLabel(plan.branches.length, warnings.length > 0)}
    </Button>
  );
}
