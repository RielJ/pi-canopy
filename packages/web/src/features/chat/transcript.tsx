import { Skeleton } from "@/components/ui/skeleton";
import type { ThreadState, ThreadSync } from "@/features/sync";
import { Virtuoso } from "react-virtuoso";
import { useStore } from "zustand";
import { LiveRow } from "./live-row";
import { StaticRow } from "./message-rows";
import { createRowsSelector } from "./rows-selector";
import { ThreadStoreContext } from "./thread-context";
import type { TranscriptRow } from "./transcript-model";

/** One rows selector per thread store: each caches its last answer, so stores never share one. */
const selectors = new WeakMap<object, (state: ThreadState) => readonly TranscriptRow[]>();

function rowsSelectorFor(store: object): (state: ThreadState) => readonly TranscriptRow[] {
  let selector = selectors.get(store);
  if (selector === undefined) {
    selector = createRowsSelector();
    selectors.set(store, selector);
  }
  return selector;
}

function rowKey(_index: number, row: TranscriptRow): string {
  return row.key;
}

function renderRow(_index: number, row: TranscriptRow) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-3">
      {row.kind === "live" ? <LiveRow /> : <StaticRow row={row} />}
    </div>
  );
}

/** Follow new output only while the reader is already at the bottom. */
function followWhenAtBottom(atBottom: boolean): "auto" | false {
  return atBottom ? "auto" : false;
}

/**
 * The thread's transcript (FR-30), virtualized with the window as the scroller. Rows come from a
 * memoized selector, so streamed tokens re-render the live row only.
 */
export function Transcript({ sync }: { sync: ThreadSync }) {
  const rows = useStore(sync.store, rowsSelectorFor(sync.store));
  const loaded = useStore(sync.store, (state) => state.loaded);
  const error = useStore(sync.store, (state) => state.error);

  if (!loaded) {
    if (error !== undefined) {
      return (
        <p role="alert" className="mx-auto w-full max-w-3xl px-4 py-6 text-sm text-destructive">
          {error}
        </p>
      );
    }
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6" aria-busy="true">
        <span className="sr-only">Loading the conversation…</span>
        <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="mx-auto w-full max-w-3xl px-4 py-10 text-center text-sm text-muted-foreground">
        No messages yet.
      </p>
    );
  }

  return (
    <ThreadStoreContext value={sync.store}>
      {error === undefined ? null : (
        <p role="alert" className="mx-auto w-full max-w-3xl px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <Virtuoso
        useWindowScroll
        data={rows}
        computeItemKey={rowKey}
        itemContent={renderRow}
        initialTopMostItemIndex={{ index: "LAST", align: "end" }}
        followOutput={followWhenAtBottom}
        increaseViewportBy={{ top: 600, bottom: 600 }}
      />
    </ThreadStoreContext>
  );
}
