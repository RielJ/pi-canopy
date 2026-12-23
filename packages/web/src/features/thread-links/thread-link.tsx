import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSessionRootId } from "@/features/panes/pane";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import type { ReactNode } from "react";
import { resolveThreadLink, type ThreadLinkTarget } from "./thread-link-target";

/**
 * The graph a target resolves in: a route link's own root, else the open chat's root (every root
 * outside a root route). Short ids are unique across roots, so a miss there means another root.
 */
function useTargetRoot(target: ThreadLinkTarget): string | undefined {
  const rootId = useSessionRootId();
  return target.kind === "route" ? target.rootId : rootId;
}

/**
 * A Markdown link to a thread (W12.5): an accent-coloured in-app link with a chat icon before the text, so
 * it reads apart from external links, and the thread title as its tooltip. An unknown or deleted
 * thread is text with a dotted underline; a click or tap opens a popover with the reason, so touch
 * reaches it too. Until the graph loads it is plain text.
 */
export function ThreadLink({
  target,
  children,
}: {
  target: ThreadLinkTarget;
  children: ReactNode;
}) {
  const graph = useGraphSubscription(useTargetRoot(target));
  const loaded = useGraphState(graph, (state) => state.loaded);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const resolved = resolveThreadLink(target, nodes);
  if (!loaded) return <span>{children}</span>;
  if (resolved === null) {
    return (
      <Popover>
        <PopoverTrigger
          data-thread-link="not-found"
          className="cursor-help rounded-xs underline decoration-muted-foreground/60 decoration-dotted underline-offset-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {children}
          <span className="sr-only">{" (thread not found)"}</span>
        </PopoverTrigger>
        <PopoverContent side="top" collisionPadding={8} className="w-auto max-w-64">
          <PopoverHeader>
            <PopoverTitle>Thread not found</PopoverTitle>
            <PopoverDescription>It was deleted, or it lives in another root.</PopoverDescription>
          </PopoverHeader>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId/t/$threadId"
          params={{ rootId: resolved.rootId, threadId: resolved.threadId }}
          data-thread-link="found"
          className="rounded-xs font-medium text-primary underline decoration-primary/50 underline-offset-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-fine:hover:decoration-primary"
        >
          <MessageSquareIcon
            aria-hidden
            data-thread-link-icon
            className="mr-0.5 inline size-[0.85em] -translate-y-px align-middle"
          />
          {children}
        </Link>
      </TooltipTrigger>
      <TooltipContent>{resolved.title}</TooltipContent>
    </Tooltip>
  );
}
