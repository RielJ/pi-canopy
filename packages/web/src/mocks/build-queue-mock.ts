import type { SendMessageRequest } from "@pi-canopy/shared/contract/threads/message-requests";
import type { ChatListItem } from "@pi-canopy/shared/api/views";

/** What a run replays of a send. */
export type QueuedSend = Pick<SendMessageRequest, "text" | "images">;

/**
 * Dev mock of the build queue (W7.2), like the server: a build send on a `queued` thread waits in
 * the queue with its message on the list row; Start takes it out and runs it; abort cancels it.
 */
export type BuildQueueState = {
  threads: ChatListItem[];
  /** The sends waiting in the queue, by thread id, so Start replays them with their images. */
  queuedBuilds: Map<string, QueuedSend>;
};

/** Whether this send waits in the build queue instead of running now. */
export function waitsInQueue(thread: ChatListItem, message: SendMessageRequest): boolean {
  return message.mode === "build" && thread.settings.buildExecution === "queued";
}

/** Puts the thread's send at the back of the queue. */
export function enqueueBuild(
  state: BuildQueueState,
  index: number,
  message: SendMessageRequest,
): void {
  const thread = state.threads[index];
  if (thread === undefined) return;
  const position = 1 + state.threads.filter((t) => t.status.kind === "queued").length;
  state.queuedBuilds.set(thread.id, message);
  state.threads[index] = {
    ...thread,
    status: { kind: "queued", position },
    queuedMessage: { text: message.text, imageCount: message.images?.length ?? 0 },
  };
}

/** Takes the thread out of the queue and shifts the threads behind it up one place. */
function dequeue(state: BuildQueueState, threadId: string, next: ChatListItem["status"]) {
  const index = state.threads.findIndex((t) => t.id === threadId);
  const thread = state.threads[index];
  if (thread?.status.kind !== "queued") return undefined;
  const left = thread.status.position;
  const { queuedMessage, ...rest } = thread;
  state.threads[index] = { ...rest, status: next };
  state.threads.forEach((t, i) => {
    if (t.status.kind === "queued" && t.status.position > left) {
      state.threads[i] = { ...t, status: { kind: "queued", position: t.status.position - 1 } };
    }
  });
  const message = state.queuedBuilds.get(threadId);
  state.queuedBuilds.delete(threadId);
  return message ?? { text: queuedMessage?.text ?? "" };
}

/** A worktree is free: the run starts. Returns the message to run, or `undefined` if none waits. */
export function startQueuedBuild(state: BuildQueueState, threadId: string): QueuedSend | undefined {
  return dequeue(state, threadId, { kind: "building" });
}

/** Cancel (abort on a queued thread): the queue item and its message are gone. */
export function cancelQueuedBuild(state: BuildQueueState, threadId: string): boolean {
  return dequeue(state, threadId, { kind: "idle" }) !== undefined;
}
