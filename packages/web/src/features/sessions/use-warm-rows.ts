import { useThisDevice } from "@/features/settings/sessions/queries";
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
  const client = useSyncClient();
  const rows = groups.flatMap((group) => group.rows);
  const hasShell = rows.some(({ kind }) => kind === "shell");
  // A string, so a new list with the same top rows starts nothing.
  const top = rows
    .flatMap((row) => (row.kind === "thread" ? row.thread.id : []))
    .slice(0, WARM_THREADS)
    .join(" ");
  // A shell's page asks this before it connects.
  useThisDevice({ enabled: hasShell });

  useEffect(() => (hasShell ? whenIdle(preloadShellTerminal) : undefined), [hasShell]);
  useEffect(() => {
    if (top === "") return;
    let isStopped = false;
    const cancel = whenIdle(async () => {
      for (const id of top.split(" ")) {
        if (isStopped) return;
        await client.warm(id);
      }
    });
    return () => {
      isStopped = true;
      cancel();
    };
  }, [client, top]);
}
