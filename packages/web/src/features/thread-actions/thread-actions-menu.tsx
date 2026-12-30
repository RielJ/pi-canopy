import { copyLink } from "@/lib/copy-link";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArchiveXIcon,
  BetweenHorizontalStartIcon,
  CheckIcon,
  CompassIcon,
  CornerDownRightIcon,
  EllipsisIcon,
  FolderGit2Icon,
  GitForkIcon,
  LinkIcon,
  NetworkIcon,
  PlayIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SquareTerminalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useRef } from "react";
import {
  closeTreeLabel,
  closeTreeTarget,
  reopenTreeTarget,
} from "@/features/tree-close/close-tree";
import { useReopenTreeAction } from "@/features/tree-close/queries";
import { useActiveProjectId } from "@/features/projects/active-project";
import { useNewShell } from "@/features/shells/use-new-shell";
import { useRoots } from "@/features/threads/queries";
import { type ActionDialog, type BranchRef, useThreadActions } from "./actions-context";
import { useArchiveThread } from "./archive";
import { canMove } from "./node-places";
import { useAddAgents, useCompleteBranch, useCompletingIds } from "./queries";

/** The fields of a thread that decide which actions apply. */
export type ThreadActionTarget = Pick<
  ThreadFacts,
  | "id"
  | "rootId"
  | "parentId"
  | "kind"
  | "title"
  | "mode"
  | "status"
  | "lifecycle"
  | "archived"
  | "closed"
>;

const SETTLED = new Set(["done", "dropped", "completing", "archived"]);

/** A branch that has not settled can be completed or dropped (W6). */
export function isOpenBranch(thread: Pick<ThreadActionTarget, "kind" | "status">): boolean {
  return thread.kind !== "head" && !SETTLED.has(thread.status.kind);
}

/**
 * ⋯ Thread actions (spec §2, W3, W4, W6): the actions of the open thread that M2 supports, and
 * Close or Reopen of its tree on a root HEAD (`POST /threads/:id/close-tree`).
 * `thread` is undefined until the thread list loads; the branch actions wait for it. On a phone
 * the composer has no room for Build and Done, so this menu carries them (Done is Complete
 * branch).
 */
export function ThreadActionsMenu({
  thread,
  build,
  onOpenLineage,
  onOpenRunSettings,
}: {
  thread: ThreadActionTarget | undefined;
  /** ▷ Build (W7.1), phone only: the composer's Build. No item without it. */
  build?: { readonly onSelect: () => void; readonly disabled: boolean };
  /**
   * Opens the Lineage & dependencies panel (W10.2) with the ⋯ button to return focus to. Without
   * it, Lineage & graph opens the root's graph focused on the thread.
   */
  onOpenLineage?: (trigger: HTMLElement | null) => void;
  /** Opens Run settings (W10.3) with the ⋯ button to return focus to. No item without it. */
  onOpenRunSettings?: (trigger: HTMLElement | null) => void;
}) {
  const actions = useThreadActions();
  const trigger = useRef<HTMLButtonElement>(null);
  const complete = useCompleteBranch();
  const addAgents = useAddAgents();
  const archive = useArchiveThread();
  const navigate = useNavigate();
  const { data: roots } = useRoots();
  const { reopen } = useReopenTreeAction();
  const newShell = useNewShell(useActiveProjectId() ?? "");
  if (actions === null) return null;
  const { openDialog, rootId } = actions;
  const branch = thread !== undefined && isOpenBranch(thread) ? thread : undefined;
  const closeTarget = thread === undefined ? null : closeTreeTarget(thread, roots);
  const reopenTarget = thread === undefined ? null : reopenTreeTarget(thread, roots);
  const session =
    thread?.kind === "head" && !thread.archived && reopenTarget === null ? thread : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label="Thread actions"
          className="text-muted-foreground pointer-coarse:size-10"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {build === undefined ? null : (
          <>
            <DropdownMenuItem
              className="sm:hidden"
              disabled={build.disabled}
              onSelect={build.onSelect}
            >
              <PlayIcon />
              Build
            </DropdownMenuItem>
            <DropdownMenuSeparator className="sm:hidden" />
          </>
        )}
        {session === undefined || addAgents.isPending ? null : (
          <DropdownMenuItem
            onSelect={() =>
              addAgents.mutate({ threadId: session.id, requestId: crypto.randomUUID() })
            }
          >
            <UsersIcon />
            Add agents
          </DropdownMenuItem>
        )}
        {session?.mode === "discuss" ? (
          <DropdownMenuItem
            onSelect={() =>
              openDialog(
                { kind: "moveToWorktree", session: { id: session.id, title: session.title } },
                trigger.current,
              )
            }
          >
            <FolderGit2Icon />
            Move to its own worktree
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => openDialog({ kind: "fork" }, trigger.current)}>
          <GitForkIcon />
          Fork conversation
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => openDialog({ kind: "fork", tab: "sideQuest" }, trigger.current)}
        >
          <CompassIcon />
          Spin off a side quest
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            onOpenLineage === undefined
              ? void navigate({
                  from: "/p/$projectId",
                  to: "/p/$projectId/r/$rootId",
                  params: { rootId },
                  search: { focus: actions.threadId },
                })
              : onOpenLineage(trigger.current)
          }
        >
          <NetworkIcon />
          Lineage &amp; graph
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => newShell(actions.threadId)}>
          <SquareTerminalIcon />
          Open a shell here
        </DropdownMenuItem>
        {onOpenRunSettings === undefined ? null : (
          <DropdownMenuItem onSelect={() => onOpenRunSettings(trigger.current)}>
            <SlidersHorizontalIcon />
            Run settings
          </DropdownMenuItem>
        )}
        {thread === undefined || thread.parentId === null || !canMove(thread) ? null : (
          <PlaceItems
            branch={{ id: thread.id, title: thread.title }}
            parentId={thread.parentId}
            onOpen={(dialog) => openDialog(dialog, trigger.current)}
          />
        )}
        {branch === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() =>
                complete.mutate({ threadId: branch.id, rootId: branch.rootId, title: branch.title })
              }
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
        {/* A closed root unarchives only through Reopen. */}
        {thread === undefined || reopenTarget !== null ? null : (
          <DropdownMenuItem onSelect={() => archive(thread, !thread.archived)}>
            {thread.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
            {thread.archived ? "Unarchive" : "Archive"}
          </DropdownMenuItem>
        )}
        {closeTarget === null ? null : (
          <DropdownMenuItem
            onSelect={() => openDialog({ kind: "closeTree", target: closeTarget }, trigger.current)}
          >
            <ArchiveXIcon />
            {closeTreeLabel(closeTarget.kind)}
          </DropdownMenuItem>
        )}
        {reopenTarget === null ? null : (
          <DropdownMenuItem onSelect={() => reopen(reopenTarget)}>
            <RotateCcwIcon />
            {reopenTarget.kind === "feature" ? "Reopen feature" : "Reopen chat tree"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** For a branch that has not started: move it, or put a new one in its place. */
function PlaceItems({
  branch,
  parentId,
  onOpen,
}: {
  branch: BranchRef;
  parentId: string;
  onOpen: (dialog: ActionDialog) => void;
}) {
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => onOpen({ kind: "moveAfter", branch })}>
        <CornerDownRightIcon />
        Move after…
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onOpen({ kind: "addBefore", branch, parentId })}>
        <BetweenHorizontalStartIcon />
        Add before…
      </DropdownMenuItem>
    </>
  );
}

/**
 * The composer's ✓ Done (spec §1): completes the open branch. Nothing on a HEAD thread or a
 * settled branch, and nothing until the thread list loads. Neutral like Build, so Send stays the
 * one primary button; the green check marks it.
 */
export function CompleteBranchButton({
  thread,
  className,
}: {
  thread: ThreadActionTarget | undefined;
  className?: string;
}) {
  const complete = useCompleteBranch();
  const completing = useCompletingIds();
  if (thread === undefined || !isOpenBranch(thread)) return null;
  const pending = completing.has(thread.id);
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className={cn("px-3 pointer-coarse:h-10 [&_svg]:text-status-done", className)}
      aria-label="Done: complete this branch"
      disabled={pending}
      onClick={() =>
        complete.mutate({ threadId: thread.id, rootId: thread.rootId, title: thread.title })
      }
    >
      {pending ? <Spinner /> : <CheckIcon />}
      Done
    </Button>
  );
}

/**
 * A message's hover menu (W3): fork the conversation at this entry. Always shown on touch
 * screens, where there is no hover; on hover screens it fades in with the row.
 */
export function MessageActionsMenu({ anchorKey, text }: { anchorKey: string; text: string }) {
  const actions = useThreadActions();
  const trigger = useRef<HTMLButtonElement>(null);
  if (actions === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Message actions"
          className="text-muted-foreground transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:data-[state=open]:opacity-100"
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      {/* Keep the menu off the screen edge when the trigger sits at a phone's right margin. */}
      <DropdownMenuContent align="start" collisionPadding={8} className="w-52">
        <DropdownMenuItem
          onSelect={() =>
            actions.openDialog({ kind: "fork", anchor: { anchorKey, text } }, trigger.current)
          }
        >
          <GitForkIcon />
          Fork from here
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
