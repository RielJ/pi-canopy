import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { storeThreadRow } from "@/features/chat-list/queries";
import { useActiveProjectId } from "@/features/projects/active-project";
import { useNewShell } from "@/features/shells/use-new-shell";
import { useArchiveThread } from "@/features/thread-actions/archive";
import { nodeTag, numberHint } from "@/features/threads/node-tag";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { copyLink } from "@/lib/copy-link";
import { useRequestId } from "@/lib/use-request-id";
import type { ThreadFacts } from "./thread-facts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  LinkIcon,
  PencilIcon,
  SquareTerminalIcon,
  TagIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";

/** A header rename of the open thread. Archive goes through `useArchiveThread`. */
type TitleEdit = { readonly kind: "rename"; readonly title: string };

/** `PATCH /threads/:id { title }`; the updated row goes into the list cache at once. */
function useTitleEdit(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["thread-title", threadId],
    mutationFn: ({ edit, requestId }: { edit: TitleEdit; requestId: string }) =>
      contractRequest("patchThread", {
        params: { id: threadId },
        body: { title: edit.title },
        requestId,
      }),
    onSuccess: ({ thread }) => {
      storeThreadRow(queryClient, thread);
      // A root's title is also in the root picker.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["roots"] }),
      ]);
    },
    onError: (error) =>
      toast.error("Couldn't rename the chat", { description: errorMessage(error) }),
  });
}

/**
 * The header title (W10.1): the page's `h1`, and a button that opens the thread's menu: Rename,
 * Tags, New shell here, Copy link, Archive (spec §1; Zed, Amp and Codex put the same actions on the title). Rename
 * edits the title in place: Enter or leaving the field saves, Esc cancels. `thread` is undefined
 * until the thread list loads (or for an archived thread, which the open list leaves out); Tags and
 * Archive wait for it.
 */
export function ThreadTitle({
  threadId,
  title,
  thread,
  onOpenTags,
}: {
  threadId: string;
  title: string | undefined;
  thread: ThreadFacts | undefined;
  /** Opens the tag editor, returning focus to `trigger` when it closes. */
  onOpenTags: (trigger: HTMLElement | null) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const edit = useTitleEdit(threadId);
  const requestId = useRequestId();
  const send = (change: TitleEdit) => edit.mutate({ edit: change, requestId: requestId(change) });
  const archive = useArchiveThread();
  const newShell = useNewShell(useActiveProjectId() ?? "");

  // Hold the slot until the title loads, without an empty heading for screen readers to land on.
  // As tall as the button below, so the transcript does not move when it comes.
  if (title === undefined) return <div aria-hidden className="h-6 min-w-0 pointer-coarse:h-11" />;
  if (renaming) {
    return (
      <h1 className="min-w-0 flex-1 text-sm font-medium">
        <RenameField
          title={title}
          onDone={(next) => {
            setRenaming(false);
            if (next !== undefined) send({ kind: "rename", title: next });
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      </h1>
    );
  }
  // No short id here: a chat's title says its place in the tree or nothing.
  const tag =
    thread === undefined || thread.parentId === null
      ? undefined
      : nodeTag({ nodeLabel: thread.nodeLabel, number: thread.number });
  return (
    <h1 className="flex min-w-0 text-sm font-medium">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            ref={trigger}
            type="button"
            title={title}
            className="-mx-1 flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            {tag === undefined ? null : (
              <span
                title={numberHint(thread ?? {})}
                className="shrink-0 font-mono text-xs font-normal text-muted-foreground"
              >
                {tag}{" "}
              </span>
            )}
            <span className="truncate">{title}</span>
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
          {thread === undefined ? null : (
            <DropdownMenuItem onSelect={() => onOpenTags(trigger.current)}>
              <TagIcon />
              {(thread.tags ?? []).length === 0 ? "Add tags" : "Edit tags"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => newShell(threadId)}>
            <SquareTerminalIcon />
            New shell here
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={copyLink}>
            <LinkIcon />
            Copy link
          </DropdownMenuItem>
          {thread === undefined ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => archive(thread, !thread.archived)}>
                {thread.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                {thread.archived ? "Unarchive" : "Archive"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </h1>
  );
}

/** The title as a text field. `onDone` gets the new title, or undefined to keep the old one. */
function RenameField({
  title,
  onDone,
}: {
  title: string;
  onDone: (next: string | undefined) => void;
}) {
  const done = useRef(false);
  const finish = (value: string | undefined) => {
    if (done.current) return;
    done.current = true;
    const next = value?.trim();
    onDone(next === undefined || next === "" || next === title ? undefined : next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(undefined);
    }
  };
  return (
    <input
      aria-label="Chat title"
      defaultValue={title}
      maxLength={200}
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the user asked to rename; the field is the target
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={(event) => finish(event.currentTarget.value)}
      className="-mx-1 w-full min-w-0 rounded-md bg-muted px-1 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
    />
  );
}
