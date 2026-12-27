import type { AnyHandler } from "msw";
import type { ChatListItem } from "./chat-list-item";
import { mockContractRoute, mockError } from "./mock-route";

/**
 * `POST /threads/:id/feature-complete` and its `/dismiss`: the user confirms that every session this
 * one started is finished, or puts the card away. The summary goes; without one it is a 409.
 */
export function startedSessionsHandlers({
  state,
  wait,
  pushThread,
}: {
  state: { threads: ChatListItem[] };
  wait: () => Promise<unknown>;
  /** The server pushes a thread's header after a write. */
  pushThread: (threadId: string) => void;
}): AnyHandler[] {
  return (["confirmFeatureComplete", "dismissFeatureComplete"] as const).map((route) =>
    mockContractRoute(route, async ({ params }) => {
      await wait();
      const thread = state.threads.find((candidate) => candidate.id === params.id);
      if (thread === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such thread." });
      }
      const started = thread.started;
      if (started?.completeSummary === undefined) {
        return mockError({
          status: 409,
          code: "conflict",
          message: "This session has nothing to confirm.",
        });
      }
      state.threads = state.threads.map((candidate) =>
        candidate.id === thread.id
          ? { ...thread, started: { sessions: started.sessions } }
          : candidate,
      );
      pushThread(thread.id);
      return { ok: true };
    }),
  );
}
