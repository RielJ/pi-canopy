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
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight">Chats</h1>
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Switch id="show-archived" checked={archived} onCheckedChange={onArchivedChange} />
            <Label htmlFor="show-archived" className="text-muted-foreground">
              Archived
            </Label>
          </div>
          <Button onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            New chat
          </Button>
        </div>
      </header>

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
    <ul aria-label="Chats" className="flex flex-col divide-y rounded-xl border">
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
      className="flex min-h-14 flex-col gap-1.5 px-4 py-3 outline-none transition-colors focus-visible:bg-accent sm:flex-row sm:items-center sm:gap-3 [@media(hover:hover)]:hover:bg-accent/60"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate font-medium">{thread.title}</span>
        {thread.kind === "head" ? null : <BranchChip />}
      </span>
      <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
        <ThreadStatusChip status={thread.status} />
        <span className="flex items-center gap-1 tabular-nums" aria-label={`${count} messages`}>
          <MessageSquareIcon aria-hidden className="size-3.5" />
          {count}
        </span>
        <time
          dateTime={new Date(thread.lastActivityAt).toISOString()}
          className="ml-auto min-w-12 text-right tabular-nums sm:ml-0"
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
        <li key={i} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32 sm:ml-auto" />
        </li>
      ))}
    </ul>
  );
}
