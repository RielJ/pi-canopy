import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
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
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { Link } from "@tanstack/react-router";
import { Fragment, useMemo } from "react";
import { crumbLayout, threadPath, type CrumbItem } from "./thread-header";

/** The open thread's path from the root graph topic; follows renames and moves live. */
export function useThreadPath(graph: GraphSync, threadId: string): TreeNode[] {
  const nodes = useGraphState(graph, (state) => state.nodes);
  return useMemo(() => threadPath(nodes, threadId), [nodes, threadId]);
}

const CRUMB_LINK =
  "inline-flex items-center rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-primary hover:underline focus-visible:text-primary focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11";

/**
 * W10.1: the small line above the chat header's title on a branch, `in Root › … › Parent`. Each
 * ancestor is a muted link to its chat; the thread itself is the heading below, so the line never
 * repeats it. Ancestors shrink before the line wraps, never below a few letters and an ellipsis,
 * so no separator is left bare. Null on a root.
 */
export function ThreadCrumbs({ path }: { path: readonly TreeNode[] }) {
  const narrow = useMediaQuery(PHONE_QUERY);
  const items = crumbLayout(path, narrow);
  if (items.length === 0) return null;
  return (
    <Breadcrumb aria-label="Thread path" className="min-w-0">
      <BreadcrumbList className="flex-nowrap gap-1 text-xs leading-5">
        <li aria-hidden className="shrink-0 text-muted-foreground/70">
          in
        </li>
        {items.map((item, index) => (
          <Fragment key={item.kind === "crumb" ? item.node.id : "more"}>
            {index === 0 ? null : (
              <BreadcrumbSeparator className="shrink-0 text-muted-foreground/70">
                ›
              </BreadcrumbSeparator>
            )}
            <BreadcrumbItem className={itemClass(item, index === items.length - 1)}>
              <Crumb item={item} />
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Titles this short never shrink; longer ancestors keep at least `min-w-14` ("Impr…"). */
const SHORT_CRUMB = 6;

/** The parent, last, gets the most room; earlier ancestors give theirs up first. */
function itemClass(item: CrumbItem, parent: boolean): string {
  if (item.kind === "more" || item.node.title.length <= SHORT_CRUMB) return "shrink-0";
  return parent ? "min-w-14 shrink" : "max-w-[40%] min-w-14 shrink-[2]";
}

function Crumb({ item }: { item: CrumbItem }) {
  if (item.kind === "more") return <MoreCrumbs nodes={item.nodes} />;
  const { node } = item;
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
function MoreCrumbs({ nodes }: { nodes: readonly TreeNode[] }) {
  const label = `Show ${nodes.length} more thread${nodes.length === 1 ? "" : "s"} in the path`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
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
