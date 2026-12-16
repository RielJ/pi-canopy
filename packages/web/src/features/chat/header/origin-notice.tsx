import { useThreadDetails } from "@/features/chat-list/queries";
import { Spinner } from "@/components/ui/spinner";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { GitForkIcon, SignpostIcon } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Markdown } from "../content/markdown";

/**
 * What a branch shows of its brief (W5.1): the text, `pending` while the parent agent is still
 * writing a side quest's brief (W4.2; the server lists it without `brief` until then), or nothing.
 * A started branch keeps showing it: its first message is only a pointer to the brief, which the
 * agent reads from its context (node context rec #1). A fork has none.
 */
type BriefState = { kind: "text"; text: string } | { kind: "pending" } | { kind: "none" };

function briefState(thread: ChatListItem): BriefState {
  if (thread.brief !== undefined) return { kind: "text", text: thread.brief };
  if (thread.lifecycle !== "draft") return { kind: "none" };
  return thread.kind === "side_quest" ? { kind: "pending" } : { kind: "none" };
}

/**
 * W5.1: the composer offers **Start** on a draft branch, except an archived one (the server refuses
 * it) and a side quest whose brief is still being written (Start would run without it).
 */
export function canStartBranch(thread: ChatListItem | undefined): boolean {
  if (thread === undefined || thread.lifecycle !== "draft" || thread.archived) return false;
  return briefState(thread).kind !== "pending";
}

/**
 * The system line at the top of a branch (spec §1): "Forked from <parent>" or "Side quest from
 * <parent>", the parent's title linking back to it, then the branch's brief (W5.1). One quiet
 * line with no divider rules, since the header's rule sits just above it. Undefined
 * for a HEAD, or while the thread list that names the parent is loading. While a brief is pending
 * the thread list is polled, because no socket message announces the brief.
 */
export function useOriginNotice(threadId: string): ReactNode {
  const { data: threads } = useThreadDetails(false, {
    pollWhile: (list) => {
      const thread = list.find((item) => item.id === threadId);
      return thread !== undefined && briefState(thread).kind === "pending";
    },
  });
  const thread = threads?.find((item) => item.id === threadId);
  if (thread === undefined || thread.kind === "head" || thread.parentId === null) return undefined;
  const parentId = thread.parentId;
  const parent = threads?.find((item) => item.id === parentId);
  const parentTitle = parent?.title ?? "the parent chat";
  const sideQuest = thread.kind === "side_quest";
  const Icon = sideQuest ? SignpostIcon : GitForkIcon;
  return (
    <>
      <p
        data-role="origin"
        className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground"
      >
        <Icon aria-hidden className="mt-px size-3.5 shrink-0" />
        <span className="min-w-0 text-pretty wrap-anywhere">
          {sideQuest ? "Side quest from " : "Forked from "}
          <Link
            from="/p/$projectId"
            to="/p/$projectId/r/$rootId/t/$threadId"
            params={{ rootId: thread.rootId, threadId: parentId }}
            className="font-medium text-foreground underline-offset-3 hover:underline"
          >
            {parentTitle}
          </Link>
        </span>
      </p>
      <BranchBrief state={briefState(thread)} parentTitle={parent?.title ?? "The parent chat"} />
    </>
  );
}

function BranchBrief({ state, parentTitle }: { state: BriefState; parentTitle: string }) {
  const headingId = useId();
  if (state.kind === "none") return null;
  return (
    <section
      aria-labelledby={headingId}
      className="mt-3 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm"
    >
      <h2 id={headingId} className="section-label">
        Brief
      </h2>
      {state.kind === "text" ? (
        <div className="mt-1">
          <Markdown text={state.text} />
        </div>
      ) : (
        <p role="status" className="mt-1 flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden role="presentation" className="size-3.5" />
          {`${parentTitle} is writing the brief…`}
        </p>
      )}
    </section>
  );
}
