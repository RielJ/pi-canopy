import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { ThreadState } from "@/features/sync";
import { cn } from "@/lib/utils";
import { ArrowDownIcon, ListTreeIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore, type StoreApi } from "zustand";
import { rowsSelectorFor } from "./rows-selector";
import { outlineOf, type Heading, type OutlineEntry } from "./transcript-model";
import { useRequiredNav, type TranscriptNav } from "./transcript-nav";

/** Runs an outline move: right away in the sidebar, after the sheet closes on a phone. */
type Navigate = (move: () => void) => void;

const runNow: Navigate = (move) => move();

/** The entry holding row `topRow`: the last message that starts at or above it. */
function activeKeyOf(outline: readonly OutlineEntry[], topRow: number): string | undefined {
  let key: string | undefined;
  for (const entry of outline) {
    if (entry.row > topRow) break;
    key = entry.key;
  }
  return key ?? outline[0]?.key;
}

/** The headings listed under an entry: the first is dropped when it is already the label. */
function nestedHeadings(entry: OutlineEntry): readonly Heading[] {
  const [first, ...rest] = entry.headings;
  return first !== undefined && first.text === entry.label ? rest : entry.headings;
}

function LatestButton({ nav, onNavigate }: { nav: TranscriptNav; onNavigate: Navigate }) {
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate(nav.scrollToLatest)}>
      <ArrowDownIcon aria-hidden />
      Latest
    </Button>
  );
}

/** Heading indent by depth below the message's top level, at most three steps. */
const INDENT = ["pl-10", "pl-13", "pl-16", "pl-19"] as const;

const ITEM_CLASS =
  "flex min-h-8 w-full items-center rounded-md px-2 py-1 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * The thread's outline (FR-31): each message, its markdown headings, the message in view marked,
 * and "↓ Latest". It reads the same cached rows as the transcript, so a streamed token (which
 * changes no row) re-renders nothing here, and only finished messages are lexed for headings.
 */
export function Outline({
  store,
  title = true,
  onNavigate = runNow,
}: {
  store: StoreApi<ThreadState>;
  /** False inside the phone sheet, whose own title names it. */
  title?: boolean;
  onNavigate?: Navigate;
}) {
  const nav = useRequiredNav();
  const rows = useStore(store, rowsSelectorFor(store));
  const outline = useMemo(() => outlineOf(rows), [rows]);
  const topRow = useStore(nav.store, (state) => state.topRow);
  const activeKey = activeKeyOf(outline, topRow);
  const list = useRef<HTMLOListElement>(null);

  // Keep the marked entry visible as the transcript scrolls.
  useEffect(() => {
    if (activeKey === undefined) return;
    const item = list.current?.querySelector(`[data-outline-key="${CSS.escape(activeKey)}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [activeKey]);

  return (
    <nav aria-label="Outline" className="flex min-h-0 flex-col gap-2 text-sm">
      <div className="flex items-center justify-between gap-2 px-2">
        {title ? (
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Outline
          </h2>
        ) : (
          <span />
        )}
        <LatestButton nav={nav} onNavigate={onNavigate} />
      </div>
      {outline.length === 0 ? (
        <p className="px-2 text-muted-foreground">No messages yet.</p>
      ) : (
        <ol ref={list} className="flex flex-col gap-0.5">
          {outline.map((entry) => {
            const active = entry.key === activeKey;
            const headings = nestedHeadings(entry);
            const top = Math.min(...headings.map((heading) => heading.level));
            return (
              <li key={entry.key} data-outline-key={entry.key}>
                <button
                  type="button"
                  aria-current={active ? "location" : undefined}
                  className={cn(
                    ITEM_CLASS,
                    "gap-2",
                    active ? "bg-accent font-medium text-foreground" : "text-foreground/80",
                  )}
                  onClick={() => onNavigate(() => nav.scrollToRow(entry.row))}
                >
                  <span className="w-8 shrink-0 text-xs text-muted-foreground">
                    {entry.role === "user" ? "You" : "AI"}
                  </span>
                  <span className="min-w-0 truncate">{entry.label}</span>
                </button>
                {headings.length === 0 ? null : (
                  <ol aria-label={`Headings in ${entry.label}`}>
                    {headings.map((heading) => (
                      <li key={heading.index}>
                        <button
                          type="button"
                          className={cn(
                            ITEM_CLASS,
                            "text-muted-foreground",
                            INDENT[Math.min(heading.level - top, INDENT.length - 1)],
                          )}
                          onClick={() =>
                            onNavigate(() =>
                              nav.scrollToHeading({
                                row: entry.row,
                                key: entry.key,
                                index: heading.index,
                              }),
                            )
                          }
                        >
                          <span className="min-w-0 truncate">{heading.text}</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}

/** The outline on a phone: a left sheet. A pick closes the sheet first, then scrolls. */
export function OutlineSheet({
  store,
  className,
}: {
  store: StoreApi<ThreadState>;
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
          variant="secondary"
          size="sm"
          className={cn("rounded-full shadow-sm", className)}
        >
          <ListTreeIcon aria-hidden />
          Outline
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="w-[85%] max-w-xs gap-2 overflow-y-auto pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
        onCloseAutoFocus={() => {
          const move = pending.current;
          pending.current = null;
          if (move !== null) requestAnimationFrame(move);
        }}
      >
        <SheetHeader className="pb-0">
          <SheetTitle>Outline</SheetTitle>
          <SheetDescription className="sr-only">Jump to a message or heading.</SheetDescription>
        </SheetHeader>
        <div className="px-2">
          <Outline
            store={store}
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
 * Floating over the transcript, just above the composer: the phone's outline button and, while
 * the reader is scrolled up, "↓ Latest".
 */
export function JumpBar({ store }: { store: StoreApi<ThreadState> }) {
  const nav = useRequiredNav();
  const atBottom = useStore(nav.store, (state) => state.atBottom);
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-full mx-auto flex w-full max-w-3xl items-center justify-between px-4 pb-2 [&>*]:pointer-events-auto">
      <OutlineSheet store={store} className="lg:hidden" />
      {atBottom ? null : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="absolute left-1/2 -translate-x-1/2 rounded-full shadow-sm"
          onClick={nav.scrollToLatest}
        >
          <ArrowDownIcon aria-hidden />
          Latest
        </Button>
      )}
    </div>
  );
}
