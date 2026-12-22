/**
 * Asks the harness's small model for a new thread's title, in the background; a head's title is its
 * tree's too. It is called once, for a head or a driver that was just created, and nothing calls it
 * again: a call that failed, timed out or was cut off by a restart leaves the first-line title. The
 * reply is written only while the record still has that placeholder (`hasPlaceholderTitle`), which
 * any other title write ends.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords } from "../records/thread-records";
import { cleanTitle, TITLE_SYSTEM_PROMPT, titleRequestText } from "./thread-title";

const TIMEOUT_MS = 60_000;

/** Returns at once and never throws. */
export type NameThread = (args: { readonly threadId: ThreadId; readonly message: string }) => void;

export function createNameThread({
  records,
  registry,
  signal,
  log,
  timeoutMs = TIMEOUT_MS,
}: {
  records: ThreadRecords;
  registry: Pick<HarnessRegistry, "get">;
  /** Aborted when the server closes: nothing is written after that. */
  signal: AbortSignal;
  log: Pick<Logger, "info" | "warn">;
  timeoutMs?: number;
}): NameThread {
  async function run(threadId: ThreadId, message: string): Promise<void> {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    const harness = tree === undefined ? undefined : registry.get(tree.harness);
    if (harness === undefined || !harness.ok) return;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const reply = await harness.value.oneShot({
      system: TITLE_SYSTEM_PROMPT,
      input: titleRequestText(message),
      signal: limit,
    });
    if (signal.aborted) return;
    if (!reply.ok) {
      log.info({ threadId, problem: reply.error }, "title: no reply, keeping the first line");
      return;
    }
    const title = cleanTitle(reply.value);
    if (title === undefined) {
      log.info({ threadId }, "title: empty reply, keeping the first line");
      return;
    }
    records.batch(() => {
      const current = records.getThread(threadId);
      if (current?.hasPlaceholderTitle !== true) return;
      records.updateThread({ id: threadId, patch: { title } });
      if (current.parentId === null) records.updateTree({ id: current.treeId, patch: { title } });
    });
  }

  return ({ threadId, message }) => {
    run(threadId, message).catch((err: unknown) => {
      log.warn({ err, threadId }, "title: failed, keeping the first line");
    });
  };
}
