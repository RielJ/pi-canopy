import { Skeleton } from "@/components/ui/skeleton";
import type { ThreadSync } from "@/features/sync";
import { useRef } from "react";
import { Virtuoso } from "react-virtuoso";
import { useStore } from "zustand";
import { LiveRow } from "./live-row";
import { StaticRow } from "./message-rows";
import { rowsSelectorFor } from "./rows-selector";
import { ThreadStoreContext } from "./thread-context";
import type { TranscriptRow } from "./transcript-model";
import { useTranscriptNav } from "./transcript-nav";
import { useWindowFollow } from "./window-follow";

function rowKey(_index: number, row: TranscriptRow): string {
  return row.key;
}

function renderRow(index: number, row: TranscriptRow) {
  return (
    <div
      className="mx-auto w-full max-w-3xl px-4 py-3"
      data-row-key={row.key}
      data-row-index={index}
    >
      {row.kind === "live" ? <LiveRow /> : <StaticRow row={row} />}
    </div>
  );
}

/**
 * The thread's transcript (FR-30), virtualized with the window as the scroller. Rows come from a
 * memoized selector, so streamed tokens re-render the live row only.
 */
export function Transcript({ sync }: { sync: ThreadSync }) {
  const rows = useStore(sync.store, rowsSelectorFor(sync.store));
  const loaded = useStore(sync.store, (state) => state.loaded);
  const error = useStore(sync.store, (state) => state.error);
  // The outline follows the list through the nav store; the list itself never reads it back.
  const nav = useTranscriptNav();
  const list = useRef<HTMLDivElement>(null);
  useWindowFollow(list, nav);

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
      <div ref={list}>
        <Virtuoso
          ref={nav?.attach}
          useWindowScroll
          data={rows}
          computeItemKey={rowKey}
          itemContent={renderRow}
          initialTopMostItemIndex={{ index: "LAST", align: "end" }}
          increaseViewportBy={{ top: 600, bottom: 600 }}
        />
      </div>
    </ThreadStoreContext>
  );
}
