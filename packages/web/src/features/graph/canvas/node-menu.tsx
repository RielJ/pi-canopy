import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useArchiveThread } from "@/features/thread-actions/archive";
import { DropDialog } from "@/features/thread-actions/confirm-dialogs";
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
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArchiveXIcon,
  CheckIcon,
  LinkIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

/**
 * The project's roots (`GET /roots`) for a card menu's Close and Reopen: they name the Improve root,
 * which never closes, and tell a feature from a plain chat tree. The graph page provides them;
 * without them (or while they load) a root HEAD offers neither. Only the open menu reads this, so a
 * roots refetch re-renders no card.
 */
export const TreeRootsContext = createContext<readonly TreeSummary[] | undefined>(undefined);

/** The card fields the menu reads. */
export type NodeMenuTarget = Pick<
  TreeNode,
  "id" | "rootId" | "kind" | "title" | "status" | "archived" | "closed"
>;

/**
 * A card's menu: right-click, the context-menu key (or Shift+F10) on a focused card, or a long
 * press on a touch screen. Open chat, Copy link, Complete or Drop an open branch, and Archive; on a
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
  const [dropping, setDropping] = useState(false);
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
            onDrop={() => setDropping(true)}
            onClose={setClosing}
          />
        </ContextMenuContent>
      </ContextMenu>
      {dropping ? (
        <DropDialog open onOpenChange={setDropping} branch={{ id: node.id, title: node.title }} />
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
  onDrop,
  onClose,
}: {
  node: NodeMenuTarget;
  onOpen: () => void;
  href: () => string | undefined;
  onDrop: () => void;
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
          <ContextMenuItem variant="destructive" onSelect={onDrop}>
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
