import { applyImmutable } from "@earendil-works/chord/delta";
import {
  ConversationTranscript,
  type ConversationView,
  type EntryLoader,
  type TranscriptItem,
} from "@earendil-works/pi-durable";
import type { ForkGroupView, PlanView } from "@pi-canopy/shared/api/views";
import { createStore, type StoreApi } from "zustand/vanilla";
import { parseThreadOps, parseThreadValue } from "./thread-view";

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
};

/**
 * M1 has no entries endpoint, so `loadEarlier()` and `fillGap()` are never called; gaps render as a
 * non-interactive "missed entries" line.
 */
const noEntriesEndpoint: EntryLoader = () =>
  Promise.reject(new Error("Loading earlier entries needs an entries endpoint (not in M1)."));

/** One empty list, so selectors on a thread without forks keep a stable reference. */
const NO_FORKS: readonly ForkGroupView[] = [];
const NO_PLANS: readonly PlanView[] = [];

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createThreadSync(id: string): ThreadSync {
  const transcript = new ConversationTranscript(noEntriesEndpoint);
  let view: ConversationView | undefined;
  const store = createStore<ThreadState>()(() => ({
    items: [],
    docs: {},
    loaded: false,
    error: undefined,
    forks: NO_FORKS,
    plans: NO_PLANS,
  }));

  function take(next: ConversationView): void {
    view = next;
    const merged = transcript.merge(next);
    const state = store.getState();
    if (state.loaded && state.items === merged.items && state.docs === merged.docs) return;
    store.setState({ items: merged.items, docs: merged.docs, loaded: true, error: undefined });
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
  };
}
