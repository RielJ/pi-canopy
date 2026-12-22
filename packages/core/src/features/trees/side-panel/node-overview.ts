/**
 * The Overview tab from what core knows: the record, and the harness's transcript. Empty or null
 * where core has no source yet: the context gauge (a harness reports usage per turn, not how full
 * the context is), cost, skills and todos.
 */
import type { ThreadOverview, UsageTotalsView } from "@pi-canopy/shared/side-panel/side-panel";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";

/** The sum, or null when a turn did not report the number. */
export const sum = (values: readonly (number | null)[]): number | null =>
  values.reduce<number | null>(
    (total, value) => (total === null || value === null ? null : total + value),
    0,
  );

function usageTotals(entries: readonly TranscriptEntry[]): UsageTotalsView | null {
  const usages = entries.flatMap((entry) => (entry.kind === "usage" ? [entry.usage] : []));
  if (usages.length === 0) return null;
  return {
    // The harness saves one entry per model reply.
    requests: entries.filter(({ kind }) => kind === "assistant").length,
    input: usages.reduce((total, { input }) => total + input, 0),
    output: usages.reduce((total, { output }) => total + output, 0),
    cacheRead: sum(usages.map(({ cacheRead }) => cacheRead)),
    cacheWrite: sum(usages.map(({ cacheWrite }) => cacheWrite)),
    cost: null,
  };
}

function toolCalls(entries: readonly TranscriptEntry[]): ThreadOverview["toolCalls"] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind !== "assistant") continue;
    for (const part of entry.parts) {
      if (part.type === "toolCall") counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
    }
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * A turn is a user message with a reply after it, and its time runs from that message to its last
 * reply. A turn whose times the harness did not save adds none.
 */
function turnsOf(
  entries: readonly TranscriptEntry[],
): Pick<ThreadOverview, "turns" | "workingMs" | "lastRunAt"> {
  let turns = 0;
  let workingMs = 0;
  let lastRunAt: number | null = null;
  let isOpen = false;
  let from: number | undefined;
  for (const entry of entries) {
    if (entry.kind === "user") {
      isOpen = false;
      from = entry.at;
    } else if (entry.kind === "assistant") {
      if (!isOpen) turns += 1;
      isOpen = true;
      if (entry.at === undefined) continue;
      if (from !== undefined) workingMs += Math.max(0, entry.at - from);
      from = entry.at;
      lastRunAt = entry.at;
    }
  }
  return { turns, workingMs, lastRunAt };
}

export function nodeOverview({
  thread,
  entries,
}: {
  readonly thread: Pick<ThreadRecord, "mode" | "role" | "owns">;
  readonly entries: readonly TranscriptEntry[];
}): ThreadOverview {
  return {
    context: null,
    usage: usageTotals(entries),
    toolCalls: toolCalls(entries),
    ...turnsOf(entries),
    owns: thread.role === "build" ? [...thread.owns] : null,
    skills: { picked: [], read: [], missing: [] },
    todos: null,
    // Every node has a repository, and its harness's own shell and edit tools.
    access: { kind: "shell", run: thread.mode },
  };
}

/** The session's saved transcript. Opens no session; empty without one, or with no harness. */
export function createReadTranscript({
  records,
  registry,
}: {
  records: Pick<ThreadRecords, "getTree">;
  registry: Pick<HarnessRegistry, "get">;
}): (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]> {
  return async ({ sessionId, treeId }) => {
    const tree = records.getTree(treeId);
    if (sessionId === null || tree === undefined) return [];
    const harness = registry.get(tree.harness);
    if (!harness.ok) return [];
    const entries = await harness.value.transcript({ sessionId });
    return entries.ok ? entries.value : [];
  };
}
