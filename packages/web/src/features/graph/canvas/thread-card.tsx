import type { GraphNode } from "@pi-canopy/shared/api/views";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { KeyboardEvent, MouseEvent, Ref } from "react";
import { statusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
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

/** FR-13: shown only when N > 0 and the thread is not Done. */
export function unblocksCount(node: Pick<GraphNode, "unblocks" | "status">): number {
  return node.status.kind === "done" ? 0 : node.unblocks;
}

/**
 * React Flow sets `pointer-events: none` on nodes that are not selectable or draggable, so the
 * card turns pointer events back on for itself.
 *
 * One thread on the canvas (FR-14): kind label, status chip, two-line title, footer and
 * `unblocks N`. A real button (§8), so click, Enter and Space open the chat.
 */
export function ThreadCard({
  node,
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
  const unblocks = unblocksCount(node);
  const tone = statusTone(node.status);
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    onActions();
  };
  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={tabbable ? 0 : -1}
      aria-label={threadAriaLabel(node)}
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
        "transition-[opacity,border-color,box-shadow,background-color] duration-150 ease-out",
        "hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50",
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
        <span className="shrink-0 font-semibold tracking-wider text-muted-foreground">
          {node.label}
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
