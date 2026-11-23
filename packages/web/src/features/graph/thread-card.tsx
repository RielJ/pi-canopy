import { formatThreadStatus, type GraphNode } from "@pi-canopy/shared";
import type { KeyboardEvent, MouseEvent, Ref } from "react";
import { ThreadStatusChip } from "@/features/threads";
import { cn } from "@/lib/utils";
import type { Emphasis } from "./graph-context";
import { CARD_HEIGHT, CARD_WIDTH } from "./layout";

const LABEL_WORD: Record<GraphNode["label"], string> = {
  HEAD: "Head",
  DRAFT: "Draft",
  THREAD: "Thread",
};

/** §8: "<kind> <title>, <status>". */
export function threadAriaLabel(node: Pick<GraphNode, "label" | "title" | "status">): string {
  return `${LABEL_WORD[node.label]} ${node.title}, ${formatThreadStatus(node.status)}`;
}

/** FR-14 footer: `<mode> · <model>`, or `Thread` / `TaskCard` for a draft. */
export function threadFooter(node: Pick<GraphNode, "label" | "mode" | "modelShortName">): string {
  if (node.label === "DRAFT") return node.mode === "build" ? "TaskCard" : "Thread";
  const mode = node.mode === "build" ? "Build" : "Discuss";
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
  buttonRef,
  onOpen,
  onActions,
  onKeyDown,
  onHighlight,
}: {
  node: GraphNode;
  emphasis: Emphasis;
  tabbable: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onOpen(): void;
  onActions(): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void;
  onHighlight(on: boolean): void;
}) {
  const unblocks = unblocksCount(node);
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
      onClick={onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onMouseEnter={() => onHighlight(true)}
      onMouseLeave={() => onHighlight(false)}
      onFocus={() => onHighlight(true)}
      onBlur={() => onHighlight(false)}
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT, pointerEvents: "auto" }}
      className={cn(
        "flex cursor-pointer flex-col gap-1 rounded-lg border bg-card px-3 py-2 text-left text-card-foreground shadow-sm outline-none",
        "transition-[opacity,border-color] duration-150 ease-out",
        "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        node.label === "HEAD" && "border-primary/50",
        emphasis === "lit" && "border-foreground/40",
        emphasis === "dim" && "opacity-35",
      )}
    >
      <span className="flex h-5 items-center justify-between gap-2">
        <span className="text-[10px] font-semibold tracking-wider text-muted-foreground">
          {node.label}
        </span>
        <ThreadStatusChip status={node.status} className="h-5 max-w-40 truncate text-[11px]" />
      </span>
      <span className="line-clamp-2 min-h-0 text-[13px] leading-[18px] font-medium">
        {node.title}
      </span>
      <span className="mt-auto flex items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground">
        <span className="truncate">{threadFooter(node)}</span>
        {unblocks > 0 ? (
          <span className="shrink-0 font-medium text-foreground/80">unblocks {unblocks}</span>
        ) : null}
      </span>
    </button>
  );
}
