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
import { copyUrl } from "@/lib/copy-link";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  LinkIcon,
  MessageSquareIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

/** The card fields the menu reads. */
export type NodeMenuTarget = Pick<
  GraphNode,
  "id" | "rootId" | "kind" | "title" | "status" | "archived"
>;

/**
 * A card's menu: right-click, the context-menu key (or Shift+F10) on a focused card, or a long
 * press on a touch screen. Open chat, Copy link, Complete or Drop an open branch, and Archive.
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
  return (
    <>
      <ContextMenu>
        {/* `contents`: the wrapper takes the bubbled event without boxing the card. */}
        <ContextMenuTrigger asChild>
          <div className="contents">{children}</div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52">
          <NodeMenuItems node={node} onOpen={onOpen} href={href} onDrop={() => setDropping(true)} />
        </ContextMenuContent>
      </ContextMenu>
      {dropping ? (
        <DropDialog open onOpenChange={setDropping} branch={{ id: node.id, title: node.title }} />
      ) : null}
    </>
  );
}

function NodeMenuItems({
  node,
  onOpen,
  href,
  onDrop,
}: {
  node: NodeMenuTarget;
  onOpen: () => void;
  href: () => string | undefined;
  onDrop: () => void;
}) {
  const complete = useCompleteBranch();
  const archive = useArchiveThread();
  const link = href();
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
      <ContextMenuItem onSelect={() => archive(node, !node.archived)}>
        {node.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        {node.archived ? "Unarchive" : "Archive"}
      </ContextMenuItem>
    </>
  );
}
