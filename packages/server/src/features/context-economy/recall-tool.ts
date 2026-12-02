/**
 * The `recall` tool: returns an earlier tool result as it was first shown, or the raw text from
 * before a filter. Ports condensed-milk's `cm_recall` (pure core vendored in
 * ./vendor/condensed-milk/recall.ts). History comes from `api.commit(tx => tx.scanEntries(...))`
 * (`ToolExecutionApi` has no `entries()`, dist/harness/types.d.ts:231-270; `Tx.scanEntries`,
 * dist/types.d.ts:948), raw text from the blob store. Read-only, so replay-safe.
 */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  defineTool,
  type EntryRecord,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { z } from "zod";
import { type BlobSha, type BlobStore, isBlobSha } from "./blob-store";
import { type CommandTools, commandOf } from "./command";
import { type FilterRecord, readFilterRecord } from "./details";
import { ENTRY_FOLLOW_MAX, parseEntryRef, renderEntry } from "./recall-entry";
import { RECALL_TOOL_NAME } from "./sections";
import { argsText } from "./vendor/condensed-milk/args-mask";
import {
  buildRecords,
  labelKey,
  lightEntry,
  type LightEntry,
  planRecall,
  type RecallRecord,
  type RecallRequest,
  type RecallScan,
  RECALL_OUTPUT_LINES_MAX,
  RECALL_SCAN_ENTRIES_MAX,
  recallBytesCap,
  renderLines,
  renderRecall,
  toolResultText,
  validateLineOptions,
} from "./vendor/condensed-milk/recall";

const PARAMETERS = {
  type: "object",
  properties: {
    id: {
      type: "string",
      description:
        "The 10-character id from a placeholder (with or without #), the 64-character sha256 from a [raw: …] marker, or a #N from a compaction summary",
    },
    match: {
      type: "string",
      description: "Case-insensitive text in the tool name, command or path; lists matching ids",
    },
    grep: {
      type: "string",
      description:
        "JavaScript regular expression; keeps only matching lines (with numbers). A leading (?i) ignores case",
    },
    offset: { type: "integer", minimum: 1, description: "First line to return (1-based)" },
    limit: { type: "integer", minimum: 1, description: "Number of lines to return" },
    raw: { type: "boolean", description: "Return the text from before the filter" },
  },
  additionalProperties: false,
} as const;

const RecallArgs = z.object({
  id: z.string().optional(),
  match: z.string().optional(),
  grep: z.string().optional(),
  offset: z.number().int().optional(),
  limit: z.number().int().optional(),
  raw: z.boolean().optional(),
});

/** Page size of the history scan. */
const SCAN_PAGE = 1_000;

/** One stored tool result the scan saw, for fetching its text after planning. */
type StoredResult = {
  readonly message: ToolResultMessage;
  readonly record: FilterRecord | undefined;
};

type History = {
  readonly scan: RecallScan;
  readonly results: ReadonlyMap<string, StoredResult>;
  /** Scanned assistant messages by entry id, for the arguments of a masked call. */
  readonly assistants: ReadonlyMap<string, AssistantMessage>;
};

function modelMessage(entry: EntryRecord): Message | undefined {
  return entry.model?.[0];
}

/**
 * The vendored `lightEntry` reads pi CLI session entries (`{ id, parentId, type: "message", message }`).
 * Durable entries in a conversation are linear, so the parent is the previous entry. Labels of
 * command tools become their command line, and a filtered result's record sets `filtered` and,
 * for a sensitive filter, `rawWithheld: "secret"` (vendored recall.ts reads condensed-milk's own
 * details key, which pi-canopy does not write).
 */
function toLightEntry(input: {
  readonly entry: EntryRecord;
  readonly parentId: string | null;
  readonly commandTools: CommandTools;
}): { light: LightEntry; result?: StoredResult; assistant?: AssistantMessage } {
  const { entry } = input;
  const message = modelMessage(entry);
  const light = lightEntry({
    id: String(entry.id),
    parentId: input.parentId,
    type: "message",
    message,
  });
  if (message?.role === "assistant" && light.calls !== undefined) {
    const commands = new Map<string, string>();
    for (const block of message.content) {
      if (block.type !== "toolCall") continue;
      const command = commandOf({
        tools: input.commandTools,
        toolName: block.name,
        args: block.arguments,
      });
      if (command !== undefined) commands.set(block.id, labelKey(command));
    }
    const calls = light.calls.map((call) => ({
      ...call,
      label: commands.get(call.toolCallId) ?? call.label,
    }));
    return { light: { ...light, calls }, assistant: message };
  }
  if (message?.role === "toolResult" && light.kind === "result") {
    const record = readFilterRecord(message.details);
    return {
      light: {
        ...light,
        filtered: record !== undefined,
        ...(record?.sensitive === true ? { rawWithheld: "secret" } : {}),
      },
      result: { message, record },
    };
  }
  return { light };
}

async function readHistory(input: {
  readonly api: ToolExecutionApi;
  readonly commandTools: CommandTools;
  readonly context: Context;
}): Promise<History> {
  const { api } = input;
  // Newest first, at most RECALL_SCAN_ENTRIES_MAX, then reversed: the vendored core takes oldest first.
  const newestFirst = await api.commit(async (tx) => {
    const entries: EntryRecord[] = [];
    let cursor: Parameters<typeof tx.scanEntries>[2];
    do {
      const page = await tx.scanEntries(
        { conversationId: api.conversationId, order: "descending" },
        Math.min(SCAN_PAGE, RECALL_SCAN_ENTRIES_MAX + 1 - entries.length),
        cursor,
      );
      entries.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined && entries.length <= RECALL_SCAN_ENTRIES_MAX);
    return entries;
  }, input.context);
  const truncated = newestFirst.length > RECALL_SCAN_ENTRIES_MAX;
  const entries = newestFirst.slice(0, RECALL_SCAN_ENTRIES_MAX).reverse();
  const branch: LightEntry[] = [];
  const results = new Map<string, StoredResult>();
  const assistants = new Map<string, AssistantMessage>();
  let parentId: string | null = null;
  for (const entry of entries) {
    const { light, result, assistant } = toLightEntry({
      entry,
      parentId,
      commandTools: input.commandTools,
    });
    branch.push(light);
    if (result !== undefined) results.set(light.id, result);
    if (assistant !== undefined) assistants.set(light.id, assistant);
    parentId = light.id;
  }
  const scan = buildRecords(branch, RECALL_SCAN_ENTRIES_MAX);
  return { scan: { ...scan, truncated: scan.truncated || truncated }, results, assistants };
}

function text(value: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text: value }], ...(isError ? { isError: true } : {}) };
}

/** A record for a blob no scanned result names, so the vendored renderer can show it. */
function blobRecord(sha: BlobSha): RecallRecord {
  return {
    id: sha.slice(0, 10),
    entryId: `blob:${sha}`,
    toolCallId: "",
    toolName: "blob",
    label: `[raw: ${sha}]`,
    lineCount: 0,
    size: 0,
    turnsAgo: 0,
    filtered: true,
    isError: false,
    kind: "result",
  };
}

async function contextWindow(api: ToolExecutionApi, context: Context): Promise<number | undefined> {
  const model = (await api.agent(context)).model;
  return model === undefined
    ? undefined
    : api.models.getModel(model.provider, model.modelId)?.contextWindow;
}

/**
 * `#N` from a pi-vcc summary: entry N and the results of its tool calls, as stored. The scan is
 * over this conversation, so a fork reads only the entries it inherits.
 */
async function executeEntryRecall(input: {
  readonly entryId: number;
  readonly request: RecallRequest;
  readonly api: ToolExecutionApi;
  readonly context: Context;
}): Promise<ToolExecutionResult> {
  const { api, context, entryId, request } = input;
  const ref = `#${entryId}`;
  if (request.raw === true)
    return text(
      `${ref} is a message; raw works only with a tool result id or a [raw: …] sha.`,
      true,
    );
  const invalid = validateLineOptions(request);
  if (invalid !== null) return text(invalid, true);
  const page = await api.commit(
    (tx) =>
      tx.scanEntries(
        {
          conversationId: api.conversationId,
          // Durable brands entry ids; N came from a summary built from this store's entry ids.
          minEntryId: entryId as EntryRecord["id"],
          order: "ascending",
        },
        ENTRY_FOLLOW_MAX + 1,
      ),
    context,
  );
  const [first, ...following] = page.items;
  if (first?.id !== entryId) return text(`no entry ${ref} in this thread's history.`, true);
  const body = renderEntry({ first, following });
  if (body === undefined) return text(`entry ${ref} holds no message.`, true);
  const rendered = renderLines({
    ref,
    header: `[recall ${ref}] ${first.kind} — the message as stored, not the current state.`,
    source: body,
    request,
    bytesMax: recallBytesCap(await contextWindow(api, context)),
    linesMax: RECALL_OUTPUT_LINES_MAX,
  });
  return rendered.kind === "error" ? text(rendered.text, true) : text(rendered.text);
}

async function executeRecall(input: {
  readonly request: RecallRequest;
  readonly api: ToolExecutionApi;
  readonly blobs: BlobStore;
  readonly commandTools: CommandTools;
  readonly context: Context;
}): Promise<ToolExecutionResult> {
  const { api, blobs, context } = input;
  const entryRef = parseEntryRef(input.request.id);
  if (entryRef !== undefined && !entryRef.ambiguous)
    return executeEntryRecall({ entryId: entryRef.entryId, request: input.request, api, context });
  const history = await readHistory({ api, commandTools: input.commandTools, context });
  let records = history.scan.records;
  let request = input.request;
  // A 10-digit id is a result id when one has it, else an entry id.
  if (
    entryRef !== undefined &&
    !records.some((record) => record.id === input.request.id?.trim().replace(/^#/, ""))
  )
    return executeEntryRecall({ entryId: entryRef.entryId, request, api, context });
  let blobOnly: BlobSha | undefined;

  // A sha256 from a `[raw: …]` marker: the result that stored it, or the bare blob.
  const sha = request.id?.trim().replace(/^#/, "").toLowerCase();
  if (sha !== undefined && isBlobSha(sha)) {
    const owner = records.find(
      (r) => r.kind === "result" && history.results.get(r.entryId)?.record?.rawSha === sha,
    );
    if (owner !== undefined) {
      request = { ...request, id: owner.id, raw: true };
    } else {
      blobOnly = sha;
      const record = blobRecord(sha);
      records = [record];
      request = { ...request, id: record.id, raw: true };
    }
  }

  const plan = planRecall(records, request, history.scan);
  if (plan.kind === "error") return text(plan.text, true);
  if (plan.kind === "match") return text(plan.text);

  const { record } = plan;
  let shown: string;
  let raw: string | undefined;
  if (blobOnly !== undefined) {
    raw = await blobs.get(blobOnly);
    if (raw === undefined)
      return text(`no stored raw output [raw: ${blobOnly}]. Use match to find ids.`, true);
    shown = raw;
  } else if (record.kind === "args") {
    // The arguments as the model wrote them, from the stored call: not the file on disk now.
    const call = history.assistants
      .get(record.entryId)
      ?.content.find((block) => block.type === "toolCall" && block.id === record.toolCallId);
    if (call?.type !== "toolCall")
      throw new Error(`recall: record ${record.id} has no scanned call`);
    shown = argsText(call.arguments);
  } else {
    const stored = history.results.get(record.entryId);
    if (stored === undefined) throw new Error(`recall: record ${record.id} has no scanned entry`);
    shown = toolResultText(stored.message);
    const rawSha = stored.record?.rawSha;
    if (rawSha !== undefined) {
      raw = await blobs.get(rawSha);
      if (raw === undefined && request.raw === true) {
        return text(
          `#${record.id}: its raw output [raw: ${rawSha}] is missing from the blob store.`,
          true,
        );
      }
    }
  }

  const rendered = renderRecall({
    record,
    text: shown,
    raw,
    request,
    bytesMax: recallBytesCap(await contextWindow(api, context)),
    linesMax: RECALL_OUTPUT_LINES_MAX,
  });
  return rendered.kind === "error" ? text(rendered.text, true) : text(rendered.text);
}

export function createRecallTool(input: {
  readonly blobs: BlobStore;
  readonly commandTools: CommandTools;
}): ToolRegistration {
  return defineTool({
    name: RECALL_TOOL_NAME,
    description:
      "Return an earlier tool result, or a call's arguments, exactly as first shown, by the #id in a `[cm-masked … #id]` " +
      "placeholder, the sha256 in a `[raw: …]` marker, or a `#N` in a compaction summary (that message and " +
      "its tool results). It runs nothing: it shows the old output, not the " +
      "current state (re-run the command for that). Give `id`, or `match` (text in the command or path) to " +
      "list ids. With `id`: `grep` (a JavaScript regular expression; a leading `(?i)` ignores case) keeps " +
      "matching lines, `offset`/`limit` select lines, `raw` returns the text from before a filter.",
    parameters: PARAMETERS,
    replay: "safe",
    execute: async (args, api, context) => {
      const parsed = RecallArgs.safeParse(args);
      if (!parsed.success) return text(`invalid recall arguments: ${parsed.error.message}`, true);
      const { id, match, grep, offset, limit, raw } = parsed.data;
      const request: RecallRequest = {
        ...(id === undefined ? {} : { id }),
        ...(match === undefined ? {} : { match }),
        ...(grep === undefined ? {} : { grep }),
        ...(offset === undefined ? {} : { offset }),
        ...(limit === undefined ? {} : { limit }),
        ...(raw === undefined ? {} : { raw }),
      };
      return executeRecall({
        request,
        api,
        blobs: input.blobs,
        commandTools: input.commandTools,
        context,
      });
    },
  });
}
