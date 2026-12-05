import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { toRows } from "@/features/chat/transcript/transcript-model";
import type { GraphSync } from "@/features/sync/graph-store";
import { useThreadSync } from "@/features/sync/sync-provider";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import type { TodoItem, TodoStatus } from "@pi-canopy/shared/todos/todo";
import { CheckIcon, ChevronRightIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { checklistOf, childrenOf, isFinished, liveTodos } from "./checklist-model";

const COLLAPSED_KEY = "pi-canopy.thread-panel.checklist-collapsed.";

function readCollapsed(threadId: string): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY + threadId) === "1";
  } catch {
    return false;
  }
}

/** Open or collapsed, remembered per thread on this device (SP-9); open the first time. */
function useRememberedOpen(threadId: string) {
  const [open, setOpen] = useState(() => !readCollapsed(threadId));
  const change = (next: boolean) => {
    try {
      if (next) localStorage.removeItem(COLLAPSED_KEY + threadId);
      else localStorage.setItem(COLLAPSED_KEY + threadId, "1");
    } catch {
      // Storage full or blocked: it still toggles, it is just not remembered.
    }
    setOpen(next);
  };
  return [open, change] as const;
}

function Shell({
  threadId,
  aside,
  children,
}: {
  threadId: string;
  aside: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useRememberedOpen(threadId);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-1.5 px-2">
      <CollapsibleTrigger className="section-label -mx-2 flex items-center gap-1 rounded-md px-2 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 transition-transform duration-150", open && "rotate-90")}
        />
        <span className="flex-1">Checklist</span>
        <span className="font-mono tracking-normal normal-case tabular-nums">{aside}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

const STATUS_LABELS = {
  pending: "Pending",
  in_progress: "In progress",
  done: "Done",
} as const satisfies Record<TodoStatus, string>;

function StatusIcon({ status }: { status: TodoStatus }) {
  switch (status) {
    case "done":
      return (
        <CheckIcon
          aria-hidden
          className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
        />
      );
    case "in_progress":
      return <CircleDotIcon aria-hidden className="size-3.5 shrink-0 text-primary" />;
    case "pending":
      return <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />;
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

function TodoList({ items }: { items: readonly TodoItem[] }) {
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item, index) => (
        // The list has no ids; the agent resends it whole, so position is the identity.
        <li key={index} className="flex items-start gap-1.5 text-xs">
          <span className="mt-0.5">
            <StatusIcon status={item.status} />
          </span>
          <span
            className={cn(
              "min-w-0 flex-1 wrap-anywhere",
              item.status === "done" && "text-muted-foreground line-through",
              item.status === "in_progress" && "font-medium",
            )}
          >
            {item.content}
          </span>
          <span className="sr-only">{STATUS_LABELS[item.status]}</span>
        </li>
      ))}
    </ul>
  );
}

function BuildChecklist({
  threadId,
  stored,
}: {
  threadId: string;
  stored: readonly TodoItem[] | null | undefined;
}) {
  const sync = useThreadSync(threadId);
  const transcript = useStore(sync.store, (state) => state.items);
  const live = useMemo(() => liveTodos(toRows(transcript)), [transcript]);
  const items = checklistOf(live, stored);
  if (items.length === 0) return null;
  const done = items.filter((item) => item.status === "done").length;
  return (
    <Shell threadId={threadId} aside={`${done}/${items.length}`}>
      <TodoList items={items} />
    </Shell>
  );
}

function ChildrenChecklist({ threadId, graph }: { threadId: string; graph: GraphSync }) {
  const nodes = useStore(graph.store, (state) => state.nodes);
  const children = useMemo(() => childrenOf(nodes.values(), threadId), [nodes, threadId]);
  if (children.length === 0) return null;
  const finished = children.filter(isFinished).length;
  return (
    <Shell threadId={threadId} aside={`${finished}/${children.length}`}>
      <ul className="flex flex-col gap-1">
        {children.map((child: GraphNode) => (
          <li key={child.id} className="flex items-center gap-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">
              {child.number === undefined ? null : (
                <span className="mr-1 font-mono text-muted-foreground tabular-nums">
                  #{child.number}
                </span>
              )}
              {child.title}
            </span>
            <ThreadStatusChip status={child.status} className="shrink-0" />
          </li>
        ))}
      </ul>
    </Shell>
  );
}

/**
 * The Overview's Checklist (SP-9). A build node lists its latest `todo_write` items, live from the
 * transcript window, else from the stats; hidden while empty. A head or Discuss thread lists its
 * children with their status chips, from the graph; hidden without children.
 */
export function ChecklistSection({
  threadId,
  node,
  graph,
  stored,
}: {
  threadId: string;
  node: GraphNode | undefined;
  graph: GraphSync;
  /** The stats' list, from the whole history. */
  stored: readonly TodoItem[] | null | undefined;
}) {
  return node?.mode === "build" ? (
    <BuildChecklist threadId={threadId} stored={stored} />
  ) : (
    <ChildrenChecklist threadId={threadId} graph={graph} />
  );
}
