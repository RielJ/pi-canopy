import { ResponsivePanel, usePanelState, type PanelState } from "@/components/ui/responsive-panel";
import { useGraphState, useGraphSubscription } from "@/features/sync";
import { statusTone, ThreadStatusChip } from "@/features/threads";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatThreadStatus, type GraphNode } from "@pi-canopy/shared";
import { Link } from "@tanstack/react-router";
import { CheckIcon, NetworkIcon } from "lucide-react";
import { Fragment, useId, useMemo, type ReactNode } from "react";
import { siblingsOf, waitsOnOf } from "./lineage";

/** The panel's open state and the control focus returns to when it closes. */
export type LineagePanelState = PanelState;

export const useLineagePanel = usePanelState;

/**
 * W10.2 Lineage & dependencies: the thread's path, its fork siblings, the threads it waits on,
 * and a way into the graph. A popover anchored over `children` (the composer's fork chip) on a
 * wide screen; a bottom sheet on a phone. Closing returns focus to the control that opened it.
 */
export function LineagePanel({
  panel,
  rootId,
  threadId,
  path,
  children,
}: {
  panel: LineagePanelState;
  rootId: string;
  threadId: string;
  /** Root → current thread, from the root graph topic. */
  path: readonly GraphNode[];
  children: ReactNode;
}) {
  return (
    <ResponsivePanel
      panel={panel}
      title="Lineage & dependencies"
      description="Where this thread sits in its root and what it waits on."
      anchor={children}
    >
      <LineageBody rootId={rootId} threadId={threadId} path={path} />
    </ResponsivePanel>
  );
}

function LineageBody({
  rootId,
  threadId,
  path,
}: {
  rootId: string;
  threadId: string;
  path: readonly GraphNode[];
}) {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const edges = useGraphState(graph, (state) => state.edges);
  const siblings = useMemo(() => siblingsOf(nodes, threadId), [nodes, threadId]);
  const waitsOn = useMemo(() => waitsOnOf(nodes, edges, threadId), [nodes, edges, threadId]);
  return (
    <>
      <Section title="Path">
        <PathList path={path} />
      </Section>
      <Section
        title={
          siblings.nodes.length === 0
            ? "Siblings"
            : `Siblings · ${siblings.done}/${siblings.nodes.length} done`
        }
      >
        {siblings.nodes.length === 0 ? (
          <p className="text-muted-foreground">No siblings: this thread is not in a fork.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {siblings.nodes.map((node) => (
              <li key={node.id} className="min-w-0">
                <SiblingChip node={node} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Waits on">
        {waitsOn.length === 0 ? (
          <p className="text-muted-foreground">Waits on no other thread.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {waitsOn.map((node) => (
              <li key={node.id} className="flex min-w-0 items-center gap-2">
                <ThreadLink node={node} className="min-w-0 flex-1 truncate" />
                <ThreadStatusChip status={node.status} className="shrink-0" />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div className="flex justify-end">
        <Button asChild variant="outline" className="pointer-coarse:h-11">
          <Link to="/r/$rootId" params={{ rootId }} search={{ focus: threadId }}>
            <NetworkIcon data-icon="inline-start" />
            Open in graph
          </Link>
        </Button>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

const LINK =
  "rounded-sm underline-offset-4 outline-none hover:text-primary hover:underline focus-visible:text-primary focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center";

function ThreadLink({ node, className }: { node: GraphNode; className?: string }) {
  return (
    <Link
      to="/r/$rootId/t/$threadId"
      params={{ rootId: node.rootId, threadId: node.id }}
      className={cn(LINK, className)}
    >
      {node.title}
    </Link>
  );
}

/** Root › … › Parent, muted links, then the current thread in bold. Wraps instead of truncating. */
function PathList({ path }: { path: readonly GraphNode[] }) {
  const last = path.length - 1;
  if (last < 0) return <p className="text-muted-foreground">Loading the path…</p>;
  return (
    <ol className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 break-words">
      {path.map((node, index) => (
        <Fragment key={node.id}>
          {index === 0 ? null : (
            <li aria-hidden className="text-muted-foreground/70">
              ›
            </li>
          )}
          <li className="min-w-0">
            {index === last ? (
              <span aria-current="page" className="font-semibold text-foreground">
                {node.title}
              </span>
            ) : (
              <ThreadLink node={node} className="text-muted-foreground" />
            )}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

const SIBLING_TONE = {
  running: "border-status-running/40 text-status-running",
  attention: "border-status-attention/40 text-status-attention",
  done: "border-status-done/50 text-status-done",
  failed: "border-status-failed/40 text-status-failed",
  neutral: "border-border text-foreground",
} as const;

const DOT_TONE = {
  running: "bg-status-running",
  attention: "bg-status-attention",
  done: "bg-status-done",
  failed: "bg-status-failed",
  neutral: "bg-status-neutral",
} as const;

/** A sibling as a pill: a check when Done, else a status dot; the status is in the label too. */
function SiblingChip({ node }: { node: GraphNode }) {
  const tone = statusTone(node.status);
  return (
    <Link
      to="/r/$rootId/t/$threadId"
      params={{ rootId: node.rootId, threadId: node.id }}
      data-tone={tone}
      className={cn(
        "inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-3 outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11",
        SIBLING_TONE[tone],
      )}
    >
      {tone === "done" ? (
        <CheckIcon aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[tone])} />
      )}
      <span className="truncate">{node.title}</span>
      <span className="sr-only">, {formatThreadStatus(node.status)}</span>
    </Link>
  );
}
