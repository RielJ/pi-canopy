import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useThreadChatSource } from "@/features/chat/chat-source";
import { DockItemView } from "@/features/chat/needs-you/dock-item";
import { type DockItem, readyItems } from "@/features/chat/needs-you/drafts";
import { useSendAnswers } from "@/features/chat/needs-you/send-answers";
import { nextRowHash } from "@/features/next/next-rows";
import { useThreadSync } from "@/features/sync/sync-provider";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { PreviewFrame } from "./preview-parts";

/** A session that waits for you: what it asks, and a place to answer without opening it. */
export function WaitingPreview({
  next,
  project,
  threads,
}: {
  next: NextRow;
  project: ProjectView;
  threads: readonly ChatRow[];
}) {
  const sync = useThreadSync(next.threadId);
  const open = useStore(sync.store, (state) => state.needsYou.open);
  const own = useMemo(
    () => open.filter(({ node }) => node.threadId === next.threadId),
    [open, next],
  );
  const asks = own.flatMap(({ node, askedAt, card }): DockItem[] =>
    card.kind === "build" || card.kind === "outsideRead" ? [] : [{ node, askedAt, card }],
  );
  const openLink = (
    <Link
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ projectId: project.id, rootId: next.rootId, threadId: next.threadId }}
      hash={nextRowHash(next)}
    >
      Open session
    </Link>
  );
  const frame = {
    title: next.title,
    place: [project.name, parentTitles(next.threadId, threads).join(" / ")]
      .filter((part) => part !== "")
      .join(" · "),
  };
  const meta =
    next.meta === "" ? null : (
      <p dir="auto" className="text-[13px] wrap-anywhere text-muted-foreground">
        {next.meta}
      </p>
    );

  if (asks.length > 0) {
    return (
      <AskPreview
        frame={frame}
        threadId={next.threadId}
        asks={asks}
        meta={meta}
        openLink={openLink}
      />
    );
  }
  // A plan, a build or a read outside the folder is decided on its own card in the chat.
  if (own.length > 0 || next.group !== "needs-you") {
    return (
      <PreviewFrame {...frame} actions={<Button asChild>{openLink}</Button>}>
        {meta}
      </PreviewFrame>
    );
  }
  return <ReplyPreview frame={frame} next={next} meta={meta} openLink={openLink} />;
}

type Parts = {
  frame: { title: string; place: string };
  meta: React.ReactNode;
  openLink: React.ReactNode;
};

function AskPreview({
  frame,
  threadId,
  asks,
  meta,
  openLink,
}: Parts & { threadId: string; asks: readonly DockItem[] }) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, CardAnswer>>(new Map());
  const { sent, errors, send } = useSendAnswers(threadId);
  const ready = readyItems(
    asks.filter(({ card }) => !sent.has(card.key)),
    drafts,
  );
  return (
    <PreviewFrame
      {...frame}
      actions={
        <>
          <Button disabled={ready.length === 0} onClick={() => send(ready)}>
            {ready.length > 1 ? `Send ${ready.length} answers` : "Send answer"}
          </Button>
          <Button asChild variant="outline">
            {openLink}
          </Button>
        </>
      }
    >
      {meta}
      <ul className="flex flex-col divide-y rounded-lg border">
        {asks.map((item) => (
          <DockItemView
            key={item.card.key}
            item={item}
            draft={drafts.get(item.card.key)}
            busy={sent.has(item.card.key)}
            error={errors.get(item.card.key)}
            onDraft={(draft) =>
              setDrafts((all) => {
                const changed = new Map(all);
                if (draft === undefined) changed.delete(item.card.key);
                else changed.set(item.card.key, draft);
                return changed;
              })
            }
          />
        ))}
      </ul>
    </PreviewFrame>
  );
}

/** It stopped with a question in its last message, so the answer is a normal message. */
function ReplyPreview({ frame, next, meta, openLink }: Parts & { next: NextRow }) {
  const [text, setText] = useState("");
  const source = useThreadChatSource(next.threadId);
  const requestId = useRequestId();
  const reply = useMutation({
    mutationFn: () =>
      source.send({
        text: text.trim(),
        images: [],
        requestId: requestId([text, next.lastActivityAt]),
      }),
    onSuccess: () => setText(""),
  });
  const canSend = text.trim() !== "" && !reply.isPending;
  return (
    <PreviewFrame
      {...frame}
      actions={
        <>
          <Button disabled={!canSend} onClick={() => reply.mutate()}>
            {reply.isPending ? <Spinner /> : null}
            Send answer
          </Button>
          <Button asChild variant="outline">
            {openLink}
          </Button>
        </>
      }
    >
      {meta}
      <Textarea
        aria-label={`Answer ${next.title}`}
        placeholder={`Answer ${next.title}…`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || !canSend) return;
          event.preventDefault();
          reply.mutate();
        }}
        className="min-h-24 text-base md:text-sm"
      />
      {reply.isError ? (
        <p role="alert" className="text-[13px] wrap-anywhere text-destructive">
          {`Couldn't send your answer. ${errorMessage(reply.error)}`}
        </p>
      ) : null}
    </PreviewFrame>
  );
}

/** The titles above a thread, its session first. */
function parentTitles(threadId: string, threads: readonly ChatRow[]): string[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const titles: string[] = [];
  let parentId = byId.get(threadId)?.parentId ?? null;
  while (parentId !== null) {
    const parent = byId.get(parentId);
    if (parent === undefined) break;
    titles.unshift(parent.title);
    parentId = parent.parentId;
  }
  return titles;
}
