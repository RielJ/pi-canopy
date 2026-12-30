import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useArchiveThread } from "@/features/thread-actions/archive";
import { DropDialog } from "@/features/thread-actions/confirm-dialogs";
import { AddBranchDialog } from "@/features/thread-actions/create-branch-dialogs";
import { MoveAfterDialog } from "@/features/thread-actions/move-dialog";
import { canMove } from "@/features/thread-actions/node-places";
import { useCompleteBranch } from "@/features/thread-actions/queries";
import { isOpenBranch } from "@/features/thread-actions/thread-actions-menu";
import {
  closeTreeLabel,
  closeTreeTarget,
  reopenTreeTarget,
} from "@/features/tree-close/close-tree";
import type { TreeTarget } from "@/features/tree-close/close-tree";
import { CloseTreeDialog } from "@/features/tree-close/close-tree-dialog";
import { useReopenTreeAction } from "@/features/tree-close/queries";
import { copyUrl } from "@/lib/copy-link";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { TreeSummary } from "@pi-canopy/shared/tree/tree";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArchiveXIcon,
  BetweenHorizontalStartIcon,
  CheckIcon,
  CornerDownRightIcon,
  LinkIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

/**
 * The project's roots (`GET /roots`) for a card menu's Close and Reopen: they tell a feature from a plain chat tree. The graph page provides them;
 * without them (or while they load) a root HEAD offers neither. Only the open menu reads this, so a
 * roots refetch re-renders no card.
 */
export const TreeRootsContext = createContext<readonly TreeSummary[] | undefined>(undefined);

/** The card fields the menu reads. */
export type NodeMenuTarget = Pick<
  TreeNode,
  "id" | "rootId" | "parentId" | "kind" | "title" | "status" | "lifecycle" | "archived" | "closed"
>;

type BranchDialog = "drop" | "moveAfter" | "addBefore";

/**
 * A card's menu: right-click, the context-menu key (or Shift+F10) on a focused card, or a long
 * press on a touch screen. Open chat, Copy link, Complete or Drop an open branch, move one that has
 * not started or add one before it, and Archive; on a
 * root HEAD, Close or Reopen its tree (`POST /threads/:id/close-tree`) in place of Archive.
 * The items mount only while the menu is open, so a closed card holds no mutation.
 */
export function NodeMenu({
  node,
  onOpen,
  href,
  children,
}: {
  node: NodeMenuTarget;
  onOpen: () => void;
  /** The chat's path for Copy link; undefined leaves the item out. */
  href: () => string | undefined;
  children: ReactNode;
}) {
  const [dialog, setDialog] = useState<BranchDialog | null>(null);
  const branch = { id: node.id, title: node.title };
  const open = { open: true, onOpenChange: (isOpen: boolean) => isOpen || setDialog(null) };
  const [closing, setClosing] = useState<TreeTarget | null>(null);
  return (
    <>
      <ContextMenu>
        {/* `contents`: the wrapper takes the bubbled event without boxing the card. */}
        <ContextMenuTrigger asChild>
          <div className="contents">{children}</div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <NodeMenuItems
            node={node}
            onOpen={onOpen}
            href={href}
            onDialog={setDialog}
            onClose={setClosing}
          />
        </ContextMenuContent>
      </ContextMenu>
      {dialog === "drop" ? <DropDialog {...open} rootId={node.rootId} branch={branch} /> : null}
      {dialog === "moveAfter" ? (
        <MoveAfterDialog {...open} rootId={node.rootId} branch={branch} />
      ) : null}
      {dialog === "addBefore" && node.parentId !== null ? (
        <AddBranchDialog
          {...open}
          threadId={node.parentId}
          rootId={node.rootId}
          spot={{ before: branch }}
        />
      ) : null}
      {closing === null ? null : (
        <CloseTreeDialog
          open
          onOpenChange={(open) => setClosing(open ? closing : null)}
          target={closing}
        />
      )}
    </>
  );
}

function NodeMenuItems({
  node,
  onOpen,
  href,
  onDialog,
  onClose,
}: {
  node: NodeMenuTarget;
  onOpen: () => void;
  href: () => string | undefined;
  onDialog: (dialog: BranchDialog) => void;
  onClose: (target: TreeTarget) => void;
}) {
  const complete = useCompleteBranch();
  const archive = useArchiveThread();
  const roots = use(TreeRootsContext);
  const { reopen } = useReopenTreeAction();
  const link = href();
  const closeTarget = closeTreeTarget(node, roots);
  const reopenTarget = reopenTreeTarget(node, roots);
  return (
    <>
      <ContextMenuItem onSelect={onOpen}>
        <MessageSquareIcon />
        Open chat
      </ContextMenuItem>
      {link === undefined ? null : (
        <ContextMenuItem onSelect={() => copyUrl(link)}>
          <LinkIcon />
          Copy link
        </ContextMenuItem>
      )}
      {canMove(node) ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onDialog("moveAfter")}>
            <CornerDownRightIcon />
            Move after…
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onDialog("addBefore")}>
            <BetweenHorizontalStartIcon />
            Add before…
          </ContextMenuItem>
        </>
      ) : null}
      {isOpenBranch(node) ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            onSelect={() =>
              complete.mutate({ threadId: node.id, rootId: node.rootId, title: node.title })
            }
          >
            <CheckIcon />
            Complete branch
          </ContextMenuItem>
          <ContextMenuItem variant="destructive" onSelect={() => onDialog("drop")}>
            <XIcon />
            Drop branch…
          </ContextMenuItem>
        </>
      ) : null}
      <ContextMenuSeparator />
      {/* A closed root unarchives only through Reopen. */}
      {reopenTarget === null ? (
        <ContextMenuItem onSelect={() => archive(node, !node.archived)}>
          {node.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          {node.archived ? "Unarchive" : "Archive"}
        </ContextMenuItem>
      ) : (
        <ContextMenuItem onSelect={() => reopen(reopenTarget)}>
          <RotateCcwIcon />
          {reopenTarget.kind === "feature" ? "Reopen feature" : "Reopen chat tree"}
        </ContextMenuItem>
      )}
      {closeTarget === null ? null : (
        <ContextMenuItem onSelect={() => onClose(closeTarget)}>
          <ArchiveXIcon />
          {closeTreeLabel(closeTarget.kind)}
        </ContextMenuItem>
      )}
    </>
  );
}
