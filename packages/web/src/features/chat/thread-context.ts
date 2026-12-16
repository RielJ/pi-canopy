import type { ThreadState } from "@/features/sync/thread-store";
import type { Key } from "@pi-canopy/shared/contract/keys";
import type {
  AssistantPart,
  ToolOutputTail,
} from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { createContext, use } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";

/** The open thread's store, for the parts that read streamed state (live text, tool output). */
export const ThreadStoreContext = createContext<StoreApi<ThreadState> | null>(null);

function useThreadStore(): StoreApi<ThreadState> {
  const store = use(ThreadStoreContext);
  if (store === null) throw new Error("ThreadStoreContext is missing; render inside <Transcript>.");
  return store;
}

/**
 * A row's parts with the text `thread.stream` appended since its last upsert. Changes on every
 * streamed token, so only the row being streamed should read it.
 */
export function useStreamedParts(row: {
  readonly key: Key;
  readonly parts: readonly AssistantPart[];
}): readonly AssistantPart[] {
  return useStore(useThreadStore(), (state) => state.streamed.get(row.key) ?? row.parts);
}

/** A running tool's output tail so far (Q17); undefined before its first output. */
export function useToolOutput(callId: string): ToolOutputTail | undefined {
  return useStore(useThreadStore(), (state) => state.toolOutput.get(callId));
}
