import type { ThreadState } from "@/features/sync/thread-store";
import { inboxOf, liveOf } from "@/features/sync/thread-view";
import type { InboxItem } from "@earendil-works/pi-durable";
import type { StoreApi } from "zustand";
import {
  describeFailure,
  queuedRows,
  reconcileRows,
  toRows,
  type TranscriptRow,
} from "./transcript-model";

const NO_INBOX: readonly InboxItem[] = [];

/**
 * A selector for the transcript's rows: entries, then a failed run's line, the run in flight, and
 * queued inputs. It keeps its last answer while none of those inputs changed, so a streamed token
 * (which only changes `pi.live.generation`) returns the same array and re-renders no row.
 */
export function createRowsSelector(): (state: ThreadState) => readonly TranscriptRow[] {
  let items: ThreadState["items"] | undefined;
  let inbox: readonly InboxItem[] | undefined;
  let active: boolean | undefined;
  let failure: string | undefined;
  let rows: readonly TranscriptRow[] = [];

  return (state) => {
    const live = liveOf(state.docs);
    const queued = inboxOf(state.docs).items;
    const nextInbox = queued.length === 0 ? NO_INBOX : queued;
    const nextActive = live.run !== undefined;
    const nextFailure =
      !nextActive && live.runFailure !== undefined ? describeFailure(live.runFailure) : undefined;
    if (
      state.items === items &&
      nextInbox === inbox &&
      nextActive === active &&
      nextFailure === failure
    ) {
      return rows;
    }
    items = state.items;
    inbox = nextInbox;
    active = nextActive;
    failure = nextFailure;

    const next = toRows(state.items);
    if (nextFailure !== undefined) {
      next.push({ kind: "failure", key: `failure-${live.runFailure?.taskId}`, text: nextFailure });
    }
    if (nextActive) next.push({ kind: "live", key: "live" });
    next.push(...queuedRows(nextInbox));
    rows = reconcileRows(rows, next);
    return rows;
  };
}

/**
 * The rows selector for `store`, one per store and shared by the transcript and the outline: each
 * caches its last answer, so stores never share one and both views get the same array.
 */
const selectors = new WeakMap<
  StoreApi<ThreadState>,
  (state: ThreadState) => readonly TranscriptRow[]
>();

export function rowsSelectorFor(
  store: StoreApi<ThreadState>,
): (state: ThreadState) => readonly TranscriptRow[] {
  let selector = selectors.get(store);
  if (selector === undefined) {
    selector = createRowsSelector();
    selectors.set(store, selector);
  }
  return selector;
}
