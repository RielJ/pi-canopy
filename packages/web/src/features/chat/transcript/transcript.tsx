import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ThreadSync } from "@/features/sync/thread-store";
import { MessageActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import type { ForkGroupView } from "@pi-canopy/shared/api/views";
import { useRef, type ReactNode } from "react";
import { Virtuoso } from "react-virtuoso";
import { useStore } from "zustand";
import { NO_PLACEMENT, placeGroups, type GroupPlacement } from "./fork-placement";
import { LiveRow } from "./live-row";
import { ASSISTANT_CARD, StaticRow } from "./message-rows";
import { rowsSelectorFor } from "./rows-selector";
import { ThreadStoreContext } from "../thread-context";
import { assistantText, userText, type TranscriptRow } from "./transcript-model";
import { useTranscriptNav } from "./transcript-nav";
import { useWindowFollow } from "./window-follow";
import { usePlanAnchor } from "./plan-anchor";
import { PlansProvider } from "@/features/plans/plans-context";

function rowKey(_index: number, row: TranscriptRow): string {
  return row.key;
}

/** Draws one fork group card; the chat page supplies it with the card's actions. */
export type RenderGroup = (group: ForkGroupView) => ReactNode;

type ListContext = {
  readonly placement: GroupPlacement;
  readonly renderGroup?: RenderGroup;
  /** The line above the first message ("Forked from …"); only while the thread's start is loaded. */
  readonly origin?: ReactNode;
  /** W7.2: the build message waiting in the queue, under the last row. */
  readonly queued?: ReactNode;
};

const NO_GROUPS: readonly ForkGroupView[] = [];

function GroupCards({
  groups,
  renderGroup,
}: {
  groups: readonly ForkGroupView[] | undefined;
  renderGroup: RenderGroup | undefined;
}) {
  if (groups === undefined || groups.length === 0 || renderGroup === undefined) return null;
  return (
    <div className="flex flex-col gap-3 pt-3">
      {groups.map((group) => (
        <div key={group.id}>{renderGroup(group)}</div>
      ))}
    </div>
  );
}

/**
 * A message row with its ⋯ menu (W3 "Fork from here"): left of the user's bubble; in the reply
 * card's bottom-right corner, on the usage line, so the reply keeps the card's full width.
 */
function MessageRow({ row }: { row: Extract<TranscriptRow, { kind: "user" | "assistant" }> }) {
  const text = row.kind === "user" ? userText(row.message.content) : assistantText(row.message);
  if (row.kind === "user") {
    return (
      <div className="group/row flex flex-row-reverse items-start gap-1">
        <div className="min-w-0 flex-1">
          <StaticRow row={row} />
        </div>
        <MessageActionsMenu entryId={row.key} text={text} />
      </div>
    );
  }
  return (
    <div className={cn("group/row relative", ASSISTANT_CARD)}>
      <StaticRow row={row} />
      <div className="absolute right-2 bottom-2 sm:right-3 sm:bottom-3">
        <MessageActionsMenu entryId={row.key} text={text} />
      </div>
    </div>
  );
}

function RowBody({ row }: { row: TranscriptRow }) {
  if (row.kind === "live") return <LiveRow />;
  if (row.kind === "user" || row.kind === "assistant") return <MessageRow row={row} />;
  return <StaticRow row={row} />;
}

function renderRow(index: number, row: TranscriptRow, { placement, renderGroup }: ListContext) {
  return (
    <div
      className="mx-auto w-full max-w-3xl px-4 py-3"
      data-row-key={row.key}
      data-row-index={index}
    >
      <RowBody row={row} />
      <GroupCards groups={placement.byRow.get(row.key)} renderGroup={renderGroup} />
    </div>
  );
}

/** The thread's origin line, then groups anchored before the loaded window, above the first row. */
function BeforeRows({ context }: { context: ListContext }) {
  const groups =
    context.placement.before.length === 0 || context.renderGroup === undefined ? null : (
      <GroupCards groups={context.placement.before} renderGroup={context.renderGroup} />
    );
  if (context.origin === undefined && groups === null) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      {context.origin === undefined ? null : <div className="pt-4 pb-1">{context.origin}</div>}
      {groups}
    </div>
  );
}

/**
 * The queued build message, if any, then room under the last row for the floating jump bar
 * (Outline, Latest) above the composer.
 */
function AfterRows({ context }: { context: ListContext }) {
  return (
    <>
      {context.queued === undefined ? null : (
        <div className="mx-auto w-full max-w-3xl px-4 py-3">{context.queued}</div>
      )}
      <div aria-hidden className="h-12" />
    </>
  );
}

const COMPONENTS = { Header: BeforeRows, Footer: AfterRows };

/**
 * The thread's transcript (FR-30), virtualized with the window as the scroller. Rows come from a
 * memoized selector, so streamed tokens re-render the live row only. Fork group cards (FR-8) sit
 * under their anchor's row; a change to `groups` re-runs the visible rows, whose memoized message
 * bodies stay put.
 */
export function Transcript({
  sync,
  groups = NO_GROUPS,
  renderGroup,
  origin,
  queued,
  hash = "",
}: {
  sync: ThreadSync;
  groups?: readonly ForkGroupView[];
  renderGroup?: RenderGroup;
  /** A branch's "Forked from …" line, shown above the first message once it is loaded. */
  origin?: ReactNode;
  /** W7.2: the waiting build message; it stands in for "No messages yet." on an empty thread. */
  queued?: ReactNode;
  /** The location hash; `plan-<planId>` scrolls to that plan's card (W11.2). */
  hash?: string;
}) {
  const rows = useStore(sync.store, rowsSelectorFor(sync.store));
  const placement = renderGroup === undefined ? NO_PLACEMENT : placeGroups(rows, groups);
  const context: ListContext = {
    placement,
    renderGroup,
    queued,
    ...(rows[0]?.kind === "earlier" ? {} : { origin }),
  };
  const loaded = useStore(sync.store, (state) => state.loaded);
  const error = useStore(sync.store, (state) => state.error);
  // The outline follows the list through the nav store; the list itself never reads it back.
  const nav = useTranscriptNav();
  const list = useRef<HTMLDivElement>(null);
  useWindowFollow(list, nav);
  // Each plan renders as a card at its `propose_threads` call (W12.2).
  const plans = useStore(sync.store, (state) => state.plans);
  usePlanAnchor({ rows, plans, nav, hash });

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
    // A draft branch is empty until Start; its origin line and brief still belong on top.
    return (
      <div className="mx-auto w-full max-w-3xl px-4">
        {origin === undefined ? null : <div className="pt-4 pb-1">{origin}</div>}
        {queued === undefined ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No messages yet.</p>
        ) : (
          <div className="py-3">{queued}</div>
        )}
      </div>
    );
  }

  return (
    <ThreadStoreContext value={sync.store}>
      <PlansProvider plans={plans}>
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
            context={context}
            components={COMPONENTS}
            computeItemKey={rowKey}
            itemContent={renderRow}
            initialTopMostItemIndex={{ index: "LAST", align: "end" }}
            increaseViewportBy={{ top: 600, bottom: 600 }}
          />
        </div>
      </PlansProvider>
    </ThreadStoreContext>
  );
}
