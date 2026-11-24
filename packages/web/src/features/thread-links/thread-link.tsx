import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { Link, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { resolveThreadLink, type ThreadLinkTarget } from "./thread-link-target";

/**
 * The graph a target resolves in: a route link's own root, else the open chat's root (every root
 * outside a root route). Short ids are unique across roots, so a miss there means another root.
 */
function useTargetRoot(target: ThreadLinkTarget): string | undefined {
  const { rootId } = useParams({ strict: false });
  return target.kind === "route" ? target.rootId : rootId;
}

/**
 * A Markdown link to a thread (W12.5): an orange in-app link with the thread title as its tooltip.
 * An unknown or deleted thread is plain text with a "not found" tooltip; until the graph loads it
 * is plain text with no tooltip.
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
      <Tooltip>
        <TooltipTrigger asChild>
          <span data-thread-link="not-found" className="cursor-help">
            {children}
          </span>
        </TooltipTrigger>
        <TooltipContent>Thread not found</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/r/$rootId/t/$threadId"
          params={{ rootId: resolved.rootId, threadId: resolved.threadId }}
          data-thread-link="found"
          className="rounded-xs font-medium text-primary underline decoration-primary/50 underline-offset-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-fine:hover:decoration-primary"
        >
          {children}
        </Link>
      </TooltipTrigger>
      <TooltipContent>{resolved.title}</TooltipContent>
    </Tooltip>
  );
}
