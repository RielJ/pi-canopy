import { ForkGroupCard } from "@/features/threads/fork-group-card";
import type { ForkGroupView } from "@pi-canopy/shared/contract/cards/fork-group";
import { useThreadActions } from "./actions-context";
import {
  useCompleteBranch,
  useCompletingIds,
  useLastSplit,
  usePullForkGroup,
  useReopenBranch,
  useReopeningIds,
  useSplit,
} from "./queries";

/**
 * The fork group card with its actions (FR-8, W6): Complete starts at once, while Drop, Add branch
 * and Cancel fork open their dialogs. Retry split sends the last split's hint and execution again
 * under a new request id, at the group's anchor. Reopen and Pull N completed now send at once.
 * Outside a `ThreadActionsProvider` the card has
 * no actions.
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
  const reopen = useReopenBranch();
  const reopening = useReopeningIds();
  const pull = usePullForkGroup();
  if (actions === null) {
    return <ForkGroupCard group={group} rootId={rootId} />;
  }
  const { openDialog } = actions;
  return (
    <ForkGroupCard
      group={group}
      rootId={rootId}
      completing={completing}
      onComplete={(branch) => complete.mutate({ threadId: branch.id, rootId, title: branch.title })}
      onDrop={(branch) => openDialog({ kind: "drop", branch })}
      onAddBranch={(target) => openDialog({ kind: "addBranch", group: target })}
      onCancelFork={(target) => openDialog({ kind: "cancelFork", group: target })}
      reopening={reopening}
      onReopen={(branch) => reopen.mutate({ threadId: branch.id, requestId: crypto.randomUUID() })}
      pulling={pull.isPending}
      onPullCompleted={(target) =>
        pull.mutate({ groupId: target.id, requestId: crypto.randomUUID() })
      }
      retryingSplit={split.isPending}
      onRetrySplit={(target) =>
        split.mutate({
          ...lastSplit,
          // The request body still names an entry; CP3b moves it to `anchorKey`.
          anchorEntryId: target.anchorKey,
          requestId: crypto.randomUUID(),
        })
      }
    />
  );
}
