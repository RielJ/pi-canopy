/**
 * Reads a conversation's entries for the recall tools. `ToolExecutionApi` has no `entries()`
 * (dist/harness/types.d.ts:231-270), so this pages through `tx.scanEntries` (dist/types.d.ts:948)
 * inside `api.commit`. Read-only.
 */
import type { EntryRecord, ToolExecutionApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";

/** Page size of the history scan. */
const SCAN_PAGE = 1_000;

/**
 * The newest `max` entries, oldest first. `truncated` is true when older entries were left out.
 */
export async function scanConversationEntries(input: {
  readonly api: ToolExecutionApi;
  readonly context: Context;
  readonly max: number;
}): Promise<{ readonly entries: readonly EntryRecord[]; readonly truncated: boolean }> {
  const { api, max } = input;
  const newestFirst = await api.commit(async (tx) => {
    const entries: EntryRecord[] = [];
    let cursor: Parameters<typeof tx.scanEntries>[2];
    do {
      const page = await tx.scanEntries(
        { conversationId: api.conversationId, order: "descending" },
        Math.min(SCAN_PAGE, max + 1 - entries.length),
        cursor,
      );
      entries.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined && entries.length <= max);
    return entries;
  }, input.context);
  return {
    entries: newestFirst.slice(0, max).toReversed(),
    truncated: newestFirst.length > max,
  };
}
