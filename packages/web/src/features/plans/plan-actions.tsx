import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { PlanView } from "@pi-canopy/shared/api/views";
import { RocketIcon, Undo2Icon } from "lucide-react";
import { useState } from "react";
import { branchCount, PlanCard } from "./plan-card";
import { useDiscardPlan, useLaunchPlan, useRestorePlan } from "./plan-queries";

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

function PendingActions({ plan, onEdit }: { plan: PlanView; onEdit?: () => void }) {
  const discard = useDiscardPlan(plan.id);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <LaunchButton plan={plan} />
      {onEdit === undefined ? null : (
        <Button type="button" variant="outline" onClick={onEdit}>
          Edit plan
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        className="ml-auto text-muted-foreground"
        disabled={discard.isPending}
        onClick={() => discard.mutate()}
      >
        Discard
      </Button>
    </div>
  );
}

function RestoreButton({ plan }: { plan: PlanView }) {
  const restore = useRestorePlan(plan.id);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start"
      disabled={restore.isPending}
      onClick={() => restore.mutate()}
    >
      <Undo2Icon data-icon="inline-start" />
      Restore
    </Button>
  );
}

/** The plan card with its actions: Launch, Edit plan and Discard while pending; Restore once discarded. */
export function PlanCardWithActions({ plan, onEdit }: { plan: PlanView; onEdit?: () => void }) {
  switch (plan.state) {
    case "pending":
      return <PlanCard plan={plan} actions={<PendingActions plan={plan} onEdit={onEdit} />} />;
    case "discarded":
      return <PlanCard plan={plan} actions={<RestoreButton plan={plan} />} />;
    case "launched":
      return <PlanCard plan={plan} />;
    default: {
      const exhaustive: never = plan;
      return exhaustive;
    }
  }
}
