/**
 * The `vcc_recall` tool: pi-vcc 0.12.1's recall (src/tools/recall.ts) over Durable entries instead
 * of a session JSONL file. Search (keywords or a regex), `range`, `expand`, `mode: 'touched'` and
 * `#N:path` run the vendored core unchanged (./vendor/pi-vcc/recall-run.ts); only the view differs.
 * `#N` is the Durable entry id, the same number compaction summaries print, so a summary ref and a
 * `recall` id name the same message.
 *
 * Durable conversations have no edited or retried branches, so `scope: 'all'` reads the same
 * entries as the default. Read-only, so replay-safe.
 */
import type { Message } from "@earendil-works/pi-ai";
import {
  CompactionEntry,
  defineTool,
  type EntryRecord,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { scanConversationEntries } from "./entry-scan";
import type { LoadedMessages } from "./vendor/pi-vcc/load-messages";
import { renderMessage } from "./vendor/pi-vcc/render-entries";
import { normalizeToolParams, parseToolRequest } from "./vendor/pi-vcc/recall-request";
import { type RecallPagingHints, type RecallView, runRecall } from "./vendor/pi-vcc/recall-run";
import type { RecallScope } from "./vendor/pi-vcc/recall-scope";
import { RECALL_SCAN_ENTRIES_MAX } from "./vendor/condensed-milk/recall";

export const VCC_RECALL_TOOL_NAME = "vcc_recall";

/** pi-vcc's tool paging hints (src/tools/recall.ts), verbatim. */
const TOOL_PAGING_HINTS: RecallPagingHints = {
  outOfRange: (_query, _scope, totalPages, truncated) =>
    truncated
      ? `Use a page between 1 and ${totalPages}.`
      : `Use a page between 1 and ${totalPages}, or refine your query.`,
  nextPage: (_query, scope, page) =>
    `\n--- Use page:${page}${scope === "all" ? " with scope:'all'" : ""} for more results ---`,
  skipCurrentTurn: true,
  aroundHit: (n, scope) =>
    `\n--- Read around a hit: range:[${Math.max(0, n - 3)}, ${n + 3}]; full text: expand:[${n}]${scope === "all" ? " (with scope:'all')" : ""} ---`,
};

/** pi-vcc's description (src/tools/recall.ts), verbatim. */
const DESCRIPTION = [
  "Recall earlier parts of this session, including anything dropped by compaction.",
  "Use it before saying the context is gone.",
  "",
  "Pick one per call:",
  "- query: keyword search (regex works), 5 results per page.",
  "- range: [from, to]: entries #from..#to in order, 20 per page.",
  "- expand: [N, ...]: full text of those entries.",
  "- mode: 'touched': files worked on, with entry indices.",
  "- query '#N:path': file content from entry N ('#N:path:full' for all lines).",
  "",
  "Add to any of them:",
  "- page: next page of query, range or touched results.",
  "- scope: 'lineage' (default) reads the current conversation path; 'all' also",
  "  reads edited or retried branches.",
  "",
  "#N is the number shown in summary refs like (#12) and in recall results.",
  "Only the current session is searchable. One result is capped at 50 KB.",
].join("\n");

/** pi-vcc's parameters (its TypeBox schema as JSON Schema), descriptions verbatim. */
const PARAMETERS = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description:
        "What to recall, in plain keywords (e.g. 'redis cache decision'). Multi-word queries are ranked by relevance. A regex pattern also works. '#N:path' instead shows a file's content from entry N.",
    },
    range: {
      type: "array",
      items: { type: "number" },
      minItems: 2,
      maxItems: 2,
      description:
        "[from, to]: every entry from #from to #to (inclusive) in order, 20 per page. #N is the number in summary refs like (#12) and in recall results.",
    },
    expand: {
      type: "array",
      items: { type: "number" },
      description:
        "#N indices to return full content for (from summary refs like (#12) or recall results).",
    },
    page: {
      type: "number",
      description: "Page number (1-based) for query, range or touched results. Default: 1.",
    },
    scope: {
      anyOf: [
        { type: "string", const: "lineage" },
        { type: "string", const: "all" },
      ],
      description:
        "Default 'lineage' covers the active conversation path. Use 'all' to also reach messages from other branches, such as turns that were edited or retried.",
    },
    mode: {
      anyOf: [
        { type: "string", const: "hybrid" },
        { type: "string", const: "touched" },
      ],
      description:
        "hybrid (default) = normal recall; touched = files worked on, by path, with entry indices. The touched list misses files written via apply_patch (paths inside the diff) or bash redirects.",
    },
  },
} as const;

/** One conversation message with the entry it came from. */
type NumberedMessage = { readonly entryId: number; readonly message: Message };

/**
 * The conversation's messages, numbered by entry id. Head markers (a compaction summary as a user
 * message) and system messages (prompt-section patches) are not conversation, as pi-vcc skips its
 * compaction and system entries.
 */
export function numberedMessages(entries: readonly EntryRecord[]): NumberedMessage[] {
  const out: NumberedMessage[] = [];
  for (const entry of entries) {
    if (entry.kind === CompactionEntry.kind) continue;
    for (const message of entry.model ?? []) {
      if (message.role === "system") continue;
      out.push({ entryId: entry.id, message });
    }
  }
  return out;
}

/**
 * pi-vcc's `findCurrentTurn` over entries: the last user message and everything after it, when
 * something follows it and no compaction came after it (the start of the turn may then have left
 * the context).
 */
function currentTurn(
  entries: readonly EntryRecord[],
  messages: readonly NumberedMessage[],
): Set<number> {
  const lastUser = messages.findLastIndex(({ message }) => message.role === "user");
  if (lastUser < 0 || lastUser === messages.length - 1) return new Set();
  const userEntry = messages[lastUser]?.entryId ?? 0;
  const compactedSince = entries.some(
    (entry) => entry.kind === CompactionEntry.kind && entry.id > userEntry,
  );
  if (compactedSince) return new Set();
  return new Set(messages.slice(lastUser).map(({ entryId }) => entryId));
}

/** pi-vcc's `RecallView`, over a conversation's entries instead of a session file. */
export function entriesRecallView(
  entries: readonly EntryRecord[],
  scope: RecallScope = "lineage",
): RecallView {
  const messages = numberedMessages(entries);
  const cache = new Map<boolean, LoadedMessages>();
  let turn: Set<number> | undefined;
  const view: RecallView = {
    scope,
    load(full) {
      let loaded = cache.get(full);
      if (loaded === undefined) {
        loaded = {
          rendered: messages.map(({ entryId, message }) => renderMessage(message, entryId, full)),
          rawMessages: messages.map(({ message }) => message),
        };
        cache.set(full, loaded);
      }
      return loaded;
    },
    // Both scopes read the same entries (no edited or retried branches), so widening is a no-op.
    widen: () => view,
    currentTurn() {
      turn ??= currentTurn(entries, messages);
      return turn;
    },
  };
  return view;
}

function text(value: string): ToolExecutionResult {
  return { output: [{ type: "text", text: value }] };
}

export function createVccRecallTool(): ToolRegistration {
  return defineTool({
    name: VCC_RECALL_TOOL_NAME,
    description: DESCRIPTION,
    parameters: PARAMETERS,
    replay: "safe",
    execute: async (args, api, context) => {
      // pi runs normalizeToolParams as `prepareArguments`, before validation; here it runs first.
      const request = parseToolRequest(normalizeToolParams(args));
      const { entries } = await scanConversationEntries({
        api,
        context,
        max: RECALL_SCAN_ENTRIES_MAX,
      });
      return text(runRecall(request, entriesRecallView(entries, request.scope), TOOL_PAGING_HINTS));
    },
  });
}
