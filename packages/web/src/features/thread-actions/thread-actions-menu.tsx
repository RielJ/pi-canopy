import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ChatListItem } from "@pi-canopy/shared";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  CompassIcon,
  EllipsisIcon,
  GitForkIcon,
  LinkIcon,
  NetworkIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useThreadActions } from "./actions-context";
import { useCompleteBranch } from "./queries";

/** The fields of a thread that decide which actions apply. */
export type ThreadActionTarget = Pick<ChatListItem, "id" | "rootId" | "kind" | "title" | "status">;

const SETTLED = new Set(["done", "dropped", "completing", "archived"]);

/** A branch that has not settled can be completed or dropped (W6). */
function isOpenBranch(thread: ThreadActionTarget): boolean {
  return thread.kind !== "head" && !SETTLED.has(thread.status.kind);
}

function copyLink() {
  navigator.clipboard.writeText(window.location.href).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link"),
  );
}

/**
 * ⋯ Thread actions (spec §2, W3, W4, W6): the actions of the open thread that M2 supports.
 * `thread` is undefined until the thread list loads; the branch actions wait for it.
 */
export function ThreadActionsMenu({ thread }: { thread: ThreadActionTarget | undefined }) {
  const actions = useThreadActions();
  const complete = useCompleteBranch();
  const navigate = useNavigate();
  if (actions === null) return null;
  const { openDialog, rootId } = actions;
  const branch = thread !== undefined && isOpenBranch(thread) ? thread : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="Thread actions">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => openDialog({ kind: "fork" })}>
          <GitForkIcon />
          Fork conversation
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openDialog({ kind: "sideQuest" })}>
          <CompassIcon />
          Spin off a side quest
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void navigate({ to: "/r/$rootId", params: { rootId } })}>
          <NetworkIcon />
          Lineage &amp; graph
        </DropdownMenuItem>
        {branch === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => complete.mutate({ threadId: branch.id, title: branch.title })}
            >
              <CheckIcon />
              Complete branch
            </DropdownMenuItem>
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                openDialog({ kind: "drop", branch: { id: branch.id, title: branch.title } })
              }
            >
              <XIcon />
              Drop branch
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={copyLink}>
          <LinkIcon />
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A message's hover menu (W3): fork the conversation at this entry. Always shown on touch
 * screens, where there is no hover; on hover screens it fades in with the row.
 */
export function MessageActionsMenu({ entryId, text }: { entryId: string; text: string }) {
  const actions = useThreadActions();
  if (actions === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Message actions"
          className="text-muted-foreground transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:data-[state=open]:opacity-100"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-52">
        <DropdownMenuItem
          onSelect={() => actions.openDialog({ kind: "fork", anchor: { entryId, text } })}
        >
          <GitForkIcon />
          Fork from here
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
