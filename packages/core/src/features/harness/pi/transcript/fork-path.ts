import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import type { EntryKey } from "../../port/ids";
import { activeBranch, isToolResult, transcriptFromEntries, USAGE_KEY } from "./pi-transcript";

/**
 * The entries a fork at `at` holds (the whole branch without it), numbered as the fork's file
 * will number them, or `undefined` when the transcript has no entry with that key.
 *
 * A reply's tool results are entries of their own but show inside the reply, so a fork at a reply
 * takes them along; without them its tool calls would read as unanswered.
 */
export function forkPath(args: {
  readonly entries: readonly OrdinalEntry[];
  readonly at?: EntryKey | undefined;
}): OrdinalEntry[] | undefined {
  const { at } = args;
  const branch = activeBranch(args.entries);
  const end = at === undefined ? branch.length : endOf(at);
  if (end === undefined) return undefined;
  return branch.slice(0, end).map((entry, index) => ({ ordinal: index + 1, entry }));

  function endOf(key: EntryKey): number | undefined {
    const shown = transcriptFromEntries({ entries: args.entries, cwd: "/" });
    if (!shown.some((entry) => entry.key === key)) return undefined;
    const id = key.endsWith(USAGE_KEY) ? key.slice(0, -USAGE_KEY.length) : key;
    const index = branch.findIndex((entry) => entry.id === id);
    if (index === -1) return undefined;
    let last = index;
    for (const [offset, entry] of branch.slice(index + 1).entries()) {
      if (isToolResult(entry)) last = index + 1 + offset;
      else if (entry.type === "message") break;
    }
    return last + 1;
  }
}
