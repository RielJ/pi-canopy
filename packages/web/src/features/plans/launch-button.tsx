import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PlanView } from "@pi-canopy/shared/api/views";
import { RocketIcon } from "lucide-react";
import { useState } from "react";
import { branchCount } from "./plan-card";
import { useLaunchPlan } from "./plan-queries";

/** "Launch 1 branch", "Launch 3 branches". */
export function launchLabel(n: number): string {
  return `Launch ${branchCount(n)}`;
}

/** Launch with this card's `requestId`, so a retry or a double tap gets the first result. */
export function LaunchButton({ plan, disabled = false }: { plan: PlanView; disabled?: boolean }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const launch = useLaunchPlan(plan.id);
  return (
    <Button
      type="button"
      disabled={disabled || launch.isPending || plan.branches.length === 0}
      onClick={() => launch.mutate(requestId)}
    >
      {launch.isPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RocketIcon data-icon="inline-start" />
      )}
      {launchLabel(plan.branches.length)}
    </Button>
  );
}
