import { Button } from "@/components/ui/button";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { DriverView, GraphNode } from "@pi-canopy/shared/api/views";
import { DriverLineage } from "./driver-lineage";
import { LINK } from "./link-style";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { Link } from "@tanstack/react-router";
import {
  CornerDownRightIcon,
  NetworkIcon,
  PanelLeftCloseIcon,
  PanelRightCloseIcon,
} from "lucide-react";
import { useId, useMemo, type ReactNode } from "react";
import { childrenOf, forkGroupOf, waitsOnOf, type Siblings } from "./lineage";

export const DOT_TONE = {
  running: "bg-status-running",
  attention: "bg-status-attention",
  done: "bg-status-done",
  failed: "bg-status-failed",
  neutral: "bg-status-neutral",
} as const;

/** A link to a thread in its root's chat. */
export function ThreadLink({
  node,
  className,
  children,
}: {
  node: GraphNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: node.rootId, threadId: node.id }}
      className={cn(LINK, className)}
    >
      {children ?? node.title}
    </Link>
  );
}

/** A status dot; the status itself is spoken by the row. */
export function StatusDot({ node }: { node: GraphNode }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[statusTone(node.status)])}
    />
  );
}

const ROW =
  "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-[0.8125rem] outline-none transition-colors hover:bg-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-10";

/** One thread as a list row: a lead (dot or arrow), the title, and the status for screen readers. */
function NodeRow({ node, lead, current }: { node: GraphNode; lead: ReactNode; current: boolean }) {
  return (
    <li>
      <Link
        from="/p/$projectId"
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ rootId: node.rootId, threadId: node.id }}
        aria-current={current ? "page" : undefined}
        title={node.title}
        className={cn(ROW, current ? "font-medium text-primary" : "text-foreground/90")}
      >
        {lead}
        <span className="min-w-0 truncate">{node.title}</span>
        <span className="sr-only">, {formatThreadStatus(node.status)}</span>
      </Link>
    </li>
  );
}

/** A labelled group: small uppercase label, an optional "n/m done", then its rows or `empty`. */
function Group({
  title,
  count,
  nodes,
  empty,
  row,
}: {
  title: string;
  count?: Siblings;
  nodes: readonly GraphNode[];
  empty: string;
  row: (node: GraphNode) => ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3
        id={id}
        className="flex items-baseline justify-between gap-2 px-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
      >
        {title}{" "}
        {count === undefined ? null : (
          <span className="font-mono tracking-normal normal-case tabular-nums">
            {count.done}/{count.nodes.length} <span className="sr-only">done</span>
          </span>
        )}
      </h3>
      {nodes.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col">{nodes.map(row)}</ul>
      )}
    </section>
  );
}

const ARROW = (
  <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
);

/**
 * The thread's lineage as a list (the chat page's Graph section): Ancestors from the root,
 * Siblings in its fork group with the current one marked and "n/m" done, Children with "n/m",
 * and the threads it waits on. Every row links to its thread.
 */
export function LineageList({
  rootId,
  threadId,
  path,
}: {
  rootId: string;
  threadId: string;
  /** Root → current thread, from the root graph topic. */
  path: readonly GraphNode[];
}) {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const edges = useGraphState(graph, (state) => state.edges);
  const siblings = useMemo(() => forkGroupOf(nodes, threadId), [nodes, threadId]);
  const children = useMemo(() => childrenOf(nodes, threadId), [nodes, threadId]);
  const waitsOn = useMemo(() => waitsOnOf(nodes, edges, threadId), [nodes, edges, threadId]);
  const ancestors = path.slice(0, -1);
  return (
    <div className="flex flex-col gap-4">
      <Group
        title="Ancestors"
        nodes={ancestors}
        empty="None: this is the root."
        row={(node) => <NodeRow key={node.id} node={node} lead={ARROW} current={false} />}
      />
      <Group
        title="Siblings"
        count={siblings}
        nodes={siblings.nodes}
        empty="Not in a fork."
        row={(node) => (
          <NodeRow
            key={node.id}
            node={node}
            lead={<StatusDot node={node} />}
            current={node.id === threadId}
          />
        )}
      />
      <Group
        title="Children"
        count={children}
        nodes={children.nodes}
        empty="No branches yet."
        row={(node) => (
          <NodeRow key={node.id} node={node} lead={<StatusDot node={node} />} current={false} />
        )}
      />
      <Group
        title="Waits on"
        nodes={waitsOn}
        empty="Waits on no other thread."
        row={(node) => (
          <NodeRow key={node.id} node={node} lead={<StatusDot node={node} />} current={false} />
        )}
      />
    </div>
  );
}

/**
 * The chat page's Graph section: a "Graph" header with a link into the full graph focused on this
 * thread and a collapse button, over the lineage list. `side` picks the collapse icon: the right
 * column on a wide screen, the left column (above the outline) on a medium one.
 */
export function GraphSection({
  rootId,
  threadId,
  path,
  driver,
  side,
  onCollapse,
  className,
}: {
  rootId: string;
  threadId: string;
  path: readonly GraphNode[];
  /** An Improve driver: standalone, so the section shows its feature instead of a lineage. */
  driver?: DriverView;
  side: "left" | "right";
  onCollapse: () => void;
  className?: string;
}) {
  const titleId = useId();
  const CollapseIcon = side === "right" ? PanelRightCloseIcon : PanelLeftCloseIcon;
  // A `nav`, like the outline: it lists links between threads, and it sits inside the app's
  // `main`, where an `aside` would break axe's landmark-complementary-is-top-level.
  return (
    <nav aria-labelledby={titleId} className={cn("flex min-h-0 flex-col gap-3 text-sm", className)}>
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 pl-2">
        <h2 id={titleId} className="text-sm text-muted-foreground">
          Graph
        </h2>
        <span className="flex items-center">
          <Button
            asChild
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground pointer-coarse:size-10"
          >
            {driver === undefined ? (
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId"
                params={{ rootId }}
                search={{ focus: threadId }}
                aria-label="Open in graph"
                title="Open in graph"
              >
                <NetworkIcon />
              </Link>
            ) : driver.featureRootId === undefined ? null : (
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId"
                params={{ rootId: driver.featureRootId }}
                aria-label="Open the feature in the graph"
                title="Open the feature in the graph"
              >
                <NetworkIcon />
              </Link>
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground pointer-coarse:size-10"
            aria-label="Hide graph"
            title="Hide graph"
            onClick={onCollapse}
          >
            <CollapseIcon />
          </Button>
        </span>
      </div>
      <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
        {driver === undefined ? (
          <LineageList rootId={rootId} threadId={threadId} path={path} />
        ) : (
          <DriverLineage driver={driver} />
        )}
      </div>
    </nav>
  );
}
