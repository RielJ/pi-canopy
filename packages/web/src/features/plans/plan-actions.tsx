import { Button } from "@/components/ui/button";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import type { GraphNode, PlanView } from "@pi-canopy/shared/api/views";
import { useParams } from "@tanstack/react-router";
import { PencilIcon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { LaunchButton } from "./launch-button";
import { PlanCard } from "./plan-card";
import { type DependencyThread, type PendingPlanView, PlanEditor } from "./plan-editor";
import { useDiscardPlan, useRestorePlan } from "./plan-queries";

function PendingActions({ plan, onEdit }: { plan: PlanView; onEdit: () => void }) {
  const discard = useDiscardPlan(plan.id);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <LaunchButton plan={plan} />
      <Button type="button" variant="outline" onClick={onEdit}>
        <PencilIcon data-icon="inline-start" />
        Edit plan
      </Button>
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

/** A thread a plan may wait on: in the root, not archived and not dropped (FR-11). */
function isLive(node: GraphNode): boolean {
  return !node.archived && node.lifecycle !== "dropped";
}

/** Live threads of the plan's root from the graph topic, for the dependency picker. */
function useLiveThreads(rootId: string): readonly DependencyThread[] {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  return useMemo(
    () =>
      [...nodes.values()]
        .filter(isLive)
        .map((node) => ({ id: node.id, title: node.title, shortId: node.shortId })),
    [nodes],
  );
}

function PlanEditorCard({ plan, onClose }: { plan: PendingPlanView; onClose: () => void }) {
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const { rootId = plan.threadId } = useParams({ strict: false });
  const threads = useLiveThreads(rootId);
  return (
    <PlanCard plan={plan} editor={<PlanEditor plan={plan} threads={threads} onClose={onClose} />} />
  );
}

/**
 * The plan card with its actions: Launch, Edit plan and Discard while pending; Restore once
 * discarded. Edit plan swaps the branch list for the editor until Save or Cancel.
 */
export function PlanCardWithActions({ plan }: { plan: PlanView }) {
  const [editing, setEditing] = useState(false);
  switch (plan.state) {
    case "pending":
      return editing ? (
        <PlanEditorCard plan={plan} onClose={() => setEditing(false)} />
      ) : (
        <PlanCard
          plan={plan}
          actions={<PendingActions plan={plan} onEdit={() => setEditing(true)} />}
        />
      );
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
