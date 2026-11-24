import { ForkGroupCard, mockBranchDetails } from "@/features/threads";
import type { ForkGroupView } from "@pi-canopy/shared";
import { useThreadActions } from "./actions-context";
import { useCompleteBranch, useCompletingIds, useLastSplit, useSplit } from "./queries";

/**
 * The fork group card with its actions (FR-8, W6): Complete starts at once, while Drop, Add branch
 * and Cancel fork open their dialogs. Retry split sends the last split's hint and execution again
 * under a new request id, at the group's anchor. Outside a `ThreadActionsProvider` the card has
 * no actions.
 * The branch meta and Summary lines come from the mock-only lookup, empty in production.
 */
export function ForkGroupCardWithActions({
  group,
  rootId,
}: {
  group: ForkGroupView;
  rootId: string;
}) {
  const actions = useThreadActions();
  // The card sits in its parent's transcript, so the actions' thread is the group's parent.
  const parentId = actions?.threadId ?? "";
  const split = useSplit(parentId);
  const lastSplit = useLastSplit(parentId);
  const complete = useCompleteBranch();
  const completing = useCompletingIds();
  const branchDetails = mockBranchDetails();
  if (actions === null) {
    return <ForkGroupCard group={group} rootId={rootId} branchDetails={branchDetails} />;
  }
  const { openDialog } = actions;
  return (
    <ForkGroupCard
      group={group}
      rootId={rootId}
      branchDetails={branchDetails}
      completing={completing}
      onComplete={(branch) => complete.mutate({ threadId: branch.id, title: branch.title })}
      onDrop={(branch) => openDialog({ kind: "drop", branch })}
      onAddBranch={(target) => openDialog({ kind: "addBranch", group: target })}
      onCancelFork={(target) => openDialog({ kind: "cancelFork", group: target })}
      retryingSplit={split.isPending}
      onRetrySplit={(target) =>
        split.mutate({
          ...lastSplit,
          anchorEntryId: target.anchorEntryId,
          requestId: crypto.randomUUID(),
        })
      }
    />
  );
}
