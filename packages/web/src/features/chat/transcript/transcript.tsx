import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { AheadContext } from "@/features/panes/ahead-threads";
import type { ThreadSync } from "@/features/sync/thread-store";
import { MessageActionsMenu } from "@/features/thread-actions/thread-actions-menu";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { groupActivity, type ListItem, type RowRail } from "./work/activity";
import { ActivityRow } from "./work/activity-row";
import { useStore } from "zustand";
import { NO_PLACEMENT, placeGroups, type GroupPlacement } from "./fork-placement";
import { jumpTargets } from "./jump-targets";
import { LiveRow } from "./work/live-row";
import { MENU_AT_FOOTER, StaticRow } from "./message-rows";
import { rowsSelectorFor } from "./rows-selector";
import { ThreadStoreContext } from "../thread-context";
import { assistantText, userText, type TranscriptRow } from "./transcript-model";
import { useTranscriptNav, withRowIndexes, type TranscriptNav } from "./scroll/transcript-nav";
import { useWindowFollow } from "./scroll/window-follow";
import { useScroller, type Scroller } from "./scroll/scroller";
import { usePlanAnchor } from "./scroll/plan-anchor";
import { useRunAnchors } from "./run-anchors";
import { RunsProvider } from "@/features/background-runs/runs-context";
import { PendingPlans, PlansProvider } from "@/features/plans/plans-context";
import { AskUserContext, questionsIn } from "../ask-user/ask-user";
import { OutsideReadContext } from "../outside-read/outside-read-card";
import { outsideReadDecisions } from "../outside-read/outside-read";
import type { AnsweredNeedsYouItem } from "@pi-canopy/shared/needs-you/needs-you";
import { AnsweredRows } from "../needs-you/answered-rows";
import { answeredBelow } from "../needs-you/drafts";
import { placeAnswered } from "../needs-you/place-answered";
import type { TurnWork } from "./work/turn-work";

function itemKey(_index: number, item: ListItem): string {
  return item.key;
}

/** Draws one fork group card; the chat page supplies it with the card's actions. */
export type RenderGroup = (group: ForkGroupView) => ReactNode;

type ListContext = {
  readonly placement: GroupPlacement;
  readonly renderGroup?: RenderGroup;
  /** The line above the first message ("Forked from …"); only while the thread's start is loaded. */
  readonly origin?: ReactNode;
  /** Cards that act on the thread as it is now (merge, answer, approve), under the last row. */
  readonly actions?: ReactNode;
  /** W7.2: the build message waiting in the queue, under the actions. */
  readonly queued?: ReactNode;
  /** Messages a sleeping session does not have yet, last of all. */
  readonly waking?: ReactNode;
  /**
   * Activity groups the user opened or closed, by key; kept while a group grows or scrolls away.
   * A group nobody toggled is open while its run is in flight and closed after.
   */
  readonly expanded: ReadonlyMap<string, boolean>;
  readonly setExpanded: (key: string, open: boolean) => void;
  /** The first row index of the run in flight; its rows keep their thinking open. */
  readonly runFrom?: number;
  /** The live row follows a running activity group, whose spinner stands for the run. */
  readonly quietLive: boolean;
  /** Retry, drawn on the row with key `failedKey` (the failed turn). */
  readonly retry?: ReactNode;
  readonly failedKey?: string;
  /** User rows a question card already shows. They keep their place in the list, drawn empty. */
  readonly inCard: ReadonlySet<string>;
  readonly threadId: string;
  /** The answered asks of the nodes below, by the key of the row they go under (NY-4). */
  readonly answered: ReadonlyMap<string, readonly AnsweredNeedsYouItem[]>;
};

/**
 * The key of the thread's failed turn: the last row, past queued messages, when it is an error
 * reply or a run failure. A later message means the thread moved on, so there is none.
 */
function failedTurnKey(rows: readonly TranscriptRow[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row === undefined || row.kind === "queued") continue;
    if (row.kind === "failure") return row.key;
    if (row.kind === "assistant" && row.end === "error") return row.key;
    return undefined;
  }
  return undefined;
}

const NO_CHOICES: ReadonlyMap<string, boolean> = new Map();

const NO_GROUPS: readonly ForkGroupView[] = [];

function GroupCards({
  groups,
  renderGroup,
  className = "pt-3",
}: {
  groups: readonly ForkGroupView[] | undefined;
  renderGroup: RenderGroup | undefined;
  className?: string;
}) {
  if (groups === undefined || groups.length === 0 || renderGroup === undefined) return null;
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {groups.map((group) => (
        <div key={group.id}>{renderGroup(group)}</div>
      ))}
    </div>
  );
}

/**
 * A message row with its ⋯ menu (W3 "Fork from here"): left of the user's bubble; at the right
 * end of a reply's usage line, so the reply keeps its full width. Only the reply that ends a turn
 * shows usage, so only it (or a failed reply) carries the menu.
 */
function MessageRow({
  row,
  action,
  turnEnd,
  rail,
  work,
  running,
}: {
  row: Extract<TranscriptRow, { kind: "user" | "assistant" }>;
  action: ReactNode;
  turnEnd: boolean;
  rail: RowRail | undefined;
  work: TurnWork | undefined;
  running: boolean;
}) {
  const text = row.kind === "user" ? userText(row.parts) : assistantText(row.parts);
  if (row.kind === "user") {
    return (
      <div className="group/row flex flex-row-reverse items-start gap-1">
        <div className="min-w-0 flex-1">
          <StaticRow row={row} />
        </div>
        <MessageActionsMenu anchorKey={row.key} text={text} />
      </div>
    );
  }
  const footer = turnEnd || row.end === "error" || row.end === "stopped";
  return (
    <div className="group/row relative">
      <StaticRow
        row={row}
        action={action}
        usage={turnEnd}
        rail={rail}
        work={work}
        running={running}
      />
      {footer ? (
        <div className={MENU_AT_FOOTER}>
          <MessageActionsMenu anchorKey={row.key} text={text} />
        </div>
      ) : null}
    </div>
  );
}

function RowBody({
  row,
  quietLive,
  action,
  turnEnd,
  rail,
  work,
  running,
}: {
  row: TranscriptRow;
  quietLive: boolean;
  action: ReactNode;
  turnEnd: boolean;
  rail: RowRail | undefined;
  work: TurnWork | undefined;
  running: boolean;
}) {
  if (row.kind === "live") return <LiveRow row={row} quiet={quietLive} />;
  if (row.kind === "user" || row.kind === "assistant") {
    return (
      <MessageRow
        row={row}
        action={action}
        turnEnd={turnEnd}
        rail={rail}
        work={work}
        running={running}
      />
    );
  }
  return <StaticRow row={row} action={action} />;
}

/**
 * One list item. `data-row-index` is the row's index in the transcript's rows (an activity group's
 * first row), the index the outline and the scroll position read.
 */
function renderItem(_index: number, item: ListItem, context: ListContext) {
  const { placement, renderGroup } = context;
  const running = context.runFrom !== undefined && item.rowIndex >= context.runFrom;
  if (item.kind === "activity") {
    // A row with a fork card or an answered ask is never grouped, so the group has none under it.
    return (
      <div
        className={cn(
          "mx-auto w-full max-w-3xl px-4",
          item.turnEnd || item.rail.end ? "pb-3" : undefined,
        )}
        data-row-key={item.key}
        data-row-index={item.rowIndex}
      >
        <ActivityRow
          item={item}
          open={context.expanded.get(item.key) ?? running}
          running={running}
          onOpenChange={(open) => context.setExpanded(item.key, open)}
        />
      </div>
    );
  }
  const { row, rail } = item;
  const isInCard = context.inCard.has(row.key);
  return (
    <div
      className={cn(
        "mx-auto w-full max-w-3xl px-4",
        // Steps in a turn's run of work sit tight against each other, so the run reads as one
        // block. A row outside a run keeps its space.
        // The list needs every item to have a height.
        isInCard
          ? "py-px"
          : rail === undefined
            ? "py-3"
            : rail.mode === "answer" || rail.end
              ? "pb-3"
              : undefined,
      )}
      data-row-key={row.key}
      data-row-index={item.rowIndex}
    >
      {isInCard ? null : (
        <RowBody
          row={row}
          quietLive={context.quietLive}
          action={row.key === context.failedKey ? context.retry : undefined}
          turnEnd={item.turnEnd}
          rail={rail}
          work={item.work}
          running={running}
        />
      )}
      <GroupCards groups={placement.byRow.get(row.key)} renderGroup={renderGroup} />
      <AnsweredRows items={context.answered.get(row.key)} threadId={context.threadId} />
    </div>
  );
}

/** True when the live row comes right after an activity group of the run in flight. */
function followsRunningGroup(items: readonly ListItem[]): boolean {
  const last = items.at(-1);
  const before = items.at(-2);
  if (last?.kind !== "row" || last.row.kind !== "live") return false;
  if (before?.kind === "activity") return before.runningCount !== undefined;
  return before?.kind === "row" && hasRunningCall(before.row);
}

/** A reply with a call that has no result yet: its tool line already spins "Running". */
function hasRunningCall(row: TranscriptRow): boolean {
  return (
    row.kind === "assistant" &&
    row.parts.some((part) => part.type === "toolCall" && part.status === "running")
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
 * Cards that act on the thread, so the reader finds them under the latest output instead of
 * scrolling up for them. Their components draw nothing when they have nothing to act on, and the
 * wrapper then takes no room.
 */
function ActionCards({ children, className }: { children: ReactNode; className?: string }) {
  if (children === undefined || children === null) return null;
  return <div className={cn("flex flex-col gap-3 py-3 empty:hidden", className)}>{children}</div>;
}

/**
 * The action cards and the queued build message, if any, then room under the last row for the
 * floating jump bar (Outline, Latest) above the composer.
 */
function AfterRows({ context }: { context: ListContext }) {
  return (
    <>
      <ActionCards className="mx-auto w-full max-w-3xl px-4">
        <GroupCards
          groups={context.placement.open}
          renderGroup={context.renderGroup}
          className=""
        />
        {/* The status line above the composer jumps to these two. */}
        <div
          data-decision-target="proposals"
          className="flex flex-col gap-3 rounded-xl empty:hidden"
        >
          <PendingPlans />
        </div>
        {context.actions}
      </ActionCards>
      {context.queued === undefined ? null : (
        <div className="mx-auto w-full max-w-3xl px-4 py-3">
          <div data-decision-target="queued" className="rounded-xl">
            {context.queued}
          </div>
        </div>
      )}
      {context.waking === undefined ? null : (
        <div className="mx-auto w-full max-w-3xl px-4 py-3">{context.waking}</div>
      )}
      <div aria-hidden className="h-12" />
    </>
  );
}

const COMPONENTS = { Header: BeforeRows, Footer: AfterRows };

/**
 * The list's handle for the nav, taking row indexes: the outline and plan anchors count rows, and
 * the list holds items, where one activity group holds several rows.
 */
function useRowIndexHandle(
  attach: ((handle: VirtuosoHandle | null) => void) | undefined,
  itemOfRow: readonly number[],
): (handle: VirtuosoHandle | null) => void {
  const latest = useRef(itemOfRow);
  useEffect(() => {
    latest.current = itemOfRow;
  }, [itemOfRow]);
  return useCallback(
    (handle: VirtuosoHandle | null) => {
      if (attach === undefined) return;
      if (handle === null) {
        attach(null);
        return;
      }
      attach(withRowIndexes(handle, (row) => latest.current[row] ?? row));
    },
    [attach],
  );
}

/**
 * The page's scroller, handed to the nav once known. `undefined` while the chat card that scrolls
 * (lg+) has not mounted: the list waits for it rather than mount on the window and move.
 */
function useAttachedScroller(nav: TranscriptNav | null): Scroller | undefined {
  const scroller = useScroller();
  useEffect(() => {
    if (scroller !== undefined) nav?.attachScroller(scroller);
  }, [nav, scroller]);
  return scroller;
}

/** Rows built while the chat was never on screen: about what a phone shows when it opens. */
const AHEAD_ROWS = 4;

const OPENS_AT_END = { initialTopMostItemIndex: { index: "LAST", align: "end" } } as const;

/** A hidden chat measures nothing, so Virtuoso draws no rows unless told how many, and from where. */
function aheadProps(count: number) {
  const rows = Math.min(AHEAD_ROWS, count);
  return { initialItemCount: rows, initialTopMostItemIndex: count - rows };
}

/**
 * Virtuoso hides its rows until the list stands at its place, but not the footer after them: on a
 * phone the cards there would jump about alone while the rows are measured.
 */
const HIDES_FOOTER_WITH_ROWS =
  "max-lg:[&_[data-testid=virtuoso-item-list][style*=hidden]~div]:invisible";

/** Virtuoso's scroller props: the window below lg, the chat card from lg up. */
function scrollProps(scroller: Scroller) {
  return scroller === null ? { useWindowScroll: true } : { customScrollParent: scroller };
}

/**
 * The thread's transcript (FR-30), virtualized in the chat card from lg up, else the window. Rows come from a
 * memoized selector, so streamed tokens re-render the live row only. Fork group cards (FR-8) sit
 * under their anchor's row; a change to `groups` re-runs the visible rows, whose memoized message
 * bodies stay put.
 */
export function Transcript({
  sync,
  groups = NO_GROUPS,
  renderGroup,
  origin,
  actions,
  queued,
  waking,
  hash = "",
  retry,
}: {
  sync: ThreadSync;
  groups?: readonly ForkGroupView[];
  renderGroup?: RenderGroup;
  /** A branch's "Forked from …" line, shown above the first message once it is loaded. */
  origin?: ReactNode;
  /** Cards that act on the thread as it is now (merge, answer, approve), under the last row. */
  actions?: ReactNode;
  /** W7.2: the waiting build message; it stands in for "No messages yet." on an empty thread. */
  queued?: ReactNode;
  /** Messages a sleeping session does not have yet, under everything else. */
  waking?: ReactNode;
  /** The location hash; `plan-<planId>` scrolls to that plan's card (W11.2). */
  hash?: string;
  /** Retry for a failed thread, drawn on its failed turn; undefined unless the thread failed. */
  retry?: ReactNode;
}) {
  const isAhead = use(AheadContext);
  const allRows = useStore(sync.store, rowsSelectorFor(sync.store));
  // The queued bubble draws the build message's `queued` row itself; those rows come last.
  const rows = useMemo(
    () => (queued === undefined ? allRows : allRows.filter((row) => row.kind !== "queued")),
    [allRows, queued],
  );
  const placement = useMemo(
    () => (renderGroup === undefined ? NO_PLACEMENT : placeGroups(rows, groups)),
    [renderGroup, rows, groups],
  );
  const needsYou = useStore(sync.store, (state) => state.needsYou);
  const answered = useMemo(
    () => placeAnswered(rows, answeredBelow(needsYou, sync.id)),
    [rows, needsYou, sync.id],
  );
  // FR-30a: runs of tool calls collapse at render time; rows, and their indexes, stay as they are.
  const { items, itemOfRow, runFrom } = useMemo(
    () => groupActivity(rows, (key) => placement.byRow.has(key) || answered.has(key)),
    [rows, placement, answered],
  );
  // The `ask_user` question still waiting for an answer takes answers (§12.3); answered ones show
  // the reply that followed them.
  const questions = useMemo(() => ({ threadId: sync.id, ...questionsIn(rows) }), [sync.id, rows]);
  const [expanded, setChoices] = useState(NO_CHOICES);
  const setExpanded = useCallback((key: string, open: boolean) => {
    setChoices((choices) => {
      if (choices.get(key) === open) return choices;
      return new Map(choices).set(key, open);
    });
  }, []);
  const context: ListContext = {
    placement,
    renderGroup,
    actions,
    queued,
    waking,
    expanded,
    setExpanded,
    quietLive: followsRunningGroup(items),
    inCard: questions.inCard,
    threadId: sync.id,
    answered,
    ...(runFrom === undefined ? {} : { runFrom }),
    ...(retry === undefined ? {} : { retry, failedKey: failedTurnKey(rows) }),
    ...(rows[0]?.kind === "earlier" ? {} : { origin }),
  };
  const loaded = useStore(sync.store, (state) => state.loaded);
  const error = useStore(sync.store, (state) => state.error);
  // The outline follows the list through the nav store; the list itself never reads it back.
  const nav = useTranscriptNav();
  const attach = useRowIndexHandle(nav?.attach, itemOfRow);
  const list = useRef<HTMLDivElement>(null);
  const scroller = useAttachedScroller(nav);
  const scrolledIn = scroller ?? null;
  const itemSize = useWindowFollow(list, nav, scrolledIn);
  // Each plan renders as a card at its `propose_threads` call (W12.2).
  const plans = useStore(sync.store, (state) => state.plans);
  usePlanAnchor({ rows, plans, nav, hash, scroller: scrolledIn });
  // The header's status chip jumps to the open question or the newest failure.
  useEffect(() => {
    nav?.store.setState({ jumps: jumpTargets(rows, questions.open) });
  }, [nav, rows, questions.open]);
  // Each background run draws its card at the call that started it; the status line above the
  // composer scrolls to that row.
  const anchors = useRunAnchors(rows);
  const callOfRun = useMemo(
    () => new Map([...anchors].map(([run, anchor]) => [run, anchor.toolCallId])),
    [anchors],
  );
  useEffect(() => {
    nav?.store.setState({
      runRows: new Map([...anchors].map(([run, anchor]) => [run, anchor.row])),
    });
  }, [nav, anchors]);
  // Outside-read request cards and their decisions (`Allowed reading <dir>.` after the call).
  const outsideReads = useMemo(
    () => ({ threadId: sync.id, decisions: outsideReadDecisions(rows) }),
    [sync.id, rows],
  );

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
        <ActionCards>{actions}</ActionCards>
        {queued === undefined && waking === undefined ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No messages yet.</p>
        ) : null}
        {queued === undefined ? null : <div className="py-3">{queued}</div>}
        {waking === undefined ? null : <div className="py-3">{waking}</div>}
      </div>
    );
  }

  return (
    <ThreadStoreContext value={sync.store}>
      <AskUserContext value={questions}>
        <OutsideReadContext value={outsideReads}>
          <PlansProvider plans={plans}>
            <RunsProvider threadId={sync.id} callOfRun={callOfRun}>
              {error === undefined ? null : (
                <p
                  role="alert"
                  className="mx-auto w-full max-w-3xl px-4 py-2 text-sm text-destructive"
                >
                  {error}
                </p>
              )}
              <div ref={list} className={HIDES_FOOTER_WITH_ROWS}>
                {scroller === undefined ? null : (
                  <Virtuoso
                    // A new scroller (crossing lg) remounts the list, which opens at the latest row.
                    key={scroller === null ? "window" : "card"}
                    ref={attach}
                    {...scrollProps(scroller)}
                    data={items}
                    context={context}
                    components={COMPONENTS}
                    computeItemKey={itemKey}
                    itemContent={renderItem}
                    itemSize={itemSize}
                    {...(isAhead ? aheadProps(items.length) : OPENS_AT_END)}
                    increaseViewportBy={{ top: 600, bottom: 600 }}
                  />
                )}
              </div>
            </RunsProvider>
          </PlansProvider>
        </OutsideReadContext>
      </AskUserContext>
    </ThreadStoreContext>
  );
}
