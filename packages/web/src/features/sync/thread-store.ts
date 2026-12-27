import type { PlanView } from "@pi-canopy/shared/plans/plan-view";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { NeedsYouView } from "@pi-canopy/shared/needs-you/needs-you";
import {
  ListRowsResponseSchema,
  type ListRowsResponse,
} from "@pi-canopy/shared/threads/thread-routes";
import type { Key } from "@pi-canopy/shared/keys";
import type {
  ThreadCardsMessage,
  ThreadComposerMessage,
  ThreadHeaderMessage,
  ThreadRowsMessage,
  ThreadSnapshotMessage,
  ThreadStreamMessage,
  ThreadToolOutputMessage,
} from "@pi-canopy/shared/sync/sync";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { AssistantPart, ToolOutputTail } from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  EarlierRow,
  GapRow,
  TranscriptRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import { createStore, type StoreApi } from "zustand/vanilla";
import { API_BASE } from "@/lib/api/client";
import { requestJson } from "@/lib/api/request-json";

export type ThreadState = {
  /** The loaded rows, ascending by `seq` (Q10). An unchanged row keeps its object. */
  readonly rows: readonly TranscriptRow[];
  /**
   * Parts of rows that `thread.stream` appended to since their last upsert, by row key. Kept off
   * `rows` so a streamed token re-renders only the row that reads it.
   */
  readonly streamed: ReadonlyMap<Key, readonly AssistantPart[]>;
  /** Output tails of running tools, by call id (Q17). */
  readonly toolOutput: ReadonlyMap<string, ToolOutputTail>;
  /** The chat header (`thread.snapshot`, `thread.header`); undefined until the first snapshot. */
  readonly header: ThreadHeader | undefined;
  /** The composer's run state and settings; undefined until the first snapshot. */
  readonly composer: ComposerState | undefined;
  /** The thread's open decision cards (contract shape). */
  readonly cards: readonly DecisionCard[];
  /** True once the first `thread.snapshot` arrived. */
  readonly loaded: boolean;
  /** A protocol or subscription error for this thread, readable as is. */
  readonly error: string | undefined;
  /** The thread's fork groups (`thread.snapshot`, `thread.forks`; FR-8, FR-10). */
  readonly forks: readonly ForkGroupView[];
  /** The thread's plans (`thread.snapshot`, `thread.plans`; W12), in creation order. */
  readonly plans: readonly PlanView[];
  /** What the thread and the nodes below it ask the user (`thread.needsYou`; NY-1). */
  readonly needsYou: NeedsYouView;
};

export type ThreadSync = {
  readonly id: string;
  readonly store: StoreApi<ThreadState>;
  /** Take a `thread.snapshot`: everything it carries replaces what was loaded. */
  applySnapshot(
    message: Pick<
      ThreadSnapshotMessage,
      "header" | "rows" | "composer" | "cards" | "forks" | "plans"
    >,
  ): void;
  /** Take a `thread.rows`: upsert by key, delete removed keys. */
  applyRows(message: ThreadRowsMessage): void;
  /** Take a `thread.stream`: append text to one part of one row. */
  applyStream(message: ThreadStreamMessage): void;
  /** Take a `thread.toolOutput`: append to a running tool's tail, or replace it. */
  applyToolOutput(message: ThreadToolOutputMessage): void;
  /** Take a `thread.header`: it replaces the header. */
  applyHeader(message: ThreadHeaderMessage): void;
  /** Take a `thread.composer`. */
  applyComposer(message: ThreadComposerMessage): void;
  /** Take a `thread.cards`: upsert cards by key, delete removed keys. */
  applyCards(message: ThreadCardsMessage): void;
  /** Take a `thread.forks`: its groups replace the previous list. */
  applyForks(groups: readonly ForkGroupView[]): void;
  /** Take a `thread.plans`: its plans replace the previous list. */
  applyPlans(plans: readonly PlanView[]): void;
  /** Take a `thread.needsYou`: its view replaces the previous one. */
  applyNeedsYou(view: NeedsYouView): void;
  /** Record an error the server sent about this subscription. */
  fail(message: string): void;
  /** The subscribe `fromKey` that resumes this transcript: the newest saved row's key. */
  resumeFrom(): Key | undefined;
  /**
   * Fetch the page before the `earlier` row and merge it above. Once the history's start is
   * reached the `earlier` row is gone. Rejects when the request fails; `rows` then stay.
   */
  loadEarlier(): Promise<void>;
  /** Fetch the page above `gap`'s newer side, shrinking or removing it. Rejects like `loadEarlier`. */
  fillGap(gap: GapRow): Promise<void>;
};

/** How many rows one page asks for. */
const PAGE_LIMIT = 50;

/** One empty list per kind, so selectors on an empty thread keep a stable reference. */
const NO_ROWS: readonly TranscriptRow[] = [];
const NO_FORKS: readonly ForkGroupView[] = [];
const NO_PLANS: readonly PlanView[] = [];
const NO_CARDS: readonly DecisionCard[] = [];
const NO_NEEDS_YOU: NeedsYouView = { open: [], answered: [] };
const NO_STREAMED: ReadonlyMap<Key, readonly AssistantPart[]> = new Map();
const NO_OUTPUT: ReadonlyMap<string, ToolOutputTail> = new Map();

function bySeq(a: TranscriptRow, b: TranscriptRow): number {
  return a.seq - b.seq;
}

/**
 * `old` when it holds the same values as `next`. Both come out of the same zod schema, so key order
 * matches and the serialized forms compare equal exactly when the values do.
 */
function kept<T>(old: T, next: T): T {
  return JSON.stringify(old) === JSON.stringify(next) ? old : next;
}

/**
 * The loaded rows above a snapshot that starts part-way through the history, or undefined when it
 * must replace everything. A row's history never changes, so when the snapshot's oldest row is one
 * already loaded, what was loaded above it still holds.
 */
function rowsAbove(
  old: readonly TranscriptRow[],
  next: readonly TranscriptRow[],
): readonly TranscriptRow[] | undefined {
  if (next[0]?.kind !== "earlier") return undefined;
  const oldest = next[1];
  if (oldest === undefined) return undefined;
  const isLoaded = old.some((row) => row.key === oldest.key && row.seq === oldest.seq);
  return isLoaded ? old.filter((row) => row.seq < oldest.seq) : undefined;
}

/**
 * A snapshot's rows by `seq`, below the earlier pages already loaded. Keeps the object of each
 * unchanged row, and the array if all are.
 */
function snapshotRows(
  old: readonly TranscriptRow[],
  next: readonly TranscriptRow[],
): readonly TranscriptRow[] {
  const byKey = new Map(old.map((row) => [row.key, row]));
  const sorted = [...next].sort(bySeq);
  const above = rowsAbove(old, sorted);
  // The rows above bring their own `earlier` row, or none once the history's start is loaded.
  const fresh = above === undefined ? sorted : sorted.slice(1);
  const updated = fresh.map((row) => {
    const before = byKey.get(row.key);
    return before === undefined ? row : kept(before, row);
  });
  const rows = [...(above ?? []), ...updated];
  const isSame = rows.length === old.length && rows.every((row, index) => row === old[index]);
  return isSame ? old : rows;
}

/** `rows` with `upsert` put in by key and `remove` taken out, sorted by `seq`. */
export function mergeRows(
  rows: readonly TranscriptRow[],
  upsert: readonly TranscriptRow[],
  remove: readonly Key[],
): readonly TranscriptRow[] {
  if (upsert.length === 0 && remove.length === 0) return rows;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  for (const key of remove) byKey.delete(key);
  for (const row of upsert) byKey.set(row.key, row);
  return byKey.size === 0 ? NO_ROWS : [...byKey.values()].sort(bySeq);
}

/**
 * `parts` with `append` added to the text of part `index`: a text part's `markdown`, a thinking
 * part's `text`. Undefined when the part is missing (the store drops the delta) or has no text.
 */
export function appendToPart(
  parts: readonly AssistantPart[],
  { part: index, append }: Pick<ThreadStreamMessage, "part" | "append">,
): readonly AssistantPart[] | undefined {
  const part = parts[index];
  if (part === undefined) return undefined;
  switch (part.type) {
    case "text":
      return parts.with(index, { ...part, markdown: part.markdown + append });
    case "thinking":
      return parts.with(index, { ...part, text: part.text + append });
    case "toolCall":
      return undefined;
    default: {
      const _exhaustive: never = part;
      return _exhaustive;
    }
  }
}

/** Call ids of tools that are no longer running in `rows`, whose output tails can go. */
function finishedCalls(rows: readonly TranscriptRow[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.kind !== "assistant" && row.kind !== "live") continue;
    for (const part of row.parts) {
      if (part.type === "toolCall" && part.status !== "running") ids.add(part.id);
    }
  }
  return ids;
}

function fetchRows(threadId: string, before: Key): Promise<ListRowsResponse> {
  const query = new URLSearchParams({ before, limit: String(PAGE_LIMIT) });
  return requestJson({
    url: `${API_BASE}/threads/${encodeURIComponent(threadId)}/rows?${query.toString()}`,
    method: "GET",
    schema: ListRowsResponseSchema,
  });
}

export function createThreadSync(id: string): ThreadSync {
  const store = createStore<ThreadState>()(() => ({
    rows: NO_ROWS,
    streamed: NO_STREAMED,
    toolOutput: NO_OUTPUT,
    header: undefined,
    composer: undefined,
    cards: NO_CARDS,
    loaded: false,
    error: undefined,
    forks: NO_FORKS,
    plans: NO_PLANS,
    needsYou: NO_NEEDS_YOU,
  }));

  /** Merge rows; drop streamed copies the change replaces and tails of tools that finished. */
  function change(upsert: readonly TranscriptRow[], remove: readonly Key[]): void {
    const state = store.getState();
    const rows = mergeRows(state.rows, upsert, remove);
    let { streamed, toolOutput } = state;
    const touched = [...remove, ...upsert.map((row) => row.key)];
    if (touched.some((key) => streamed.has(key))) {
      const next = new Map(streamed);
      for (const key of touched) next.delete(key);
      streamed = next.size === 0 ? NO_STREAMED : next;
    }
    const done = finishedCalls(upsert);
    if ([...done].some((callId) => toolOutput.has(callId))) {
      const next = new Map(toolOutput);
      for (const callId of done) next.delete(callId);
      toolOutput = next.size === 0 ? NO_OUTPUT : next;
    }
    store.setState({ rows, streamed, toolOutput });
  }

  /**
   * Merge a fetched page. `asker` (the `earlier` or `gap` row that asked for it) moves above the
   * page, pointing at its oldest row, while more rows exist; otherwise it goes.
   */
  function mergePage(page: ListRowsResponse, asker: EarlierRow | GapRow): void {
    const [first] = page.rows;
    if (!page.more || first === undefined) {
      change(page.rows, [asker.key]);
      return;
    }
    const moved: TranscriptRow = { ...asker, seq: first.seq - 1, before: first.key };
    change([...page.rows, moved], []);
  }

  return {
    id,
    store,
    applySnapshot(message) {
      // A thread shown from memory gets a full snapshot too: unchanged values redraw nothing.
      const old = store.getState();
      store.setState({
        rows: snapshotRows(old.rows, message.rows),
        streamed: NO_STREAMED,
        toolOutput: NO_OUTPUT,
        header: kept(old.header, message.header),
        composer: kept(old.composer, message.composer),
        cards: message.cards.length === 0 ? NO_CARDS : kept(old.cards, message.cards),
        forks: message.forks.length === 0 ? NO_FORKS : kept(old.forks, message.forks),
        plans: message.plans.length === 0 ? NO_PLANS : kept(old.plans, message.plans),
        loaded: true,
        error: undefined,
      });
    },
    applyRows(message) {
      change(message.upsert, message.remove);
    },
    applyStream(message) {
      const state = store.getState();
      const row = state.rows.find((each) => each.key === message.key);
      if (row?.kind !== "live" && row?.kind !== "assistant") return;
      const parts = appendToPart(state.streamed.get(message.key) ?? row.parts, message);
      if (parts === undefined) return;
      store.setState({ streamed: new Map(state.streamed).set(message.key, parts) });
    },
    applyToolOutput({ callId, append, replace, droppedLines }) {
      const { toolOutput } = store.getState();
      const text = (replace ? "" : (toolOutput.get(callId)?.text ?? "")) + append;
      store.setState({
        toolOutput: new Map(toolOutput).set(callId, { callId, text, droppedLines }),
      });
    },
    applyHeader(message) {
      store.setState({ header: message.header });
    },
    applyComposer(message) {
      store.setState({ composer: message.composer });
    },
    applyCards({ upsert, remove }) {
      const byKey = new Map(store.getState().cards.map((card) => [card.key, card]));
      for (const key of remove) byKey.delete(key);
      for (const card of upsert) byKey.set(card.key, card);
      store.setState({ cards: byKey.size === 0 ? NO_CARDS : [...byKey.values()] });
    },
    applyForks(groups) {
      store.setState({ forks: groups.length === 0 ? NO_FORKS : groups });
    },
    applyPlans(plans) {
      store.setState({ plans: plans.length === 0 ? NO_PLANS : plans });
    },
    applyNeedsYou(view) {
      store.setState({ needsYou: view });
    },
    fail(message) {
      store.setState({ error: message });
    },
    resumeFrom() {
      const { rows } = store.getState();
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row !== undefined && row.kind !== "live" && row.kind !== "queued") return row.key;
      }
      return undefined;
    },
    async loadEarlier() {
      const earlier = store.getState().rows.find((row) => row.kind === "earlier");
      if (earlier === undefined) return;
      mergePage(await fetchRows(id, earlier.before), earlier);
    },
    async fillGap(gap) {
      const page = await fetchRows(id, gap.before);
      // The page reached the row below the gap: nothing is missing any more.
      if (page.rows.some((row) => row.key === gap.after)) {
        change(page.rows, [gap.key]);
        return;
      }
      mergePage(page, gap);
    },
  };
}
