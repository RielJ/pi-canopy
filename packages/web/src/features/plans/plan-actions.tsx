import { Button } from "@/components/ui/button";
import { useThreads } from "@/features/chat-list/queries";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import type { GraphNode, PendingPlanView, PlanView } from "@pi-canopy/shared/api/views";
import { useParams } from "@tanstack/react-router";
import { PencilIcon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { LaunchButton } from "./launch-button";
import { type NamedThread, PlanCard } from "./plan-card";
import { type DependencyThread, PlanEditor } from "./plan-editor";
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

/**
 * The threads a plan's branches may wait on: every graph node of the root (the graph holds only
 * live, that is not deleted, threads, the same rule as the server's Launch check, FR-11), except
 * the thread that proposed the plan. The branches fork from it, so waiting on it means nothing.
 */
export function dependencyThreads(
  nodes: Iterable<GraphNode>,
  planThreadId: string,
): DependencyThread[] {
  return [...nodes]
    .filter((node) => node.id !== planThreadId)
    .map((node) => ({ id: node.id, title: node.title, shortId: node.shortId }));
}

/** Live threads of the plan's root from the graph topic, for the dependency picker. */
function useLiveThreads(rootId: string, planThreadId: string): readonly DependencyThread[] {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  return useMemo(() => dependencyThreads(nodes.values(), planThreadId), [nodes, planThreadId]);
}

function PlanEditorCard({ plan, onClose }: { plan: PendingPlanView; onClose: () => void }) {
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const params = useParams({ strict: false });
  const rootId = params.rootId ?? plan.threadId;
  const threads = useLiveThreads(rootId, plan.threadId);
  return (
    <PlanCard plan={plan} editor={<PlanEditor plan={plan} threads={threads} onClose={onClose} />} />
  );
}

/**
 * A thread parent the plan stored no title for (F48): plans proposed before the server stored
 * the parent's title. Only these need the live graph or the thread list.
 */
function untitledThreadParent(branch: PendingPlanView["branches"][number]): string | undefined {
  return branch.parent?.kind === "thread" && branch.parent.title === undefined
    ? branch.parent.threadId
    : undefined;
}

/**
 * The plan's untitled thread parents by title: the root's live graph first, then the thread list
 * for a parent the graph lacks. Outside a root route (the Improve chat) the graph is the plan
 * thread's own, so without the list every such parent read "another thread" (F48).
 */
function useParentThreads(plan: PendingPlanView): readonly NamedThread[] {
  const params = useParams({ strict: false });
  const rootId = params.rootId ?? plan.threadId;
  const live = useLiveThreads(rootId, plan.threadId);
  const { data: listed } = useThreads(false);
  return useMemo(() => {
    const named = new Set(live.map((thread) => thread.id));
    const missing = new Set(
      plan.branches.flatMap((branch) => {
        const threadId = untitledThreadParent(branch);
        return threadId === undefined || named.has(threadId) ? [] : [threadId];
      }),
    );
    if (missing.size === 0 || listed === undefined) return live;
    const fromList = listed
      .filter((item) => missing.has(item.id))
      .map((item) => ({ id: item.id, title: item.title }));
    return [...live, ...fromList];
  }, [live, listed, plan.branches]);
}

/** The pending card, with its thread parents named by title (FR-I4). */
function PendingCardWithThreadParents({
  plan,
  onEdit,
}: {
  plan: PendingPlanView;
  onEdit: () => void;
}) {
  const threads = useParentThreads(plan);
  return (
    <PlanCard
      plan={plan}
      threads={threads}
      actions={<PendingActions plan={plan} onEdit={onEdit} />}
    />
  );
}

/**
 * The plan card with its actions: Launch, Edit plan and Discard while pending; Restore once
 * discarded. Edit plan swaps the branch list for the editor until Save or Cancel. Only a plan
 * with a thread parent it stored no title for subscribes to the root's graph for thread titles.
 */
export function PlanCardWithActions({ plan }: { plan: PlanView }) {
  const [editing, setEditing] = useState(false);
  switch (plan.state) {
    case "pending":
      if (editing) return <PlanEditorCard plan={plan} onClose={() => setEditing(false)} />;
      return plan.branches.some((branch) => untitledThreadParent(branch) !== undefined) ? (
        <PendingCardWithThreadParents plan={plan} onEdit={() => setEditing(true)} />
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
