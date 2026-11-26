import type { GraphNode } from "@pi-canopy/shared/api/views";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { KeyboardEvent, MouseEvent, Ref } from "react";
import { statusTone } from "@/features/threads/status-chip";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { cn } from "@/lib/utils";
import type { CardTask } from "./card-task";
import type { Emphasis } from "./graph-context";
import { CARD_HEIGHT, CARD_WIDTH } from "../layout/layout";

const LABEL_WORD: Record<GraphNode["label"], string> = {
  HEAD: "Head",
  DRAFT: "Draft",
  THREAD: "Thread",
};

/** §8: "<kind> <title>, <status>". */
export function threadAriaLabel(node: Pick<GraphNode, "label" | "title" | "status">): string {
  return `${LABEL_WORD[node.label]} ${node.title}, ${formatThreadStatus(node.status)}`;
}

/** FR-14 footer: `<mode> · <model>` in lower case, or `Thread` / `TaskCard` for a draft. */
export function threadFooter(node: Pick<GraphNode, "label" | "mode" | "modelShortName">): string {
  if (node.label === "DRAFT") return node.mode === "build" ? "TaskCard" : "Thread";
  const mode = node.mode === "build" ? "build" : "discuss";
  return node.modelShortName === null ? mode : `${mode} · ${node.modelShortName}`;
}

/**
 * FR-13: shown only when N > 0 and the thread is not Done. Tracker FR-G2: a thread that has taken
 * a task shows the task's count instead, when that is above 0.
 */
export function unblocksCount(
  node: Pick<GraphNode, "unblocks" | "status">,
  task?: Pick<CardTask, "unblocks">,
): number {
  if (task !== undefined && task.unblocks > 0) return task.unblocks;
  return node.status.kind === "done" ? 0 : node.unblocks;
}

/** The card's accessible name: §8's label, then the task's kind and "unblocks N". */
function cardAriaLabel(
  node: Pick<GraphNode, "label" | "title" | "status">,
  task: CardTask | undefined,
  unblocks: number,
): string {
  return [
    threadAriaLabel(node),
    ...(task === undefined ? [] : [`${KIND_LABELS[task.kind]} task`]),
    ...(unblocks > 0 ? [`unblocks ${unblocks}`] : []),
  ].join(", ");
}

/**
 * React Flow sets `pointer-events: none` on nodes that are not selectable or draggable, so the
 * card turns pointer events back on for itself.
 *
 * One thread on the canvas (FR-14): kind label, status chip, two-line title, footer and
 * `unblocks N`. A thread that has taken a task shows its kind beside the label (tracker FR-G2).
 * A real button (§8), so click, Enter and Space open the chat.
 */
export function ThreadCard({
  node,
  task,
  emphasis,
  tabbable,
  focused = false,
  buttonRef,
  onOpen,
  onActions,
  onKeyDown,
  onHighlight,
}: {
  node: GraphNode;
  /** The task the thread has taken, from the live task list. Absent: none, or not loaded. */
  task?: CardTask;
  emphasis: Emphasis;
  tabbable: boolean;
  /** The URL's `?focus=` thread: ringed and `aria-current`. */
  focused?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onOpen(): void;
  onActions(): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void;
  onHighlight(on: boolean): void;
}) {
  const unblocks = unblocksCount(node, task);
  const tone = statusTone(node.status);
  const KindIcon = task === undefined ? null : KIND_ICONS[task.kind];
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    onActions();
  };
  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={tabbable ? 0 : -1}
      aria-label={cardAriaLabel(node, task, unblocks)}
      data-emphasis={emphasis}
      aria-current={focused ? "true" : undefined}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onMouseEnter={() => onHighlight(true)}
      onMouseLeave={() => onHighlight(false)}
      onFocus={() => onHighlight(true)}
      onBlur={() => onHighlight(false)}
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT, pointerEvents: "auto" }}
      className={cn(
        "flex cursor-pointer flex-col gap-1 rounded-lg border bg-card px-3 py-2 text-left text-card-foreground outline-none",
        "transition-[opacity,border-color,box-shadow,background-color,scale] duration-150 ease-out motion-reduce:transition-none",
        // FR-G7: the hovered card scales up about 3%; nothing else dims.
        "hover:scale-[1.03] hover:bg-muted/50 focus-visible:scale-[1.03] focus-visible:ring-3 focus-visible:ring-ring/50",
        // Needs you: an orange border, as on the edges into the card. Dimmed, the border fades
        // with the card and drops its glow, so it doesn't compete with the focused lineage.
        tone === "attention"
          ? emphasis === "dim"
            ? "border-status-attention/40"
            : "border-status-attention shadow-[0_0_0_1px_var(--status-attention)]"
          : emphasis === "lit"
            ? "border-foreground/40"
            : "border-border",
        emphasis === "dim" && "opacity-35",
        // `?focus=`: a primary ring outside the border, so a Needs-you border still shows.
        focused && "ring-2 ring-primary ring-offset-2 ring-offset-background",
      )}
    >
      <span className="flex h-4 items-center justify-between gap-2 text-[10px] leading-4">
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <span className="font-semibold tracking-wider">{node.label}</span>
          {task === undefined || KindIcon === null ? null : (
            <span className="flex items-center gap-0.5 rounded-sm bg-muted px-1 font-medium text-foreground/80">
              <KindIcon aria-hidden className="size-2.5" />
              {KIND_LABELS[task.kind]}
            </span>
          )}
        </span>
        <span
          className={cn(
            "truncate",
            tone === "running" && "text-status-running",
            tone === "failed" && "text-destructive",
            tone !== "running" && tone !== "failed" && "text-muted-foreground",
          )}
        >
          {formatThreadStatus(node.status)}
        </span>
      </span>
      {/* `dir="auto"`: a right-to-left title reads and clamps from its own start. */}
      <span
        dir="auto"
        className="line-clamp-2 min-h-0 text-start text-[13px] leading-[18px] font-semibold text-foreground"
      >
        {node.title}
      </span>
      <span className="mt-auto flex items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground">
        <span className="truncate">{threadFooter(node)}</span>
        {unblocks > 0 ? (
          <span className="shrink-0 font-semibold text-primary">unblocks {unblocks}</span>
        ) : null}
      </span>
    </button>
  );
}
