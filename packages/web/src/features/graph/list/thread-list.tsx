import { Link } from "@tanstack/react-router";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import type { GraphSync } from "@/features/sync/graph-store";
import { useGraphState } from "@/features/sync/sync-provider";
import { numberHint } from "@/features/threads/node-tag";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import { NONE_STARTED, type StartedBy } from "@/features/threads/started-by";
import { activeFilterCount, type ThreadFilter } from "../filter/filter";
import { NoThreadsMatch, NoThreadsYet } from "../graph-empty";
import { isPaused, threadAriaLabel, threadFooter, unblocksCount } from "../canvas/thread-card";
import { WorkedTime } from "../worked-time";
import { threadListRows, type ThreadListRow } from "./thread-list-rows";

/** Indent per tree level, capped so a deep chain still leaves room for the title on a phone. */
const INDENT_REM = 1;
const MAX_INDENT_LEVELS = 8;

/** The row's accessible name: the card's, plus what a sighted reader sees on the row. */
function rowLabel({
  node,
  waitsOn,
  stuckWith,
  matched,
}: Pick<ThreadListRow, "node" | "waitsOn" | "stuckWith" | "matched">): string {
  const unblocks = unblocksCount(node);
  return [
    threadAriaLabel(node),
    threadFooter(node),
    ...(unblocks > 0 ? [`unblocks ${unblocks}`] : []),
    ...(isPaused(node) ? ["paused, because a node it needs is dropped"] : []),
    ...(stuckWith === "" ? [] : [`stuck with ${stuckWith}`]),
    ...(waitsOn.length > 0 ? [`waits on ${waitsOn.join(", ")}`] : []),
    ...(node.startedEarly === true ? ["started early"] : []),
    ...(node.nodeLabel === undefined || node.label === "HEAD" ? [] : [`ID ${node.nodeLabel}`]),
    ...(matched ? [] : ["doesn't match the filter"]),
  ].join(", ");
}

const NO_ROOTS: ReadonlySet<string> = new Set();

/**
 * The graph as an indented list (W8, §8): the accessible alternative to the canvas, and the
 * default on phones. One link per thread, indented by depth. Up and Down move between rows,
 * Home and End jump to the ends, Enter opens the chat. Rows outside the filter are left out,
 * except ancestors that place a match in the tree, which are muted.
 */
export function ThreadList({
  graph,
  filter,
  hiddenRoots = NO_ROOTS,
  started = NONE_STARTED,
  onClearFilter,
  onCreateRoot,
  onShowFinished,
}: {
  graph: GraphSync;
  filter: ThreadFilter;
  /** Roots whose threads are left out (archived, merged, closed). */
  hiddenRoots?: ReadonlySet<string>;
  /** Sessions shown under the one that started them. */
  started?: StartedBy;
  onClearFilter?: () => void;
  /** The empty list's action. */
  onCreateRoot?: () => void;
  /** Set when only finished sessions are left out of an empty list. */
  onShowFinished?: () => void;
}) {
  const loaded = useGraphState(graph, (s) => s.loaded);
  const error = useGraphState(graph, (s) => s.error);
  const allNodes = useGraphState(graph, (s) => s.nodes);
  const allEdges = useGraphState(graph, (s) => s.edges);
  const nodes = useMemo(
    () =>
      hiddenRoots.size === 0
        ? allNodes
        : new Map([...allNodes].filter(([, node]) => !hiddenRoots.has(node.rootId))),
    [allNodes, hiddenRoots],
  );
  const edges = useMemo(
    () =>
      hiddenRoots.size === 0
        ? allEdges
        : new Map(
            [...allEdges].filter(([, edge]) => nodes.has(edge.source) && nodes.has(edge.target)),
          ),
    [allEdges, nodes, hiddenRoots],
  );
  const rows = useMemo(
    () => threadListRows(nodes, edges.values(), filter, started),
    [nodes, edges, filter, started],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  if (error !== undefined) {
    return (
      <Alert variant="destructive" className="m-4 w-auto self-start">
        <AlertTitle>Couldn't load the graph</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!loaded) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Loading threads…
      </div>
    );
  }
  if (rows.length === 0) {
    return nodes.size > 0 && activeFilterCount(filter) > 0 ? (
      <NoThreadsMatch onClear={onClearFilter} />
    ) : (
      <NoThreadsYet onCreateRoot={onCreateRoot} onShowFinished={onShowFinished} />
    );
  }

  // The tab stop: the last focused row while it is listed, else the first row.
  const tabStop = rows.some((row) => row.node.id === activeId) ? activeId : rows[0]?.node.id;

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const links = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>("a[data-row]") ?? [])];
    const from = links.findIndex((link) => link === document.activeElement);
    if (from === -1) return;
    const to =
      event.key === "ArrowDown"
        ? Math.min(from + 1, links.length - 1)
        : event.key === "ArrowUp"
          ? Math.max(from - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? links.length - 1
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    links[to]?.focus();
  };

  return (
    // The page scrolls the list at every width: nothing above it has a fixed height. As a scroll
    // container with contained overscroll it would keep every swipe and wheel from the page.
    <div className="flex-1">
      {/* Arrow keys move between the row links (roving tabindex); the list only delegates them. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <ul
        ref={listRef}
        aria-label="Threads"
        className="flex flex-col gap-px p-1.5"
        onKeyDown={onKeyDown}
      >
        {rows.map(({ node, depth, waitsOn, pausedOn, stuckWith, matched }) => {
          const unblocks = unblocksCount(node);
          return (
            <li key={node.id}>
              <Link
                from="/p/$projectId"
                to="/p/$projectId/r/$rootId/t/$threadId"
                params={{ rootId: node.rootId, threadId: node.id }}
                data-row=""
                data-matched={matched}
                tabIndex={node.id === tabStop ? 0 : -1}
                onFocus={() => setActiveId(node.id)}
                aria-label={rowLabel({ node, waitsOn, stuckWith, matched })}
                style={{
                  paddingLeft: `calc(0.75rem + ${Math.min(depth, MAX_INDENT_LEVELS) * INDENT_REM}rem)`,
                }}
                className={cn(
                  "relative flex min-h-11 flex-col gap-1 rounded-lg py-2 pr-3 outline-none",
                  "hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50",
                  "[-webkit-tap-highlight-color:transparent]",
                  !matched && "opacity-50",
                )}
              >
                {depth > 0 ? (
                  <span
                    aria-hidden
                    className="absolute inset-y-1 w-px bg-border"
                    style={{
                      left: `calc(0.25rem + ${Math.min(depth, MAX_INDENT_LEVELS) * INDENT_REM}rem)`,
                    }}
                  />
                ) : null}
                {/* On a deep row of a phone the status goes below, so the ID and title keep room. */}
                <span aria-hidden className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1">
                  {/* Fixed width, so HEAD, THREAD and DRAFT rows start their titles in line. */}
                  <span className="w-14 shrink-0 truncate pt-0.5 text-xs leading-4 font-medium tracking-wide text-muted-foreground">
                    {node.label}
                  </span>
                  {/* Two lines, as on the canvas; `dir="auto"` clamps a right-to-left title
                      from its own start. */}
                  <span
                    dir="auto"
                    className="line-clamp-2 min-w-28 flex-1 text-start text-sm leading-5 font-medium [overflow-wrap:anywhere]"
                    title={node.title}
                  >
                    {node.nodeLabel === undefined || node.label === "HEAD" ? null : (
                      <span
                        title={numberHint(node)}
                        className="font-mono text-xs font-normal whitespace-nowrap text-muted-foreground"
                      >
                        {node.nodeLabel}{" "}
                      </span>
                    )}
                    {node.title}
                  </span>
                  <ThreadStatusChip
                    status={node.status}
                    sleep={node.sleep}
                    className="ms-auto h-5 max-w-36 shrink-0 truncate text-xs"
                  />
                </span>
                <span
                  aria-hidden
                  className="flex min-w-0 items-center justify-between gap-2 ps-16 text-xs text-muted-foreground"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="truncate">{threadFooter(node)}</span>
                    <WorkedTime work={node.work} />
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {node.startedEarly === true ? (
                      <span className="font-medium text-foreground">started early</span>
                    ) : null}
                    {unblocks > 0 ? (
                      <span className="font-medium text-primary">unblocks {unblocks}</span>
                    ) : null}
                  </span>
                </span>
                {stuckWith === "" ? null : (
                  <span aria-hidden className="ps-16 text-xs text-foreground">
                    Stuck with {stuckWith}
                  </span>
                )}
                {waitsOn.length > 0 ? (
                  <span
                    aria-hidden
                    title={waitsOn.join("\n")}
                    className={cn(
                      "ps-16 text-xs",
                      isPaused(node) ? "text-foreground" : "truncate text-muted-foreground",
                    )}
                  >
                    {isPaused(node) ? "Paused, needs a dropped node: " : "Waits on: "}
                    {(isPaused(node) ? pausedOn : waitsOn).join(", ")}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
