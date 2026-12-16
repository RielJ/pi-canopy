import type { ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import { assistantRow } from "./row-builder";
import type { ThreadView } from "./thread-fixtures";

/** The parts of the mock API's state an interrupt touches. */
type LiveMockState = {
  readonly threadViews: Record<string, ThreadView>;
  readonly sockets: readonly {
    readonly subscribed: ReadonlySet<string>;
    send(frame: ServerMessage): void;
  }[];
};

/**
 * Dev mock only (FR-22a): a send with `whenBusy: "interrupt"` aborts the run first, like the
 * server. The live reply is saved as a `stopped` assistant row with the text so far, and the
 * composer stops running, in `threadViews` and on every subscribed socket.
 */
export function interruptMockRun(state: LiveMockState, threadId: string): void {
  const view = state.threadViews[threadId];
  const live = view?.rows.find((row) => row.kind === "live");
  if (view === undefined || live === undefined) return;
  const stopped = assistantRow({ seq: live.seq, parts: live.parts, end: "stopped" });
  const composer = { ...view.composer, running: false };
  state.threadViews[threadId] = {
    ...view,
    rows: [...view.rows.filter((row) => row.key !== live.key), stopped],
    composer,
    toolOutput: [],
  };
  const frames: ServerMessage[] = [
    { type: "thread.rows", id: threadId, upsert: [stopped], remove: [live.key] },
    { type: "thread.composer", id: threadId, composer },
  ];
  for (const socket of state.sockets.filter((s) => s.subscribed.has(threadId))) {
    for (const frame of frames) socket.send(frame);
  }
}
