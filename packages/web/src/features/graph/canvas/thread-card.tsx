import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { BackgroundRunBadge } from "@pi-canopy/shared/background-runs/background-runs";
import { FastForwardIcon, LayersIcon } from "lucide-react";
import { useState, type KeyboardEvent, type Ref } from "react";
import { runToolName } from "@/features/background-runs/run-model";
import { nodeTag, numberHint } from "@/features/threads/node-tag";
import { StatusGlyph, statusTone } from "@/features/threads/status-chip";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { useNow } from "@/features/chat-list/use-now";
import { WorkedTime } from "../worked-time";
import { cn } from "@/lib/utils";
import type { CardTask } from "./card-task";
import type { Emphasis } from "./graph-context";
import { treeWaitText } from "./tree-wait-chip";
import { CARD_HEIGHT, CARD_WIDTH } from "../layout/layout";

const LABEL_WORD: Record<TreeNode["label"], string> = {
  HEAD: "Head",
  DRAFT: "Draft",
  THREAD: "Thread",
};

/** §8: "<kind> <title>, <status>". */
export function threadAriaLabel(node: Pick<TreeNode, "label" | "title" | "status">): string {
  return `${LABEL_WORD[node.label]} ${node.title}, ${formatThreadStatus(node.status)}`;
}

/** FR-14 footer: `<mode> · <model>` in lower case, or `Thread` / `TaskCard` for a draft. */
export function threadFooter(node: Pick<TreeNode, "label" | "mode" | "modelShortName">): string {
  if (node.label === "DRAFT") return node.mode === "build" ? "TaskCard" : "Thread";
  const mode = node.mode === "build" ? "build" : "discuss";
  return node.modelShortName === null ? mode : `${mode} · ${node.modelShortName}`;
}

/**
 * FR-13: shown only when N > 0 and the thread is not Done. Tracker FR-G2: a thread that has taken
 * a task shows the task's count instead, when that is above 0.
 */
/** The tag beside the kind label. The HEAD's ID is that label, so it is not said twice. */
function cardTag(node: Pick<TreeNode, "label" | "nodeLabel" | "number" | "shortId">) {
  const tag = nodeTag(node);
  return tag === node.label ? undefined : tag;
}

/** How many tags `unblocks` shows on the card before `+N`; the tooltip lists them all. */
const UNBLOCKS_SHOWN = 3;
/** Two IDs of 7 characters would push the mode and model out of the footer. */
const UNBLOCKS_CHARS = 14;

/** `4A, 4B, 5A +2`: the first tags of a comma-joined list, then how many more. */
function shownTags(tags: string): string {
  const all = tags.split(", ");
  let count = Math.min(all.length, UNBLOCKS_SHOWN);
  while (count > 1 && all.slice(0, count).join(", ").length > UNBLOCKS_CHARS) count -= 1;
  const shown = all.slice(0, count).join(", ");
  return count === all.length ? shown : `${shown} +${all.length - count}`;
}

export function unblocksCount(
  node: Pick<TreeNode, "unblocks" | "status">,
  task?: Pick<CardTask, "unblocks">,
): number {
  if (task !== undefined && task.unblocks > 0) return task.unblocks;
  return node.status.kind === "done" ? 0 : node.unblocks;
}

/** What it needs from another node never comes, and nothing more urgent holds. */
export function isPaused({ status, pausedBy }: Pick<TreeNode, "status" | "pausedBy">): boolean {
  return pausedBy !== undefined && (status.kind === "waiting_on_sibling" || status.kind === "idle");
}

/** It waits in a loop that never ends. A running lead can be in one too, and keeps its status. */
function isStuck({ status, stuckWith }: Pick<TreeNode, "status" | "stuckWith">): boolean {
  return (
    stuckWith !== undefined && (status.kind === "waiting_on_sibling" || status.kind === "idle")
  );
}

/** Settled and total sibling dependencies of a card (thread-structure FR-G4). */
export type SiblingWait = { readonly settled: number; readonly total: number };

/**
 * The status chip's text. A thread waiting on siblings counts them, "Waiting 1/3", like a parent
 * counts its children (thread-structure FR-G4); no edge joins siblings, so the count is the cue.
 * With all of them done it waits for a free place in the wave, which the plain label says.
 */
export function cardStatusText(
  node: Pick<TreeNode, "status" | "waitsFor" | "reviewState" | "pausedBy" | "stuckWith">,
  wait?: SiblingWait,
): string {
  if (isPaused(node)) return "Paused";
  if (isStuck(node)) return "Stuck";
  // Multi-tree Grow FR-V3: a root HEAD held for other trees says so, whatever its own status.
  if (node.waitsFor !== undefined)
    return node.waitsFor.status === "blocked" ? "Blocked" : "Waiting";
  if (
    node.status.kind === "waiting_on_sibling" &&
    wait !== undefined &&
    wait.settled < wait.total
  ) {
    return `Waiting ${wait.settled}/${wait.total}`;
  }
  return cardReviewText(node) ?? formatThreadStatus(node.status);
}

/**
 * A feature root's review gate, once every node is done (pi-kit RS-5). It takes the place of a
 * status that says nothing more; a HEAD that asks, runs or failed keeps its own.
 */
function cardReviewText({
  status,
  reviewState,
}: Pick<TreeNode, "status" | "reviewState">): string | undefined {
  const isQuiet =
    status.kind === "idle" ||
    status.kind === "done" ||
    (status.kind === "needs_you" && status.cause === "turn_finished");
  if (!isQuiet) return undefined;
  if (reviewState === "ready_for_review") return "Ready for review";
  return reviewState === "approved" ? "Approved" : undefined;
}

/**
 * The card's tone: the app-wide status tone, with two graph-only splits. Building leaves the
 * running group for its own colour, and a thread that has not started because it waits (on
 * siblings, a dependency or the queue) is "waiting" (thread-structure FR-G9a).
 */
export type CardTone = ReturnType<typeof statusTone> | "building" | "waiting";

export function cardTone(status: TreeNode["status"], waitsFor?: TreeNode["waitsFor"]): CardTone {
  if (waitsFor !== undefined) return waitsFor.status === "blocked" ? "failed" : "waiting";
  switch (status.kind) {
    case "building":
      return "building";
    case "waiting_on_sibling":
    case "behind_dep":
    case "queued":
      return "waiting";
    default:
      return statusTone(status);
  }
}

/**
 * The card's outline by tone (Band). The band across the top carries the state, so the border
 * stays quiet: amber with a glow for Your turn (its own colour, never the brand's), red for
 * Failed, a dashed line while it waits to start, and the plain border otherwise. Dimmed, the
 * outline fades to 40% and drops the glow.
 */
const OUTLINE: Record<
  "attention" | "failed" | "waiting",
  { readonly full: string; readonly dim: string }
> = {
  attention: {
    full: "border-status-attention shadow-[0_0_0_1px_var(--status-attention)]",
    dim: "border-status-attention/40",
  },
  failed: { full: "border-destructive/60", dim: "border-destructive/30" },
  waiting: { full: "border-dashed border-foreground/40", dim: "border-dashed border-border/40" },
};

function outlineClass(tone: CardTone, emphasis: Emphasis): string {
  if (tone === "attention" || tone === "failed" || tone === "waiting")
    return OUTLINE[tone][emphasis === "dim" ? "dim" : "full"];
  if (emphasis === "lit") return "border-foreground/40";
  return emphasis === "dim" ? "border-border/40" : "border-border";
}

/**
 * The band's fill and bottom rule by tone: a tint of the state colour, so the edge that fades into
 * that colour (thread-edge.tsx) runs on into it. Not started and neutral cards get no fill.
 */
const BAND: Record<CardTone, string> = {
  building: "bg-status-building/12 border-status-building/25",
  running: "bg-status-running/12 border-status-running/25",
  done: "bg-status-done/12 border-status-done/25",
  failed: "bg-destructive/12 border-destructive/25",
  attention: "bg-status-attention/15 border-status-attention/30",
  waiting: "border-dashed border-border",
  neutral: "border-border",
};

/**
 * The band's status text by tone. Amber, the waiting grey and neutral fail 4.5:1 as text on the
 * light theme, so those use full-contrast text, never grey (FR-G11).
 */
const BAND_TEXT: Record<CardTone, string> = {
  building: "text-status-building",
  running: "text-status-running",
  done: "text-status-done",
  failed: "text-destructive",
  attention: "text-foreground",
  waiting: "text-foreground",
  neutral: "text-foreground",
};

/** Tones whose band shows how long ago the node last did something; a waiting card has not started. */
const SHOWS_TIME: ReadonlySet<CardTone> = new Set([
  "building",
  "running",
  "attention",
  "failed",
  "done",
]);

/** The card's accessible name: §8's label, then the task's kind, roll-ups and "unblocks N". */
function cardAriaLabel({
  node,
  task,
  waitingOn,
  pausedBy,
  stuckWith,
  needsYou,
  unblocks,
  unblocksIds,
}: {
  node: Pick<
    TreeNode,
    | "label"
    | "title"
    | "status"
    | "reviewState"
    | "reopens"
    | "waitsFor"
    | "shortId"
    | "number"
    | "nodeLabel"
    | "startedEarly"
    | "backgroundRuns"
  >;
  task: CardTask | undefined;
  waitingOn: string;
  pausedBy: string;
  stuckWith: string;
  needsYou: number;
  unblocks: number;
  unblocksIds: string;
}): string {
  return [
    threadAriaLabel(node),
    ...(cardReviewText(node) === undefined ? [] : [cardReviewText(node)]),
    ...(node.waitsFor === undefined ? [] : [treeWaitText(node.waitsFor)]),
    ...(pausedBy === "" ? [] : [`paused, needs ${spokenLines(pausedBy)}, which does not come`]),
    ...(stuckWith === "" ? [] : [`stuck with ${stuckWith}`]),
    ...(waitingOn === "" ? [] : [`waiting on ${spokenLines(waitingOn)}`]),
    ...(node.startedEarly === true ? ["started early"] : []),
    ...(task === undefined
      ? []
      : [`${KIND_LABELS[task.kind]} task${task.others === 0 ? "" : ` and ${task.others} more`}`]),
    ...(needsYou > 0 ? [`${needsYou} need you`] : []),
    ...(node.reopens === undefined ? [] : [`reopened ${node.reopens}`]),
    ...(unblocks > 0
      ? [unblocksIds === "" ? `unblocks ${unblocks}` : `unblocks ${unblocks}: ${unblocksIds}`]
      : []),
    ...(node.backgroundRuns ?? []).map((run) => `${runBadgeText(run)} running in the background`),
    ...(cardTag(node) === undefined ? [] : [`ID ${cardTag(node)}`]),
  ].join(", ");
}

const spokenLines = (lines: string) => lines.replaceAll("\n", ", ");

/**
 * React Flow sets `pointer-events: none` on nodes that are not selectable or draggable, so the
 * card turns pointer events back on for itself.
 *
 * One thread on the canvas (FR-14, thread-structure FR-G4/G5/G10/G11): kind label, status
 * pill, title, the goal on one line, footer, how many children need you, and `unblocks N`. A
 * thread that has taken a task shows its kind beside the label (tracker FR-G2). Every text is
 * an opaque token that meets 4.5:1 on the card; a dimmed card fades its border and title colour,
 * never its opacity. A real button (§8), so click, Enter and Space open the chat.
 */
export function ThreadCard({
  node,
  task,
  waitingOn = "",
  pausedBy = "",
  stuckWith = "",
  wait,
  needsYou = 0,
  unblocksIds = "",
  emphasis,
  tabbable,
  focused = false,
  blocking = false,
  dependedOn = false,
  buttonRef,
  onOpen,
  onKeyDown,
  onHighlight,
}: {
  node: TreeNode;
  /** The task the thread has taken, from the live task list. Absent: none, or not loaded. */
  task?: CardTask;
  /** The dependencies not Done yet with what it needs from each, one per line; "" for none. */
  waitingOn?: string;
  /** The nodes that pause it, in the same form; "" for none. */
  pausedBy?: string;
  /** The IDs of the nodes it waits in a loop with, comma-joined; "" for none. */
  stuckWith?: string;
  /** Settled and total sibling dependencies; absent when it has none. */
  wait?: SiblingWait;
  /** Children that need you. */
  needsYou?: number;
  /** Short IDs of the threads behind `unblocks N`, comma-joined in start order; "" for none. */
  unblocksIds?: string;
  emphasis: Emphasis;
  tabbable: boolean;
  /** The URL's `?focus=` thread: ringed and `aria-current`. */
  focused?: boolean;
  /** The hovered card waits on this one: it shows a `blocking` badge. */
  blocking?: boolean;
  /** The hovered card depends on this one, done or not: it is ringed. */
  dependedOn?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onOpen(): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void;
  onHighlight(on: boolean): void;
}) {
  const unblocks = unblocksCount(node, task);
  const tone = cardTone(node.status, node.waitsFor);
  const finished = useTreeFinished(node);
  const needed = isPaused(node) ? pausedBy : "";
  // The card has two lines for these, the title first.
  const problem =
    needed !== ""
      ? `Needs ${spokenLines(needed)}`
      : stuckWith !== ""
        ? `Stuck with ${stuckWith}`
        : undefined;
  const detail = problem ?? node.goal;
  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={tabbable ? 0 : -1}
      aria-label={cardAriaLabel({
        node,
        task,
        waitingOn,
        pausedBy: needed,
        stuckWith,
        needsYou,
        unblocks,
        unblocksIds,
      })}
      title={
        needed !== ""
          ? `Paused, because this does not come:\n${needed}`
          : waitingOn === ""
            ? undefined
            : `Waiting on\n${waitingOn}`
      }
      data-emphasis={emphasis}
      data-depended-on={dependedOn ? "" : undefined}
      aria-current={focused ? "true" : undefined}
      // graph.css plays the tree-finished moment once when this appears.
      data-finished={finished ? "true" : undefined}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      onMouseEnter={() => onHighlight(true)}
      onMouseLeave={() => onHighlight(false)}
      onFocus={() => onHighlight(true)}
      onBlur={() => onHighlight(false)}
      style={{ width: CARD_WIDTH, height: CARD_HEIGHT, pointerEvents: "auto" }}
      className={cn(
        "relative flex cursor-pointer flex-col rounded-lg border bg-card text-left text-card-foreground outline-none",
        "transition-[border-color,box-shadow,background-color,scale] duration-150 ease-out motion-reduce:transition-none",
        // FR-G7: the hovered card scales up about 3%; nothing else dims.
        "hover:scale-[1.03] hover:bg-muted/50 focus-visible:scale-[1.03] focus-visible:ring-3 focus-visible:ring-ring/50",
        outlineClass(tone, emphasis),
        dependedOn && "ring-2 ring-foreground/80 ring-offset-2 ring-offset-background",
        // `?focus=`: a primary ring outside the border, so a Needs-you border still shows.
        focused && "ring-2 ring-primary ring-offset-2 ring-offset-background",
      )}
    >
      <CardBand node={node} tone={tone} task={task} wait={wait} emphasis={emphasis} />
      <span className="flex min-h-0 flex-1 flex-col gap-1 px-3 pt-1.5 pb-2">
        {/* `dir="auto"`: a right-to-left title reads and clamps from its own start. */}
        <span
          dir="auto"
          className={cn(
            "min-h-0 text-start text-small font-semibold",
            detail === undefined ? "line-clamp-2" : "line-clamp-1",
            emphasis === "dim" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {node.title}
        </span>
        {detail === undefined ? null : (
          <span
            dir="auto"
            className={cn(
              "truncate text-start text-micro",
              problem === undefined ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {detail}
          </span>
        )}
        <CardFooter node={node} needsYou={needsYou} unblocks={unblocks} unblocksIds={unblocksIds} />
      </span>
      {/* Hover a waiting card: each card it waits on says so here. Visual only; the hovered
          card's name and its chip's tooltip list them. */}
      {blocking ? (
        <span
          aria-hidden
          data-blocking
          className="absolute -top-2.5 -left-2.5 flex h-5 items-center rounded-full bg-foreground px-2 text-micro font-semibold text-background shadow-sm"
        >
          blocking
        </span>
      ) : null}
    </button>
  );
}

/**
 * True once the head turns Done while the card is on screen: the tree just finished. A tree that
 * was already done when the page opened stays false, so the moment never replays on a visit.
 * State adjusted during render, React's pattern for reacting to a prop change without an effect.
 */
function useTreeFinished(node: Pick<TreeNode, "kind" | "status">): boolean {
  const done = node.kind === "head" && node.status.kind === "done";
  const [wasDone, setWasDone] = useState(done);
  const [finished, setFinished] = useState(false);
  if (done !== wasDone) {
    setWasDone(done);
    setFinished(done);
  }
  return finished;
}

/**
 * Band: the state as a tinted strip across the top of the card. Left: the status (FR-G10's
 * Building dot, Done's leaf, Waiting n/m) and how long ago the node last did something. Right:
 * the card's label, its ID and the task's kind. A Building band runs a bar along its
 * bottom edge (graph.css); both stop under reduced motion.
 */
function CardBand({
  node,
  tone,
  task,
  wait,
  emphasis,
}: {
  node: TreeNode;
  tone: CardTone;
  task: CardTask | undefined;
  wait?: SiblingWait;
  emphasis: Emphasis;
}) {
  const KindIcon = task === undefined ? null : KIND_ICONS[task.kind];
  const building = node.status.kind === "building";
  return (
    <span
      data-band={tone}
      className={cn(
        "relative flex h-6 shrink-0 items-center gap-2 overflow-hidden rounded-t-[inherit] border-b px-3 text-micro",
        emphasis === "dim" ? "border-border/40" : BAND[tone],
      )}
    >
      <span className={cn("flex min-w-0 items-center gap-1 font-semibold", BAND_TEXT[tone])}>
        {building ? (
          // FR-G10: a pulsing dot beside Building; it holds still under reduced motion.
          <span
            aria-hidden
            data-testid="building-dot"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-status-building motion-reduce:animate-none"
          />
        ) : null}
        {node.status.kind === "done" ? <StatusGlyph tone="done" /> : null}
        <span className="truncate">{cardStatusText(node, wait)}</span>
        {SHOWS_TIME.has(tone) ? <BandTime at={node.lastActivityAt} /> : null}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <span className="font-semibold tracking-wider">{node.label}</span>
        {/* The ID other cards name (`unblocks 4B`, `waiting on 3A`). */}
        {cardTag(node) === undefined ? null : (
          <span aria-hidden title={numberHint(node)} className="font-mono">
            {cardTag(node)}
          </span>
        )}
        {task === undefined || KindIcon === null ? null : (
          <span className="flex items-center gap-0.5 rounded-sm bg-muted px-1 font-medium text-foreground">
            <KindIcon aria-hidden className="size-2.5" />
            {KIND_LABELS[task.kind]}
            {task.others === 0 ? null : ` +${task.others}`}
          </span>
        )}
      </span>
      {building ? <span aria-hidden data-testid="building-bar" className="card-band-bar" /> : null}
    </span>
  );
}

/**
 * `· 2m`: how long ago the node last did something. Its own component, so only it re-renders. In a
 * full band it gives way before the status does.
 */
function BandTime({ at }: { at: number }) {
  const now = useNow(60_000);
  return (
    <span className="min-w-0 shrink-[999] truncate font-mono font-normal text-muted-foreground">
      · {formatRelativeTime(at, now)}
    </span>
  );
}

/** `plan_multi 1/4`: the run's tool and how many members finished. */
function runBadgeText(run: BackgroundRunBadge): string {
  return `${runToolName(run)} ${run.finished}/${run.total}`;
}

/** `mode · model`, then how many children need you (FR-G5), `reopened N` (FR-G6) and `unblocks N`. */
function CardFooter({
  node,
  needsYou,
  unblocks,
  unblocksIds,
}: {
  node: TreeNode;
  needsYou: number;
  unblocks: number;
  unblocksIds: string;
}) {
  return (
    <span className="mt-auto flex items-center justify-between gap-2 text-micro text-muted-foreground">
      <span className="flex min-w-0 items-center gap-1">
        <span className="truncate">{threadFooter(node)}</span>
        <WorkedTime work={node.work} />
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {needsYou > 0 ? (
          // FR-G5. The dot carries the accent; the text stays a 4.5:1 token (FR-G11).
          <span className="flex items-center gap-1 font-semibold text-foreground">
            <span aria-hidden className="size-1.5 rounded-full bg-status-attention" />
            {needsYou} need you
          </span>
        ) : null}
        {node.startedEarly === true ? (
          <span
            title="Started early: it did not wait for the node it comes after"
            className="flex items-center gap-0.5 font-semibold text-foreground"
          >
            <FastForwardIcon aria-hidden className="size-3" />
            early
          </span>
        ) : null}
        {node.reopens === undefined ? null : (
          // FR-G6: how many times its parent reopened it.
          <span className="font-semibold text-foreground">reopened {node.reopens}</span>
        )}
        {node.backgroundRuns?.map((run) => (
          // Background runs it started; their members are never graph nodes (option1 S42b).
          <span
            key={run.runId}
            data-testid="background-run-badge"
            className="flex items-center gap-1 font-mono text-foreground"
          >
            <LayersIcon aria-hidden className="size-3 text-muted-foreground" />
            {runBadgeText(run)}
          </span>
        ))}
        {unblocks > 0 ? (
          <span
            title={unblocksIds === "" ? undefined : `Unblocks ${unblocksIds}`}
            className="font-semibold text-primary"
          >
            unblocks {unblocksIds === "" ? unblocks : shownTags(unblocksIds)}
          </span>
        ) : null}
      </span>
    </span>
  );
}
