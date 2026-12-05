/**
 * M3 masking planner: which old tool results and tool-call arguments to replace with placeholders,
 * as Durable `ContextEdit`s. Pure and deterministic over the entries it is given (the active range,
 * oldest first, with earlier mask edits), so a restart or another client derives the same plan, and
 * re-planning right after applying a plan yields nothing.
 *
 * What stays verbatim (plan "Decisions", row "What is stale"):
 * - the newest `keepRecentTokens` and the newest `keepRecentRounds` tool rounds;
 * - the newest result per tool and label (command or path), and the newest error;
 * - results of tools outside `maskableTools` (recall, canopy coordination tools, anything new);
 * - results under `minResultChars`, results with images, and entries already edited.
 */
import type { ContextEdit, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import type { Message, ToolCall } from "@earendil-works/pi-ai";
import type { CommandTools } from "../command";
import { toolResultText } from "../vendor/condensed-milk/recall";
import { callLabel, isPlaceholder, maskAssistantArgs, maskResultMessage } from "./mask-message";

/** The fields of a Durable entry the planner reads. */
export type MaskEntry = Pick<EntryRecord, "id" | "kind" | "model" | "edits" | "head">;

export type MaskPolicy = {
  /** Newest context (chars/4 estimate) that stays verbatim. */
  readonly keepRecentTokens: number;
  /** Newest assistant tool rounds that stay verbatim, however small. */
  readonly keepRecentRounds: number;
  /** A result shorter than this stays: its placeholder would save too little. */
  readonly minResultChars: number;
  /** Tools whose results may be masked. Any other tool's result stays. */
  readonly maskableTools: ReadonlySet<string>;
};

/**
 * measured (`harness.sqlite`, 1,970 tool results): these tools produce 99% of the result text.
 * Recall and canopy's coordination tools (`finish`, `ask`, `send`, `tree_recall`, …) are left out
 * on purpose: their results are short and the node acts on them later.
 */
export const DEFAULT_MASKABLE_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "read",
  "run",
  "run_check",
  "grep",
  "ls",
  "ffgrep",
  "fffind",
  "web_read",
  "web_search",
  "agent_browser",
  "agent_browser_code",
  "branch_read",
]);

export const DEFAULT_MASK_POLICY: MaskPolicy = {
  // measured (`pnpm replay-masking`, 69 recorded threads, cold steps only): the plan's 25k tokens
  // and 6 rounds saved 0.3% of spend, 10k and 3 rounds 1.4%, 5k and 2 rounds 2.1%. 10k/3 keeps
  // three rounds verbatim, so the model rarely loses output it is still working from.
  // In chars/4 units, like Durable's keepRecentTokens: 10k here is about 19k billed tokens.
  keepRecentTokens: 10_000,
  keepRecentRounds: 3,
  // From the plan: "anything under 1,000 chars" stays.
  minResultChars: 1_000,
  maskableTools: DEFAULT_MASKABLE_TOOLS,
};

export type MaskPlan = {
  readonly edits: readonly ContextEdit[];
  /** Estimated tokens removed from every later request (chars/4). */
  readonly savedTokens: number;
  /** Estimated tokens each edit removes, by target (chars/4). A compaction drops earlier targets. */
  readonly savedByTarget: ReadonlyMap<EntryId, number>;
  readonly results: number;
  readonly args: number;
};

/** derived: pi-ai's `estimateMessageTokens` and Durable's cut both use chars/4. */
const CHARS_PER_TOKEN = 4;

/** Text characters a message sends (images not counted). */
export function messageChars(message: Message): number {
  switch (message.role) {
    case "system":
    case "user":
      return typeof message.content === "string"
        ? message.content.length
        : message.content.reduce(
            (sum, block) => sum + (block.type === "text" ? block.text.length : 0),
            0,
          );
    case "assistant":
      return message.content.reduce((sum, block) => {
        switch (block.type) {
          case "text":
            return sum + block.text.length;
          case "thinking":
            return sum + block.thinking.length;
          case "toolCall":
            return sum + block.name.length + JSON.stringify(block.arguments).length;
          default: {
            const _exhaustive: never = block;
            return _exhaustive;
          }
        }
      }, 0);
    case "toolResult":
      return toolResultText(message).length;
    default: {
      const _exhaustive: never = message;
      return _exhaustive;
    }
  }
}

/** The one message an entry contributes, or `undefined` for none or several. */
function soleMessage(model: readonly Message[] | undefined): Message | undefined {
  return model?.length === 1 ? model[0] : undefined;
}

type Indexed = {
  readonly entry: MaskEntry;
  /** What the entry contributes now: the edit's messages when an earlier mask replaced it. */
  readonly effective: readonly Message[];
  readonly edited: boolean;
};

function indexEntries(entries: readonly MaskEntry[]): Indexed[] {
  const edits = new Map<number, ContextEdit>();
  for (const entry of entries) for (const edit of entry.edits ?? []) edits.set(edit.target, edit);
  return entries.map((entry) => {
    const edit = edits.get(entry.id);
    const effective =
      edit === undefined ? (entry.model ?? []) : edit.action === "omit" ? [] : edit.messages;
    return { entry, effective, edited: edit !== undefined };
  });
}

/**
 * Index of the oldest entry that stays verbatim: walking back from the newest, the first entry at
 * which both the token and the round budget are met. Entries before it are candidates.
 */
function cutoffIndex(indexed: readonly Indexed[], policy: MaskPolicy): number {
  let tokens = 0;
  let rounds = 0;
  for (let index = indexed.length - 1; index >= 0; index--) {
    const item = indexed[index];
    if (item === undefined) continue;
    for (const message of item.effective) {
      tokens += messageChars(message) / CHARS_PER_TOKEN;
      if (message.role === "assistant" && message.content.some((b) => b.type === "toolCall"))
        rounds++;
    }
    if (tokens >= policy.keepRecentTokens && rounds >= policy.keepRecentRounds) return index;
  }
  return 0;
}

/** The plan for this range, or `undefined` when nothing is worth masking. */
export function planMask(input: {
  readonly entries: readonly MaskEntry[];
  readonly policy: MaskPolicy;
  readonly commandTools: CommandTools;
  /**
   * A result at least this long is masked even when it is the newest of its label, once it is
   * older than the recent window (NC3). Without it a unique command (most `bash` calls: `cd x &&
   * cat …`) is always the newest of its label, so its output never masks (thread 17588: 0 of 47
   * results over 1,500 chars were maskable). The newest error stays either way.
   */
  readonly largeResultChars?: number | undefined;
}): MaskPlan | undefined {
  const { policy, commandTools } = input;
  const indexed = indexEntries(input.entries);
  const cutoff = cutoffIndex(indexed, policy);
  if (cutoff === 0) return undefined;

  // Pair each result with its call: a call id can repeat across turns (Kimi sends "bash:0"), so
  // the newest assistant before the result wins.
  const calls = new Map<string, ToolCall>();
  const labelOf = new Map<number, string>();
  const newestByLabel = new Map<string, number>();
  let newestError: number | undefined;
  indexed.forEach(({ entry }, index) => {
    const message = soleMessage(entry.model);
    if (message?.role === "assistant") {
      for (const block of message.content)
        if (block.type === "toolCall") calls.set(block.id, block);
      return;
    }
    if (message?.role !== "toolResult") return;
    const call = calls.get(message.toolCallId);
    const label = call === undefined ? message.toolName : callLabel({ call, commandTools });
    labelOf.set(index, label);
    newestByLabel.set(`${message.toolName}\u0000${label}`, index);
    if (message.isError) newestError = index;
  });
  const newestOfLabel = new Set(newestByLabel.values());

  const edits: ContextEdit[] = [];
  const savedByTarget = new Map<EntryId, number>();
  let savedChars = 0;
  let results = 0;
  let args = 0;
  for (let index = 0; index < cutoff; index++) {
    const item = indexed[index];
    if (item === undefined || item.edited) continue;
    const message = soleMessage(item.entry.model);
    if (message?.role === "assistant") {
      const masked = maskAssistantArgs(message);
      if (masked === undefined) continue;
      edits.push({ target: item.entry.id, action: "replace", messages: [masked.message] });
      savedByTarget.set(item.entry.id, masked.savedChars / CHARS_PER_TOKEN);
      savedChars += masked.savedChars;
      args++;
      continue;
    }
    if (message?.role !== "toolResult") continue;
    if (!policy.maskableTools.has(message.toolName)) continue;
    const text = toolResultText(message);
    if (text.length < policy.minResultChars || isPlaceholder(text)) continue;
    const large = input.largeResultChars !== undefined && text.length >= input.largeResultChars;
    if (index === newestError || (!large && newestOfLabel.has(index))) continue;
    const masked = maskResultMessage({ message, label: labelOf.get(index) ?? message.toolName });
    if (masked === undefined) continue;
    edits.push({ target: item.entry.id, action: "replace", messages: [masked] });
    const saved = text.length - toolResultText(masked).length;
    savedByTarget.set(item.entry.id, saved / CHARS_PER_TOKEN);
    savedChars += saved;
    results++;
  }
  if (edits.length === 0) return undefined;
  return {
    edits,
    savedTokens: Math.round(savedChars / CHARS_PER_TOKEN),
    savedByTarget,
    results,
    args,
  };
}

/**
 * When a request on a warm cache masks anyway (NC3). A node working steadily never goes cold, so
 * without this its whole-file reads ride in every request until compaction (thread 17588: 150 KB of
 * `cat`/`sed` output, never masked).
 */
export type WarmMaskPolicy = {
  /** A result at least this long is large: it alone can justify re-writing the cache. */
  readonly minResultChars: number;
  /** A warm pass runs only when its large results remove at least this many chars together. */
  readonly minGainChars: number;
};

export const DEFAULT_WARM_MASK_POLICY: WarmMaskPolicy = {
  // arbitrary: about two screens of output; a ranged `read` of 100 lines stays under it.
  minResultChars: 4_000,
  // Measured (`replay-masking --no-near`, 130 threads, 5,756 calls): 32 KB takes 168 warm passes
  // and loses $7.36 net, because each re-writes the cache from the cut on; 64 KB takes 50 and saves
  // $13.85 net (3.4%); 96 KB saves less. Thread 17588: one pass, request chars -20%.
  minGainChars: 65_536,
};

/**
 * The part of `plan` worth sending on a warm cache, or `undefined` when its large results remove
 * less than `warm.minGainChars`.
 *
 * One pass breaks the cached prefix once, at its oldest edit, and every later message is re-written
 * anyway. So the pass cuts at the oldest large result and batches every planned edit from there on,
 * small ones included (they are free), and leaves edits older than the cut for the next cold
 * request (masking them would re-write more of the cache for little gain). Because the gate counts
 * only results not yet masked, the next warm pass waits until another `minGainChars` of large output
 * has left the recent window: never one pass per turn.
 */
export function warmMaskPlan(input: {
  readonly plan: MaskPlan;
  readonly entries: readonly MaskEntry[];
  readonly warm: WarmMaskPolicy;
}): MaskPlan | undefined {
  const { plan, warm } = input;
  const byId = new Map(input.entries.map((entry) => [entry.id, entry]));
  const large = plan.edits.filter((edit) => {
    const message = soleMessage(byId.get(edit.target)?.model);
    return message?.role === "toolResult" && toolResultText(message).length >= warm.minResultChars;
  });
  const gainChars = large.reduce(
    (sum, edit) => sum + (plan.savedByTarget.get(edit.target) ?? 0) * CHARS_PER_TOKEN,
    0,
  );
  if (gainChars < warm.minGainChars) return undefined;
  const cut = Math.min(...large.map((edit) => edit.target));
  const edits = plan.edits.filter((edit) => edit.target >= cut);
  const savedByTarget = new Map<EntryId, number>();
  let results = 0;
  for (const edit of edits) {
    savedByTarget.set(edit.target, plan.savedByTarget.get(edit.target) ?? 0);
    if (soleMessage(byId.get(edit.target)?.model)?.role === "toolResult") results++;
  }
  const savedTokens = [...savedByTarget.values()].reduce((sum, tokens) => sum + tokens, 0);
  return {
    edits,
    savedTokens: Math.round(savedTokens),
    savedByTarget,
    results,
    args: edits.length - results,
  };
}

function changesTools(entry: MaskEntry): boolean {
  if (entry.kind !== "pi.system") return false;
  return (entry.model ?? []).some(
    (message) =>
      message.role === "system" &&
      ((message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0),
  );
}

/** Why the next request writes the prompt cache from scratch anyway, or `undefined` when warm. */
export type ColdReason = "first" | "tools" | "compaction" | "ttl";

/**
 * Whether the request about to go out finds no warm prompt cache, so a mask step costs nothing
 * extra: no answer yet in this range, a `pi.system` patch that adds or removes tools, or a
 * compaction, since the newest answer, or more than one cache lifetime since it.
 *
 * A patch that only changes sections keeps the cache: pi-ai sends it as a mid-conversation system
 * message. measured (`harness.sqlite`, next call within the TTL): sections-only patches kept the
 * cache 20 of 20 times, patches that change tools broke it 29 of 32 times (the tool list comes
 * first in the request).
 */
export function coldReason(input: {
  readonly entries: readonly MaskEntry[];
  readonly now: number;
  readonly ttlMs: number;
}): ColdReason | undefined {
  const { entries } = input;
  let index = entries.length - 1;
  for (; index >= 0; index--) {
    if (soleMessage(entries[index]?.model)?.role === "assistant") break;
  }
  const newestEntry = entries[index];
  const newest = soleMessage(newestEntry?.model);
  if (newestEntry === undefined || newest?.role !== "assistant") return "first";
  // By id, not position: Durable's range puts a compaction's marker first, before the kept
  // entries it is newer than.
  if (
    entries.some(
      (entry) =>
        entry.id > newestEntry.id && (entry.head !== undefined || entry.kind === "pi.compaction"),
    )
  )
    return "compaction";
  const after = entries.slice(index + 1);
  if (after.some(changesTools)) return "tools";
  if (input.now - newest.timestamp > input.ttlMs) return "ttl";
  return undefined;
}
