import type { ThreadState } from "@/features/sync/thread-store";
import { errorMessage } from "@/lib/api/errors";
import { useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import { create, useStore, type StoreApi } from "zustand";
import type { ChatSource, SendInput } from "../chat-source";
import { userText, type TranscriptRow } from "../transcript/transcript-model";

/** A message to a session that slept when it was sent. It left the composer, so it lives here. */
export type WakingSend = {
  readonly input: SendInput;
  /** Messages with the same text sent before this one. One more in the transcript is this one. */
  readonly sameBefore: number;
  readonly state:
    { readonly kind: "waking" } | { readonly kind: "failed"; readonly reason: string };
};

const NONE: readonly WakingSend[] = [];

/** By `ChatSource.id`. Outside the page, so a message that failed is still there on return. */
const useWakingStore = create<{
  readonly bySource: Readonly<Record<string, readonly WakingSend[]>>;
}>(() => ({ bySource: {} }));

function update(sourceId: string, change: (sends: readonly WakingSend[]) => readonly WakingSend[]) {
  useWakingStore.setState(({ bySource }) => ({
    bySource: { ...bySource, [sourceId]: change(bySource[sourceId] ?? NONE) },
  }));
}

/** Adds the send, or replaces it in its place: a retry keeps its request id. */
function put(sourceId: string, send: WakingSend) {
  update(sourceId, (sends) =>
    sends.some(({ input }) => input.requestId === send.input.requestId)
      ? sends.map((other) => (other.input.requestId === send.input.requestId ? send : other))
      : [...sends, send],
  );
}

function remove(sourceId: string, requestId: string) {
  update(sourceId, (sends) => sends.filter(({ input }) => input.requestId !== requestId));
}

function countSame(rows: readonly TranscriptRow[], text: string): number {
  return rows.filter((row) => row.kind === "user" && userText(row.parts).trim() === text).length;
}

export type WakingSends = {
  /** The messages the transcript does not have yet, oldest first. */
  readonly sends: readonly WakingSend[];
  readonly send: (input: SendInput) => void;
  readonly retry: (send: WakingSend) => void;
  readonly discard: (send: WakingSend) => void;
};

/**
 * SL-8 and SL-9 (sessions-spec): what the user sends to a session that sleeps shows in the chat at
 * once, and stays there with its reason when the session could not wake.
 */
export function useWakingSends(source: ChatSource, store: StoreApi<ThreadState>): WakingSends {
  const { mutate } = useMutation({
    mutationFn: ({ input }: WakingSend) => source.send(input),
    onMutate: (send) => put(source.id, { ...send, state: { kind: "waking" } }),
    onSuccess: (_result, { input }) => remove(source.id, input.requestId),
    onError: (error, send) =>
      put(source.id, { ...send, state: { kind: "failed", reason: errorMessage(error) } }),
  });
  const all = useWakingStore((state) => state.bySource[source.id] ?? NONE);
  // A string, so streamed tokens never re-render the page: the row can arrive before the response.
  // A failed send always shows: a row with its text belongs to another message.
  const arrived = useStore(store, (state) =>
    all
      .filter(
        ({ input, sameBefore, state: { kind } }) =>
          kind === "waking" && countSame(state.rows, input.text) > sameBefore,
      )
      .map(({ input }) => input.requestId)
      .join(" "),
  );
  return useMemo(() => {
    const ids = new Set(arrived.split(" "));
    const sends = all.filter(({ input }) => !ids.has(input.requestId));
    return {
      sends,
      send: (input) =>
        mutate({
          input,
          sameBefore:
            countSame(store.getState().rows, input.text) +
            sends.filter((other) => other.input.text === input.text).length,
          state: { kind: "waking" },
        }),
      retry: (send) => mutate(send),
      discard: ({ input }) => remove(source.id, input.requestId),
    };
  }, [all, arrived, mutate, source.id, store]);
}
