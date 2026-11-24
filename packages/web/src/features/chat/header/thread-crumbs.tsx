import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { GraphSync } from "@/features/sync/graph-store";
import { useGraphState } from "@/features/sync/sync-provider";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { Fragment, useMemo } from "react";
import { crumbLayout, threadPath, type CrumbItem } from "./thread-header";

/** The open thread's path from the root graph topic; follows renames and moves live. */
export function useThreadPath(graph: GraphSync, threadId: string): GraphNode[] {
  const nodes = useGraphState(graph, (state) => state.nodes);
  return useMemo(() => threadPath(nodes, threadId), [nodes, threadId]);
}

const CRUMB_LINK =
  "inline-flex items-center rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-primary hover:underline focus-visible:text-primary focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11";

/**
 * W10.1: the chat header's title line on a branch, `Root › … › Parent › Current`. Ancestors are
 * muted links to their chat; the current thread is the page's `h1` and not a link. On one line:
 * ancestors shrink first, then the title truncates. An ancestor never shrinks below a few letters
 * and an ellipsis, so no separator is left bare. Null on a root, whose header shows a plain title.
 */
export function ThreadCrumbs({ path }: { path: readonly GraphNode[] }) {
  const narrow = useMediaQuery(PHONE_QUERY);
  const items = crumbLayout(path, narrow);
  if (items.length === 0) return null;
  const last = items.length - 1;
  return (
    <Breadcrumb aria-label="Thread path" className="min-w-0">
      <BreadcrumbList className="flex-nowrap gap-1 text-sm">
        {items.map((item, index) => (
          <Fragment key={item.kind === "crumb" ? item.node.id : "more"}>
            {index === 0 ? null : (
              <BreadcrumbSeparator className="shrink-0 text-muted-foreground/70">
                ›
              </BreadcrumbSeparator>
            )}
            <BreadcrumbItem className={itemClass(item, index === last)}>
              <Crumb item={item} current={index === last} />
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Titles this short never shrink; longer ancestors keep at least `min-w-14` ("Impr…"). */
const SHORT_CRUMB = 6;

function itemClass(item: CrumbItem, current: boolean): string {
  if (current) return "min-w-0 shrink";
  if (item.kind === "more" || item.node.title.length <= SHORT_CRUMB) return "shrink-0";
  return "max-w-[40%] min-w-14 shrink-[2]";
}

function Crumb({ item, current }: { item: CrumbItem; current: boolean }) {
  if (item.kind === "more") return <MoreCrumbs nodes={item.nodes} />;
  const { node } = item;
  if (current)
    return (
      <h1 className="min-w-0 truncate font-medium text-foreground">
        <BreadcrumbPage className="font-medium">{node.title}</BreadcrumbPage>
      </h1>
    );
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: node.rootId, threadId: node.id }}
      className={cn(CRUMB_LINK, "max-w-full min-w-0")}
    >
      <span className="truncate">{node.title}</span>
    </Link>
  );
}

/** The `…` button: the crumbs the row hides, as a menu of links. */
function MoreCrumbs({ nodes }: { nodes: readonly GraphNode[] }) {
  const label = `Show ${nodes.length} more thread${nodes.length === 1 ? "" : "s"} in the path`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          className="text-muted-foreground pointer-coarse:size-11"
        >
          …
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[min(20rem,calc(100vw-2rem))]">
        <DropdownMenuGroup>
          {nodes.map((node) => (
            <DropdownMenuItem key={node.id} asChild className="pointer-coarse:min-h-11">
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId/t/$threadId"
                params={{ rootId: node.rootId, threadId: node.id }}
              >
                <span className="truncate">{node.title}</span>
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
