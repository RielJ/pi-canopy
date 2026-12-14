import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { ThreadState } from "@/features/sync/thread-store";
import { BranchBrief } from "@/features/plans/branch-brief";
import { cn } from "@/lib/utils";
import { ArrowDownIcon, ListTreeIcon, PanelLeftCloseIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore, type StoreApi } from "zustand";
import { rowsSelectorFor } from "./rows-selector";
import {
  activeOutlineItem,
  hasOutline,
  outlineItems,
  outlineOf,
  type OutlineItem,
} from "./transcript-model";
import { useRequiredNav, type TranscriptNav } from "./scroll/transcript-nav";

/** Whether the thread's outline lists anything yet; the desktop sidebar stays closed until it does. */
export function useHasOutline(store: StoreApi<ThreadState>): boolean {
  const rows = useStore(store, rowsSelectorFor(store));
  return useMemo(() => hasOutline(rows), [rows]);
}

/**
 * The node's job while its outline is empty: a build node works one long turn of tool calls, so
 * its brief is the one thing worth reading beside the transcript until it replies.
 */
function OutlineBrief({ brief }: { brief: string }) {
  const headingId = useId();
  return (
    // A group, not a region: the page already has a "Brief" region (the draft branch's brief), and
    // two landmarks with one name cannot be told apart.
    <div role="group" aria-labelledby={headingId} className="flex min-w-0 flex-col gap-1 px-2">
      <h3 id={headingId} className="section-label">
        Brief
      </h3>
      <div className="min-w-0 text-small [overflow-wrap:anywhere]">
        <BranchBrief brief={brief} />
      </div>
    </div>
  );
}

/** Runs an outline move: right away in the sidebar, after the sheet closes on a phone. */
type Navigate = (move: () => void) => void;

const runNow: Navigate = (move) => move();

/** Left padding per indent step: the user's line, the reply's line, then each heading level. */
const INDENT = ["pl-2", "pl-4", "pl-6", "pl-8", "pl-10", "pl-12", "pl-14"] as const;

function indentOf(depth: number): string {
  return INDENT[Math.min(depth, INDENT.length - 1)] ?? "pl-2";
}

const ITEM_CLASS =
  "flex min-h-7 w-full items-center rounded-md py-1 pr-2 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-10";

function LatestButton({ nav, onNavigate }: { nav: TranscriptNav; onNavigate: Navigate }) {
  return (
    <button
      type="button"
      className={cn(ITEM_CLASS, "mt-3 gap-1.5 pl-2 text-small text-muted-foreground")}
      onClick={() => onNavigate(nav.scrollToLatest)}
    >
      <ArrowDownIcon aria-hidden className="size-3.5 shrink-0" />
      Latest
    </button>
  );
}

/** Where an outline line takes the reader: a heading itself, or the top of its message. */
function moveOf(nav: TranscriptNav, item: OutlineItem): () => void {
  if (item.kind === "heading") {
    return () => nav.scrollToHeading({ row: item.row, key: item.key, index: item.index });
  }
  return () => nav.scrollToRow(item.row);
}

/**
 * The thread's outline (FR-31), a tree with no role labels: each user message is a top-level line
 * (two lines at most), the reply's first line sits one step in, and the reply's markdown headings
 * nest one step per heading level, numbering kept as written. The one line whose section is at the
 * top of the transcript (a heading, a reply or a message) is marked in the accent, and
 * "↓ Latest" ends the list. Each turn lists only its final reply (and any question or plan on the
 * way), never the progress notes and tool calls between. It reads the same cached rows as the transcript, so a streamed token
 * (which changes no row) re-renders nothing here, and only finished messages are lexed for
 * headings.
 */
export function Outline({
  store,
  title = true,
  onNavigate = runNow,
  onCollapse,
  brief,
}: {
  store: StoreApi<ThreadState>;
  /** The node's brief, shown in place of the list until the thread has something to outline. */
  brief?: string;
  /** False inside the phone sheet, whose own title names it. */
  title?: boolean;
  onNavigate?: Navigate;
  /** Shows the collapse button next to the title (the desktop sidebar). */
  onCollapse?: () => void;
}) {
  const nav = useRequiredNav();
  const rows = useStore(store, rowsSelectorFor(store));
  const items = useMemo(() => outlineItems(outlineOf(rows)), [rows]);
  const topRow = useStore(nav.store, (state) => state.topRow);
  const headingsAbove = useStore(nav.store, (state) => state.headingsAbove);
  const activeKey = activeOutlineItem(items, { topRow, headingsAbove });
  const list = useRef<HTMLOListElement>(null);

  // Keep the marked entry visible as the transcript scrolls.
  useEffect(() => {
    if (activeKey === undefined) return;
    const item = list.current?.querySelector(`[data-outline-key="${CSS.escape(activeKey)}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  return (
    <nav aria-label="Outline" className="flex max-h-full min-h-0 flex-col gap-3 text-sm">
      {title ? (
        <div className="flex h-8 items-center justify-between gap-2 pl-2">
          <h2 className="text-sm text-muted-foreground">Outline</h2>
          {onCollapse === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label="Hide outline"
              onClick={onCollapse}
            >
              <PanelLeftCloseIcon />
            </Button>
          )}
        </div>
      ) : null}
      <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
        {items.length === 0 ? (
          brief === undefined ? (
            <p className="px-2 text-small text-muted-foreground">
              Nothing to outline yet. Your messages and the node's final replies show up here.
            </p>
          ) : (
            <OutlineBrief brief={brief} />
          )
        ) : (
          <ol ref={list} className="flex flex-col">
            {items.map((item) => {
              const active = item.id === activeKey;
              const user = item.kind === "user";
              return (
                <li
                  key={item.id}
                  data-outline-key={item.id}
                  className={user ? "mt-2.5 first:mt-0" : undefined}
                >
                  <button
                    type="button"
                    aria-current={active ? "location" : undefined}
                    title={item.label}
                    className={cn(
                      ITEM_CLASS,
                      indentOf(item.depth),
                      user
                        ? "text-small leading-snug text-foreground/90"
                        : "min-h-6 text-xs text-muted-foreground",
                      active && "text-primary",
                    )}
                    onClick={() => onNavigate(moveOf(nav, item))}
                  >
                    <span
                      className={cn(
                        "min-w-0",
                        user ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate",
                      )}
                    >
                      {item.label}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        <LatestButton nav={nav} onNavigate={onNavigate} />
      </div>
    </nav>
  );
}

/**
 * The outline on a phone: an icon button in the chat header that opens a left sheet, so it never
 * covers transcript text. A pick closes the sheet first, then scrolls.
 */
export function OutlineSheet({
  store,
  brief,
  className,
}: {
  store: StoreApi<ThreadState>;
  brief?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  // The sheet locks page scroll while open, so the move waits until it has closed.
  const pending = useRef<(() => void) | null>(null);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Outline"
          className={cn(
            "shrink-0 text-muted-foreground first:-ml-2 pointer-coarse:size-10",
            className,
          )}
        >
          <ListTreeIcon aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="w-[85%] max-w-xs gap-2 bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
        onCloseAutoFocus={() => {
          const move = pending.current;
          pending.current = null;
          if (move !== null) requestAnimationFrame(move);
        }}
      >
        <SheetHeader className="pb-0">
          <SheetTitle className="text-sm font-normal text-muted-foreground">Outline</SheetTitle>
          <SheetDescription className="sr-only">Jump to a message or heading.</SheetDescription>
        </SheetHeader>
        {/* Only the list scrolls: the title and the close button stay put while the sheet
            scrolls the active item into view. */}
        <div
          data-outline-scroller=""
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2"
        >
          <Outline
            store={store}
            brief={brief}
            title={false}
            onNavigate={(move) => {
              pending.current = move;
              setOpen(false);
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Floating over the transcript, just above the composer, while the reader is scrolled up:
 * "↓ Latest" on a band of page colour that fades upward, so scrolled text passes under the band,
 * never under a button. At the bottom nothing shows, so nothing covers the last message.
 */
export function JumpBar() {
  const nav = useRequiredNav();
  const atBottom = useStore(nav.store, (state) => state.atBottom);
  return (
    <div
      data-band={atBottom ? undefined : ""}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-full mx-auto flex w-full max-w-3xl items-center justify-center px-4 pb-2 [&>*]:pointer-events-auto",
        !atBottom && "bg-linear-to-t from-background from-65% to-transparent pt-5",
      )}
    >
      {atBottom ? null : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="rounded-full shadow-sm"
          onClick={nav.scrollToLatest}
        >
          <ArrowDownIcon aria-hidden />
          Latest
        </Button>
      )}
    </div>
  );
}
