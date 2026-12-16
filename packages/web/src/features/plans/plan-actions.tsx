import { Button } from "@/components/ui/button";
import { useSendMessage } from "@/features/chat/composer/queries";
import { useThreads } from "@/features/chat-list/queries";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import type { PendingPlanView, PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { useParams } from "@tanstack/react-router";
import { PencilIcon, RefreshCcwIcon, Undo2Icon } from "lucide-react";
import { useMemo, useState } from "react";
import { LaunchButton, planWarningsOf } from "./launch-button";
import { type NamedThread, PlanCard } from "./plan-card";
import { type DependencyThread, PlanEditor } from "./plan-editor";
import { useDiscardPlan, useRestorePlan } from "./plan-queries";

/** The message Replan sends: the warnings, and the ask for a plan that follows them. */
export function replanMessage(warnings: readonly string[]): string {
  return [
    "Replan: this plan breaks these recommendations.",
    ...warnings.map((warning) => `- ${warning}`),
    "Propose a new plan that follows them. If one has to break, say why in your reply.",
  ].join("\n");
}

/**
 * W12.6: sends the warnings back to the thread that proposed the plan. A follow-up message
 * discards the open plan (`follow-up.ts`), so the agent's next `propose_threads` replaces it.
 */
function ReplanButton({ plan, warnings }: { plan: PlanView; warnings: readonly string[] }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const send = useSendMessage(plan.threadId);
  return (
    <Button
      type="button"
      variant="outline"
      disabled={send.isPending}
      onClick={() => send.mutate({ text: replanMessage(warnings), images: [], requestId })}
    >
      <RefreshCcwIcon data-icon="inline-start" />
      Replan
    </Button>
  );
}

function PendingActions({ plan, onEdit }: { plan: PlanView; onEdit: () => void }) {
  const discard = useDiscardPlan(plan.id);
  const warnings = planWarningsOf(plan);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-3">
      <LaunchButton plan={plan} />
      {warnings.length > 0 && <ReplanButton plan={plan} warnings={warnings} />}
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
  nodes: Iterable<TreeNode>,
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
