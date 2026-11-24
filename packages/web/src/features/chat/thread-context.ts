import type { ThreadState } from "@/features/sync/thread-store";
import { liveOf } from "@/features/sync/thread-view";
import type { ToolSlot } from "@earendil-works/pi-durable";
import { createContext, use } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";

/** The open thread's store, for the parts that read live state (the run in flight, tool slots). */
export const ThreadStoreContext = createContext<StoreApi<ThreadState> | null>(null);

function useThreadStore(): StoreApi<ThreadState> {
  const store = use(ThreadStoreContext);
  if (store === null) throw new Error("ThreadStoreContext is missing; render inside <Transcript>.");
  return store;
}

/** The in-flight generation; changes on every streamed token, so only the live row reads it. */
export function useLiveGeneration() {
  return useStore(useThreadStore(), (state) => liveOf(state.docs).generation);
}

function slotOf(state: ThreadState, callId: string): ToolSlot | undefined {
  return liveOf(state.docs).tools?.find((slot) => slot.callId === callId);
}

/** A running tool's status; a string, so new output alone doesn't re-render the reader. */
export function useToolSlotStatus(callId: string): ToolSlot["status"] | undefined {
  return useStore(useThreadStore(), (state) => slotOf(state, callId)?.status);
}

/** A running tool's streamed output so far. */
export function useToolSlotOutput(callId: string): string | undefined {
  return useStore(useThreadStore(), (state) => slotOf(state, callId)?.output);
}

/** Lines a running tool's output bounds dropped from the start (0 when none). */
export function useToolSlotDroppedLines(callId: string): number {
  return useStore(useThreadStore(), (state) => slotOf(state, callId)?.droppedLines ?? 0);
}
