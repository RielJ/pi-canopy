import { whenIdle } from "@/lib/when-idle";
import { createContext, startTransition, useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { ThreadContent } from "./layout";

/** Chats built before a tap asks for them. Each is a whole chat's DOM. */
const AHEAD_CHATS = 2;

/** How long the page goes without a touch before it builds again. */
const AFTER_TOUCH_MS = 1_000;

const NONE: readonly ThreadContent[] = [];

/** The chats a tap would most likely open next, likeliest first; their transcripts are loaded. */
const nextThreads = createStore<{ threads: readonly ThreadContent[] }>()(() => ({ threads: NONE }));

/** Names the chats to build ahead. Returns what takes them back. */
export function suggestNext(threads: readonly ThreadContent[]): () => void {
  nextThreads.setState({ threads });
  return () => {
    if (nextThreads.getState().threads === threads) nextThreads.setState({ threads: NONE });
  };
}

/** True inside a chat that is built but was never on screen. */
export const AheadContext = createContext(false);

/** The chats to build hidden, one more each time the page is idle. Those in `kept` are built already. */
export function useAheadThreads({
  kept,
  enabled,
}: {
  kept: readonly ThreadContent[];
  enabled: boolean;
}): readonly ThreadContent[] {
  const threads = useStore(nextThreads, (state) => state.threads);
  const [built, setBuilt] = useState({ threads, count: 0 });
  const count = built.threads === threads ? built.count : 0;
  const wanted = enabled
    ? threads
        .filter(({ threadId }) => !kept.some((chat) => chat.threadId === threadId))
        .slice(0, AHEAD_CHATS)
    : NONE;
  const hasMore = count < wanted.length;
  useEffect(() => {
    if (!hasMore) return;
    let isBuilding = false;
    const build = () => {
      isBuilding = true;
      startTransition(() => setBuilt({ threads, count: count + 1 }));
    };
    let cancel = whenIdle(build);
    // A touch may be the tap that opens a chat, and a build under way would keep it waiting. This
    // later, urgent update takes the place of the build's.
    const onTouch = () => {
      cancel();
      if (isBuilding) setBuilt({ threads, count });
      isBuilding = false;
      const timer = window.setTimeout(() => {
        cancel = whenIdle(build);
      }, AFTER_TOUCH_MS);
      cancel = () => window.clearTimeout(timer);
    };
    const listening = { passive: true, capture: true };
    window.addEventListener("pointerdown", onTouch, listening);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", onTouch, listening);
    };
  }, [hasMore, threads, count]);
  return wanted.slice(0, count);
}
