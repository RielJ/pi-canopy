import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { BranchChip, ThreadStatusChip } from "@/features/threads/status-chip";
import { errorMessage } from "@/lib/api/errors";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon, MessagesSquareIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { CreateRootDialog } from "./create-root-dialog";
import { useThreads } from "./queries";
import { formatRelativeTime } from "./relative-time";
import { useNow } from "./use-now";

/** FR-33 chat list: every thread, newest activity first. `archived` mirrors `?archived=`. */
export function ChatListPage({
  archived,
  onArchivedChange,
}: {
  archived: boolean;
  onArchivedChange: (archived: boolean) => void;
}) {
  const [creating, setCreating] = useState(false);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4 sm:py-6">
      <h1 className="sr-only">Chats</h1>
      <div className="flex items-center justify-between gap-3">
        <Label
          htmlFor="show-archived"
          className="min-h-11 cursor-pointer gap-2 pr-2 text-muted-foreground"
        >
          <Switch id="show-archived" checked={archived} onCheckedChange={onArchivedChange} />
          Archived
        </Label>
        <Button onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" />
          New chat
        </Button>
      </div>

      <ChatListBody archived={archived} onCreate={() => setCreating(true)} />
      <CreateRootDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function ChatListBody({ archived, onCreate }: { archived: boolean; onCreate: () => void }) {
  const threads = useThreads(archived);
  const now = useNow();

  if (threads.isPending) return <ChatListSkeleton />;

  if (threads.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Can't load chats</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          {errorMessage(threads.error)}
          <Button variant="outline" size="sm" onClick={() => void threads.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (threads.data.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessagesSquareIcon />
          </EmptyMedia>
          <EmptyTitle>No chats yet</EmptyTitle>
          <EmptyDescription>
            Start a chat on a git repo. Branches you fork from it show up here too.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onCreate}>
            <PlusIcon data-icon="inline-start" />
            New chat
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <ul aria-label="Chats" className="flex flex-col divide-y overflow-hidden rounded-xl border">
      {threads.data.map((thread) => (
        <li key={thread.id}>
          <ChatRow thread={thread} now={now} />
        </li>
      ))}
    </ul>
  );
}

function ChatRow({ thread, now }: { thread: ChatListItem; now: number }) {
  const count = thread.messageCount;
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: thread.rootId, threadId: thread.id }}
      className="flex min-h-14 flex-col gap-1.5 px-4 py-3 outline-none transition-[background-color] duration-150 focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset [-webkit-tap-highlight-color:transparent] sm:flex-row sm:items-center sm:gap-4 [@media(hover:hover)]:hover:bg-accent/60"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span dir="auto" title={thread.title} className="truncate font-medium">
          {thread.title}
        </span>
        {thread.kind === "head" ? null : <BranchChip className="shrink-0" />}
      </span>
      <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
        <span className="flex sm:w-28 sm:justify-end">
          <ThreadStatusChip status={thread.status} />
        </span>
        <span
          role="img"
          className="flex w-10 items-center gap-1 tabular-nums"
          aria-label={`${count} messages`}
        >
          <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
          {count}
        </span>
        <time
          dateTime={new Date(thread.lastActivityAt).toISOString()}
          className="ml-auto w-14 text-right whitespace-nowrap tabular-nums sm:ml-0"
        >
          {formatRelativeTime(thread.lastActivityAt, now)}
        </time>
      </span>
    </Link>
  );
}

function ChatListSkeleton() {
  return (
    <ul aria-label="Loading chats" aria-busy className="flex flex-col divide-y rounded-xl border">
      {[0, 1, 2, 3].map((i) => (
        <li
          key={i}
          className="flex min-h-14 flex-col justify-center gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-start"
        >
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="h-4 w-32 sm:ml-auto" />
        </li>
      ))}
    </ul>
  );
}
