import { useThisDevice } from "@/features/settings/sessions/queries";
import { suggestNext } from "@/features/panes/ahead-threads";
import type { ThreadContent } from "@/features/panes/layout";
import { preloadShellTerminal } from "@/features/shells/load-shell-terminal";
import { useSyncClient } from "@/features/sync/sync-provider";
import { whenIdle } from "@/lib/when-idle";
import { useEffect } from "react";
import type { SessionGroup } from "./session-rows";

/** Rows from the top whose transcripts load before a tap. A long transcript is about 10 KB sent. */
const WARM_THREADS = 5;

/**
 * Loads what a tap on a row would wait for, once the page is idle: the transcripts of the top rows,
 * one after the other, and the terminal's code if there is a shell.
 */
export function useWarmRows(groups: readonly SessionGroup[]): void {
  const rows = groups.flatMap((group) => group.rows);
  const hasShell = rows.some(({ kind }) => kind === "shell");
  useWarmThreads(
    rows.flatMap((row) => (row.kind === "thread" ? row.thread : [])).slice(0, WARM_THREADS),
  );
  // A shell's page asks this before it connects.
  useThisDevice({ enabled: hasShell });

  useEffect(() => (hasShell ? whenIdle(preloadShellTerminal) : undefined), [hasShell]);
}

/** Loads these transcripts once the page is idle, one after the other, then has their chats built. */
export function useWarmThreads(threads: readonly { id: string; rootId: string }[]): void {
  const client = useSyncClient();
  // A string, so a new list with the same threads starts nothing.
  const wanted = threads.map(({ id, rootId }) => `${rootId}/${id}`).join(" ");
  useEffect(() => {
    if (wanted === "") return;
    let isStopped = false;
    let takeBack: (() => void) | undefined;
    const next = wanted.split(" ").map((key): ThreadContent => {
      const [rootId = "", threadId = ""] = key.split("/");
      return { kind: "thread", rootId, threadId };
    });
    const cancel = whenIdle(async () => {
      for (const { threadId } of next) {
        if (isStopped) return;
        await client.warm(threadId);
      }
      if (!isStopped) takeBack = suggestNext(next);
    });
    return () => {
      isStopped = true;
      cancel();
      takeBack?.();
    };
  }, [client, wanted]);
}
