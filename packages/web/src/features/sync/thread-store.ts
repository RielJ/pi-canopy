import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { applyImmutable } from "@earendil-works/chord/delta";
import {
  ConversationTranscript,
  type ConversationView,
  type EntryLoader,
  type TranscriptItem,
  type TranscriptView,
} from "@earendil-works/pi-durable";
import type { ForkGroupView, PlanView } from "@pi-canopy/shared/api/views";
import { createStore, type StoreApi } from "zustand/vanilla";
import { apiRequest } from "@/lib/api/client";
import { parseEntries, parseThreadOps, parseThreadValue } from "./thread-view";

export type ThreadState = {
  /** The client's whole transcript (`ConversationTranscript.merge`): entries, gaps, "earlier". */
  readonly items: readonly TranscriptItem[];
  /** The view's mounted docs (`pi.live`, `pi.inbox`, …); replaced only when a doc changed. */
  readonly docs: ConversationView["docs"];
  /** True once the first `thread.value` arrived. */
  readonly loaded: boolean;
  /** A protocol or subscription error for this thread, readable as is. */
  readonly error: string | undefined;
  /** The latest `thread.forks` groups (FR-8, FR-10); empty until the first one arrives. */
  readonly forks: readonly ForkGroupView[];
  /** The latest `thread.plans` (W12), in creation order; empty until the first one arrives. */
  readonly plans: readonly PlanView[];
};

export type ThreadSync = {
  readonly id: string;
  readonly store: StoreApi<ThreadState>;
  /** Take a `thread.value`: the view restarts from it and its window joins the transcript. */
  applyValue(value: unknown): void;
  /** Take a `thread.ops`: advance the last value, then merge it. */
  applyOps(ops: unknown): void;
  /** Take a `thread.forks`: its groups replace the previous list. */
  applyForks(groups: readonly ForkGroupView[]): void;
  /** Take a `thread.plans`: its plans replace the previous list. */
  applyPlans(plans: readonly PlanView[]): void;
  /** Record an error the server sent about this subscription. */
  fail(message: string): void;
  /** The subscribe `from` that resumes this transcript (FR-29), or undefined for the newest window. */
  resumeFrom(): string | undefined;
  /**
   * Fetch the page before the oldest entry held and merge it above the window. Once the history's
   * start is reached the `earlier` item is gone. Rejects when the request fails; `items` then stay.
   */
  loadEarlier(): Promise<void>;
  /** Fetch the next page of `gap`, an item of `items`, shrinking or removing it. Rejects like `loadEarlier`. */
  fillGap(gap: Gap): Promise<void>;
};

type Gap = Extract<TranscriptItem, { kind: "gap" }>;

/**
 * The transcript's loader over `GET /threads/:id/entries`. The endpoint sends no cursor, only
 * `more`; the transcript never reads a cursor's contents, only whether `next` is set, so `more`
 * becomes an empty one.
 */
function entriesEndpoint(threadId: string): EntryLoader {
  return async ({ minEntryId, maxEntryId, order }, limit) => {
    const page = await apiRequest("listEntries", {
      params: { id: threadId },
      query: {
        ...(minEntryId === undefined ? {} : { minEntryId: String(minEntryId) }),
        ...(maxEntryId === undefined ? {} : { maxEntryId: String(maxEntryId) }),
        ...(order === undefined ? {} : { order }),
        limit: String(limit),
      },
    });
    const items = parseEntries(page.items);
    return page.more ? { items, next: {} } : { items };
  };
}

/** One empty list, so selectors on a thread without forks keep a stable reference. */
const NO_FORKS: readonly ForkGroupView[] = [];
const NO_PLANS: readonly PlanView[] = [];

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createThreadSync(id: string): ThreadSync {
  const transcript = new ConversationTranscript(entriesEndpoint(id));
  let view: ConversationView | undefined;
  const store = createStore<ThreadState>()(() => ({
    items: [],
    docs: {},
    loaded: false,
    error: undefined,
    forks: NO_FORKS,
    plans: NO_PLANS,
  }));

  function show(merged: TranscriptView): void {
    const state = store.getState();
    if (state.loaded && state.items === merged.items && state.docs === merged.docs) return;
    store.setState({ items: merged.items, docs: merged.docs, loaded: true, error: undefined });
  }

  function take(next: ConversationView): void {
    view = next;
    show(transcript.merge(next));
  }

  return {
    id,
    store,
    applyValue(value) {
      try {
        take(parseThreadValue(value));
      } catch (error) {
        store.setState({ error: describe(error) });
      }
    },
    applyOps(ops) {
      if (view === undefined) return;
      try {
        take(applyImmutable(view, parseThreadOps(ops)));
      } catch (error) {
        store.setState({ error: describe(error) });
      }
    },
    applyForks(groups) {
      store.setState({ forks: groups.length === 0 ? NO_FORKS : groups });
    },
    applyPlans(plans) {
      store.setState({ plans: plans.length === 0 ? NO_PLANS : plans });
    },
    fail(message) {
      store.setState({ error: message });
    },
    resumeFrom() {
      const from = transcript.resume?.from;
      return from === undefined ? undefined : String(from);
    },
    async loadEarlier() {
      show(await transcript.loadEarlier(BACKGROUND_CONTEXT));
    },
    async fillGap(gap) {
      show(await transcript.fillGap(gap, BACKGROUND_CONTEXT));
    },
  };
}
