import type { ThreadState } from "@/features/sync/thread-store";
import type { StoreApi } from "zustand";
import type { TranscriptRow } from "./transcript-model";

/**
 * The transcript's rows. The server sends every row ready to draw (failure, live and queued rows
 * included) and the store keeps an unchanged row's object, so a streamed token (kept apart in
 * `streamed`) returns the same array and re-renders no row.
 */
function selectRows(state: ThreadState): readonly TranscriptRow[] {
  return state.rows;
}

/** The rows selector; one for every store, shared by the transcript and the outline. */
export function rowsSelectorFor(
  _store: StoreApi<ThreadState>,
): (state: ThreadState) => readonly TranscriptRow[] {
  return selectRows;
}
