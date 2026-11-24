import { z } from "zod";

const ViewSchema = z.looseObject({ docs: z.record(z.string(), z.unknown()).optional() });

/** The parts of the mock API's state an interrupt touches. */
type LiveMockState = {
  readonly threadViews: Record<string, unknown>;
  readonly sockets: readonly {
    readonly subscribed: ReadonlySet<string>;
    send(frame: unknown): void;
  }[];
};

/**
 * Dev mock only (FR-22a): a send with `whenBusy: "interrupt"` aborts the run first, like the
 * server. The thread's `pi.live` goes away, in `threadViews` and on every subscribed socket.
 */
export function interruptMockRun(state: LiveMockState, threadId: string): void {
  const view = ViewSchema.safeParse(state.threadViews[threadId]);
  if (!view.success || view.data.docs?.["pi.live"] === undefined) return;
  const { "pi.live": _ended, ...docs } = view.data.docs;
  state.threadViews[threadId] = { ...view.data, docs };
  const frame = { type: "thread.ops", id: threadId, ops: [["d", ["docs", "pi.live"]]] };
  state.sockets.filter((s) => s.subscribed.has(threadId)).forEach((s) => s.send(frame));
}
