import { Button } from "@/components/ui/button";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { statusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { DriverState } from "@pi-canopy/shared/contract/grow/grow";
import { DriverLineage } from "./driver-lineage";
import { LINK } from "./link-style";
import { formatThreadStatus } from "@pi-canopy/shared/contract/threads/thread-status";
import { CanopyIcon } from "@/lib/icons/canopy-icons";
import { PanelTabs, type ThreadPanes } from "@/features/thread-panel/panel-tabs";
import { Link } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  CornerDownRightIcon,
  PanelLeftCloseIcon,
  PanelRightCloseIcon,
} from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";
import { childrenByParent, childrenOf, forkGroupOf, waitsOnOf, type Siblings } from "./lineage";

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
  node: TreeNode;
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
export function StatusDot({ node }: { node: TreeNode }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[statusTone(node.status)])}
    />
  );
}

const ROW =
  "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-small outline-none transition-colors hover:bg-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-10";

/** One thread as a link: a lead (dot or arrow), the title, and the status for screen readers. */
function NodeLink({
  node,
  lead,
  current,
  className,
}: {
  node: TreeNode;
  lead: ReactNode;
  current: boolean;
  className?: string;
}) {
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: node.rootId, threadId: node.id }}
      aria-current={current ? "page" : undefined}
      title={node.title}
      className={cn(ROW, current ? "font-medium text-primary" : "text-foreground/90", className)}
    >
      {lead}
      <span className="min-w-0 truncate">{node.title}</span>
      <span className="sr-only">, {formatThreadStatus(node.status)}</span>
    </Link>
  );
}

/** One thread as a list row. */
function NodeRow({ node, lead, current }: { node: TreeNode; lead: ReactNode; current: boolean }) {
  return (
    <li>
      <NodeLink node={node} lead={lead} current={current} />
    </li>
  );
}

/**
 * A Children row. A child with branches of its own gets a chevron on the right with their count;
 * they start collapsed and open nested under it, each row able to open its own the same way.
 */
function ChildRow({
  node,
  byParent,
}: {
  node: TreeNode;
  byParent: ReadonlyMap<string, readonly TreeNode[]>;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const sub = byParent.get(node.id) ?? [];
  const label = `Branches under ${node.title}`;
  return (
    <li>
      <div className="flex min-w-0 items-center gap-0.5">
        <NodeLink node={node} lead={<StatusDot node={node} />} current={false} />
        {sub.length === 0 ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 px-1.5 text-muted-foreground pointer-coarse:h-10"
            aria-label={label}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            title={open ? "Hide branches" : "Show branches"}
            onClick={() => setOpen((was) => !was)}
          >
            <span className="font-mono text-xs tabular-nums">{sub.length}</span>
            <ChevronRightIcon
              aria-hidden
              className={cn("transition-transform duration-150", open && "rotate-90")}
            />
          </Button>
        )}
      </div>
      {open ? (
        <ul id={listId} aria-label={label} className="ml-3 flex flex-col border-l pl-1">
          {sub.map((child) => (
            <ChildRow key={child.id} node={child} byParent={byParent} />
          ))}
        </ul>
      ) : null}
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
  nodes: readonly TreeNode[];
  empty: string;
  row: (node: TreeNode) => ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3 id={id} className="section-label flex items-baseline justify-between gap-2 px-2">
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
  path: readonly TreeNode[];
}) {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const edges = useGraphState(graph, (state) => state.edges);
  const siblings = useMemo(() => forkGroupOf(nodes, threadId), [nodes, threadId]);
  const children = useMemo(() => childrenOf(nodes, threadId), [nodes, threadId]);
  const byParent = useMemo(() => childrenByParent(nodes), [nodes]);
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
        row={(node) => <ChildRow key={node.id} node={node} byParent={byParent} />}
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
  panes,
}: {
  rootId: string;
  threadId: string;
  path: readonly TreeNode[];
  /** An Improve driver: standalone, so the section shows its feature instead of a lineage. */
  driver?: DriverState;
  side: "left" | "right";
  onCollapse: () => void;
  className?: string;
  /** The thread's Overview and Files panes; when given, they show as tabs next to Lineage. */
  panes?: ThreadPanes;
}) {
  const titleId = useId();
  const CollapseIcon = side === "right" ? PanelRightCloseIcon : PanelLeftCloseIcon;
  const lineage =
    driver === undefined ? (
      <LineageList rootId={rootId} threadId={threadId} path={path} />
    ) : (
      <DriverLineage driver={driver} />
    );
  // A `nav`, like the outline: it lists links between threads, and it sits inside the app's
  // `main`, where an `aside` would break axe's landmark-complementary-is-top-level.
  return (
    <nav aria-labelledby={titleId} className={cn("flex min-h-0 flex-col gap-3 text-sm", className)}>
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 pl-2">
        <h2 id={titleId} className="text-sm text-muted-foreground">
          Canopy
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
                aria-label="Open in Canopy"
                title="Open in Canopy"
              >
                <CanopyIcon />
              </Link>
            ) : driver.featureRootId === undefined ? null : (
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId"
                params={{ rootId: driver.featureRootId }}
                aria-label="Open the feature in Canopy"
                title="Open the feature in Canopy"
              >
                <CanopyIcon />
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
      {panes === undefined ? (
        <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">{lineage}</div>
      ) : (
        <PanelTabs panes={panes} lineage={lineage} />
      )}
    </nav>
  );
}
