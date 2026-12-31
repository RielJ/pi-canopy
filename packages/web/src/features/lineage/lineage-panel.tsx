import { ResponsivePanel, usePanelState, type PanelState } from "@/components/ui/responsive-panel";
import { useGraphState, useGraphSubscription } from "@/features/sync/sync-provider";
import { statusTone, ThreadStatusChip } from "@/features/threads/status-chip";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { cn } from "@/lib/utils";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { CanopyIcon } from "@/lib/icons/canopy-icons";
import { Link } from "@tanstack/react-router";
import { CheckIcon, LinkIcon, XIcon } from "lucide-react";
import { Fragment, useId, useMemo, useState, type ReactNode } from "react";
import {
  dependsOnOf,
  handsOverTo,
  linkCandidates,
  pullPrompts,
  siblingsOf,
  type WaitLink,
  waitsOnOf,
} from "./lineage";
import { PanelTabs, type ThreadPanes } from "@/features/thread-panel/panel-tabs";
import { DOT_TONE, ThreadLink } from "./lineage-list";
import { useDismissedPulls, usePatchDependsOn, usePullSummary } from "./queries";

/** The panel's open state and the control focus returns to when it closes. */
export type LineagePanelState = PanelState;

export const useLineagePanel = usePanelState;

/**
 * W10.2 Lineage & dependencies: the thread's path, its fork siblings, Pull prompts for finished
 * ones, the threads it waits on (removable, plus a search to link one more), and a way into the
 * graph. A popover anchored over `children` (the composer's fork chip) on a
 * wide screen, or over the control that opened it when there is no chip (the Graph section shows
 * instead); a bottom sheet on a phone. Closing returns focus to the control that opened it.
 */
export function LineagePanel({
  panel,
  rootId,
  threadId,
  path,
  pulledFrom,
  children,
  panes,
}: {
  panel: LineagePanelState;
  rootId: string;
  threadId: string;
  /** Root → current thread, from the root graph topic. */
  path: readonly TreeNode[];
  /** Threads whose summaries this one pulled (`ThreadHeader.pulledFrom`). */
  pulledFrom: readonly string[];
  children?: ReactNode;
  /** The thread's Overview and Files panes; when given, they show as tabs next to Lineage. */
  panes?: ThreadPanes;
}) {
  const lineage = (
    <LineageBody rootId={rootId} threadId={threadId} path={path} pulledFrom={pulledFrom} />
  );
  return (
    <ResponsivePanel
      panel={panel}
      title="Lineage & dependencies"
      description="Where this thread sits in its root and what it waits on."
      anchor={children ?? "trigger"}
    >
      {panes === undefined ? (
        lineage
      ) : (
        <PanelTabs panes={panes} lineage={lineage} opensOn="lineage" />
      )}
    </ResponsivePanel>
  );
}

function LineageBody({
  rootId,
  threadId,
  path,
  pulledFrom,
}: {
  rootId: string;
  threadId: string;
  path: readonly TreeNode[];
  pulledFrom: readonly string[];
}) {
  const graph = useGraphSubscription(rootId);
  const nodes = useGraphState(graph, (state) => state.nodes);
  const edges = useGraphState(graph, (state) => state.edges);
  const siblings = useMemo(() => siblingsOf(nodes, threadId), [nodes, threadId]);
  const waitsOn = useMemo(() => waitsOnOf(nodes, edges, threadId), [nodes, edges, threadId]);
  const handsOver = useMemo(() => handsOverTo(nodes, edges, threadId), [nodes, edges, threadId]);
  const dependsOn = useMemo(() => dependsOnOf(edges, threadId), [edges, threadId]);
  const { dismissed, dismiss } = useDismissedPulls(threadId);
  const prompts = useMemo(
    () => pullPrompts({ nodes, edges, threadId, pulledFrom, dismissed }),
    [nodes, edges, threadId, pulledFrom, dismissed],
  );
  const patch = usePatchDependsOn(threadId);
  const patchId = useRequestId();
  const saveDependsOn = (next: string[], onDone?: () => void) => {
    patch.mutate({ dependsOn: next, requestId: patchId(next) }, { onSuccess: onDone });
  };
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
      {prompts.length === 0 ? null : (
        <PullPrompts threadId={threadId} prompts={prompts} onDismiss={dismiss} />
      )}
      <Section title="Waits on">
        {waitsOn.length === 0 ? (
          <p className="text-muted-foreground">Waits on no other thread.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {waitsOn.map(({ node, note }) => (
              <li key={node.id} className="flex min-w-0 items-center gap-2">
                <LinkAndNote node={node} note={note} />
                <ThreadStatusChip status={node.status} className="shrink-0" />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${node.title}`}
                  disabled={patch.isPending}
                  className="shrink-0 pointer-coarse:size-11"
                  onClick={() => saveDependsOn(dependsOn.filter((id) => id !== node.id))}
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <LinkDependency
          candidates={linkCandidates(nodes, threadId, dependsOn)}
          pending={patch.isPending}
          onPick={(id, onDone) => saveDependsOn([...dependsOn, id], onDone)}
          onOpenChange={() => patch.reset()}
        />
        {patch.isError ? (
          <p role="alert" className="text-destructive">
            {errorMessage(patch.error)}
          </p>
        ) : null}
      </Section>
      {handsOver.length === 0 ? null : (
        <Section title="Hands over to">
          <ul className="flex flex-col gap-1">
            {handsOver.map(({ node, note }) => (
              <li key={node.id} className="flex min-w-0 items-center gap-2">
                <LinkAndNote node={node} note={note} />
                <ThreadStatusChip status={node.status} className="shrink-0" />
              </li>
            ))}
          </ul>
        </Section>
      )}
      <div className="flex justify-end">
        <Button asChild variant="outline" className="pointer-coarse:h-11">
          <Link
            from="/p/$projectId"
            to="/p/$projectId/r/$rootId"
            params={{ rootId }}
            search={{ focus: threadId }}
          >
            <CanopyIcon data-icon="inline-start" />
            Open in Tree
          </Link>
        </Button>
      </div>
    </>
  );
}

/** A thread, and under it what the wait is for. */
function LinkAndNote({ node, note }: WaitLink) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <ThreadLink node={node} className="truncate" />
      {note === undefined ? null : (
        <span className="text-xs break-words text-muted-foreground">{note}</span>
      )}
    </div>
  );
}

/** "X" finished — pull its summary? with Pull and Dismiss, one row per Done sibling or dependency. */
function PullPrompts({
  threadId,
  prompts,
  onDismiss,
}: {
  threadId: string;
  prompts: readonly TreeNode[];
  onDismiss: (fromThreadId: string) => void;
}) {
  const pull = usePullSummary(threadId);
  const pullId = useRequestId();
  return (
    <ul aria-label="Pull prompts" className="flex flex-col gap-2">
      {prompts.map((node) => (
        <li
          key={node.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/40 px-3 py-2"
        >
          <p className="min-w-0 flex-1 break-words">
            <span className="font-medium">“{node.title}”</span> finished — pull its summary?
          </p>
          <div className="flex shrink-0 gap-2">
            <Button
              size="sm"
              className="pointer-coarse:h-11"
              aria-label={`Pull ${node.title}`}
              disabled={pull.isPending && pull.variables.fromThreadId === node.id}
              onClick={() => pull.mutate({ fromThreadId: node.id, requestId: pullId(node.id) })}
            >
              Pull
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-11"
              aria-label={`Dismiss ${node.title}`}
              onClick={() => onDismiss(node.id)}
            >
              Dismiss
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * "Link a thread this waits on…": opens a search over `candidates`; picking one saves it and
 * closes the search. A refused link (a cycle) keeps the search open with the error under it.
 */
function LinkDependency({
  candidates,
  pending,
  onPick,
  onOpenChange,
}: {
  candidates: readonly TreeNode[];
  pending: boolean;
  onPick: (id: string, onDone: () => void) => void;
  onOpenChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    onOpenChange();
  };
  if (!open) {
    return (
      <Button
        variant="outline"
        size="sm"
        className="self-start pointer-coarse:h-11"
        onClick={() => toggle(true)}
      >
        <LinkIcon data-icon="inline-start" />
        Link a thread this waits on…
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Command label="Link a thread this waits on" className="rounded-lg border">
        <CommandInput
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the user opened the link picker to search.
          autoFocus
          placeholder="Search threads in this root…"
        />
        <CommandList>
          <CommandEmpty>No thread to link.</CommandEmpty>
          {candidates.map((node) => (
            <CommandItem
              key={node.id}
              value={node.id}
              keywords={[node.title]}
              disabled={pending}
              className="pointer-coarse:min-h-11"
              onSelect={() => onPick(node.id, () => toggle(false))}
            >
              <span className="min-w-0 flex-1 truncate">{node.title}</span>
              <ThreadStatusChip status={node.status} className="shrink-0" />
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      <Button variant="ghost" size="sm" className="self-start" onClick={() => toggle(false)}>
        Cancel
      </Button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="section-label">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Root › … › Parent, muted links, then the current thread in bold. Wraps instead of truncating. */
function PathList({ path }: { path: readonly TreeNode[] }) {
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

/** A sibling as a pill: a check when Done, else a status dot; the status is in the label too. */
function SiblingChip({ node }: { node: TreeNode }) {
  const tone = statusTone(node.status);
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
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
