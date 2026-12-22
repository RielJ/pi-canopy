/**
 * Asks the harness's small model for a new tree's title, in the background. `POST /roots` calls it
 * once, for a tree it just created, and nothing calls it again: a call that failed, timed out or
 * was cut off by a restart leaves the first-line title. The reply is written only while the record
 * still has that placeholder (`hasPlaceholderTitle`), which any other title write ends.
 */
import type { TreeId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords } from "../records/thread-records";
import { cleanTitle, TITLE_SYSTEM_PROMPT, titleRequestText } from "./thread-title";

const TIMEOUT_MS = 60_000;

/** Returns at once and never throws. */
export type NameTree = (args: { readonly treeId: TreeId; readonly message: string }) => void;

export function createNameTree({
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
}): NameTree {
  async function run(treeId: TreeId, message: string): Promise<void> {
    const tree = records.getTree(treeId);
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
      log.info({ treeId, problem: reply.error }, "title: no reply, keeping the first line");
      return;
    }
    const title = cleanTitle(reply.value);
    if (title === undefined) {
      log.info({ treeId }, "title: empty reply, keeping the first line");
      return;
    }
    records.batch(() => {
      if (records.getThread(treeId)?.hasPlaceholderTitle !== true) return;
      records.updateThread({ id: treeId, patch: { title } });
      records.updateTree({ id: treeId, patch: { title } });
    });
  }

  return ({ treeId, message }) => {
    run(treeId, message).catch((err: unknown) => {
      log.warn({ err, treeId }, "title: failed, keeping the first line");
    });
  };
}
