/**
 * M3 masking, live: a `beforeRequest` hook that masks old tool results and arguments on requests
 * that find no warm prompt cache anyway (`coldReason`), so a mask step re-writes nothing that was
 * cached.
 *
 * A `beforeRequest` result applies to that one request, and a durable `write` with `edits` lands
 * only at the next tool-round boundary (spike M0.5). So on a cold request the hook does both:
 *
 * 1. it returns the request's messages with the plan's placeholders already in place, and
 * 2. it schedules a `write` entry carrying the same edits, after the hook returns (one per
 *    conversation at a time). Every later request derives the same bytes from storage, so the cache
 *    the cold request wrote stays valid.
 *
 * The plan is deterministic over the stored entries and earlier mask entries, so a restart, a retry
 * or a recovery attempt re-derives the same request. If the write fails, the next request differs
 * from the cached one: one extra cache break, logged. The stored originals never change; `recall`
 * returns them.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type EntryDraft,
  type EntryRecord,
  GenerationTask,
  type HookApi,
  type HookRegistration,
  hook,
  type JsonObject,
} from "@earendil-works/pi-durable";
import { getPromptCacheTtlMs, type Message } from "@earendil-works/pi-ai";
import { type CommandTools, DEFAULT_COMMAND_TOOLS } from "../command";
import { activeRange } from "./active-range";
import {
  type ColdReason,
  coldReason,
  DEFAULT_MASK_POLICY,
  type MaskEntry,
  type MaskPlan,
  type MaskPolicy,
  planMask,
  DEFAULT_WARM_MASK_POLICY,
  type WarmMaskPolicy,
  warmMaskPlan,
} from "./plan-mask";

/** The entry a mask step writes: no model messages, only `edits` and a summary in `data`. */
export const MASK_ENTRY_KIND = "canopy.mask";

/** arbitrary: one page of history; most active ranges fit in a few. */
const SCAN_PAGE = 200;
/** arbitrary: a tool round is an answer plus its results, usually a few entries. */
const SCAN_PAGE_RECENT = 16;

/** What one mask step did, for the server log and the per-node counters. */
export type MaskStep = {
  readonly conversationId: ConversationId;
  /** Why the cache is cold, or `"large"` for a warm pass over large results (`warmMaskPlan`). */
  readonly reason: ColdReason | "large";
  readonly results: number;
  readonly args: number;
  /** Planned saving, in chars/4 units. */
  readonly savedTokens: number;
  /** Edits whose original was found in the request and replaced there. */
  readonly applied: number;
};

/** Appends `entry` to the conversation as a `write` submission and waits until it lands. */
export type MaskWriter = (input: {
  readonly conversationId: ConversationId;
  readonly entry: EntryDraft;
}) => Promise<void>;

export type MaskingTriggerOptions = {
  readonly write: MaskWriter;
  readonly policy?: MaskPolicy;
  /** When a warm request masks large results anyway; `false` masks on a cold cache only. */
  readonly warm?: WarmMaskPolicy | false;
  readonly commandTools?: CommandTools;
  /**
   * Cache lifetime for a model pi-ai's table has no `promptCache` entry for (the test provider).
   * Default: it never expires, so an unknown model never makes a request look cold.
   */
  readonly fallbackTtlMs?: number;
  readonly onStep?: (step: MaskStep) => void;
  readonly onWriteError?: (input: {
    readonly conversationId: ConversationId;
    readonly error: unknown;
  }) => void;
};

/**
 * The entries Durable builds the next request from, oldest first. Scans back from the newest entry
 * past the newest compaction marker down to its first kept entry.
 */
export async function readActiveRange(api: HookApi, context: Context): Promise<EntryRecord[]> {
  const newestFirst: EntryRecord[] = [];
  let stopBelow: number | undefined;
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ order: "descending" }, SCAN_PAGE, cursor, context);
    for (const entry of page.items) {
      if (stopBelow !== undefined && entry.id < stopBelow)
        return activeRange(newestFirst.toReversed());
      newestFirst.push(entry);
      if (stopBelow === undefined && entry.kind === "pi.compaction" && entry.head !== undefined)
        stopBelow = entry.head;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return activeRange(newestFirst.toReversed());
}

/**
 * The newest answer and every entry after it, oldest first (all entries when there is no answer).
 * Enough to tell whether the next request is cold, without reading the whole range.
 */
export async function readSinceNewestAnswer(
  api: HookApi,
  context: Context,
): Promise<EntryRecord[]> {
  const newestFirst: EntryRecord[] = [];
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ order: "descending" }, SCAN_PAGE_RECENT, cursor, context);
    for (const entry of page.items) {
      newestFirst.push(entry);
      if (entry.model?.length === 1 && entry.model[0]?.role === "assistant")
        return newestFirst.toReversed();
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return newestFirst.toReversed();
}

/**
 * `messages` with each planned edit applied where the request carries the stored original,
 * compared by its JSON. A message another hook already changed is left alone.
 */
export function applyMaskPlan(input: {
  readonly messages: readonly Message[];
  readonly plan: MaskPlan;
  readonly entries: readonly MaskEntry[];
}): { readonly messages: readonly Message[]; readonly applied: number } {
  const byId = new Map(input.entries.map((entry) => [entry.id, entry]));
  const replacements = new Map<string, Message>();
  for (const edit of input.plan.edits) {
    const original = byId.get(edit.target)?.model;
    const replacement = edit.action === "replace" ? edit.messages : [];
    if (original?.length !== 1 || replacement.length !== 1) continue;
    const [from] = original;
    const [to] = replacement;
    if (from !== undefined && to !== undefined) replacements.set(JSON.stringify(from), to);
  }
  let applied = 0;
  const messages = input.messages.map((message) => {
    if (message.role === "user" || message.role === "system") return message;
    const to = replacements.get(JSON.stringify(message));
    if (to === undefined) return message;
    applied++;
    return to;
  });
  return { messages, applied };
}

/**
 * The prompt cache's lifetime for the model that wrote the newest answer, from pi-ai's model table.
 * `fallback` when the table has none.
 */
function cacheTtlMs(input: {
  readonly api: HookApi;
  readonly entries: readonly MaskEntry[];
  readonly fallback: number;
}): number {
  const { api, entries, fallback } = input;
  for (let index = entries.length - 1; index >= 0; index--) {
    const message = entries[index]?.model?.[0];
    if (message?.role !== "assistant") continue;
    const model = api.models.getModel(message.provider, message.model);
    return (model === undefined ? undefined : getPromptCacheTtlMs(model, undefined)) ?? fallback;
  }
  return fallback;
}

/**
 * Why this request is cold, from the newest answer and the entries after it, counting a fork's
 * first request: a child's own system prompt differs from its parent's, so the parent's answers in
 * its history never make its first request warm (measured: all 7 forks in `harness.sqlite`
 * re-wrote 87–123k tokens on their first call). A child's entries are newer than the parent's it
 * inherits, so the newest answer is the child's own once it has one.
 */
function requestColdReason(input: {
  readonly api: HookApi;
  readonly entries: readonly EntryRecord[];
  readonly fallbackTtlMs: number;
}): ColdReason | undefined {
  const { api, entries } = input;
  const answeredHere = entries.some(
    (entry) =>
      entry.conversationId === api.conversationId && entry.model?.[0]?.role === "assistant",
  );
  if (!answeredHere) return "first";
  const ttlMs = cacheTtlMs({ api, entries, fallback: input.fallbackTtlMs });
  return coldReason({ entries, now: api.now(), ttlMs });
}

function stepData(step: MaskStep): JsonObject {
  return {
    reason: step.reason,
    results: step.results,
    args: step.args,
    savedTokens: step.savedTokens,
  };
}

/**
 * What a mask step sends: every planned edit on a cold cache; on a warm one only when large
 * results pay for re-writing the cache from the oldest of them (`warmMaskPlan`).
 */
function stepPlan(input: {
  readonly entries: readonly MaskEntry[];
  readonly policy: MaskPolicy;
  readonly commandTools: CommandTools;
  readonly warm: WarmMaskPolicy | false;
  readonly cold: boolean;
}): MaskPlan | undefined {
  const { entries, warm } = input;
  const full = planMask({
    entries,
    policy: input.policy,
    commandTools: input.commandTools,
    largeResultChars: warm === false ? undefined : warm.minResultChars,
  });
  if (full === undefined || input.cold || warm === false) return full;
  return warmMaskPlan({ plan: full, entries, warm });
}

export type MaskingTrigger = {
  /** The `GenerationTask.beforeRequest` hook. */
  readonly hook: HookRegistration;
  /** Settles when every scheduled write has landed or failed. */
  flush(): Promise<void>;
};

export function createMaskingTrigger(options: MaskingTriggerOptions): MaskingTrigger {
  const policy = options.policy ?? DEFAULT_MASK_POLICY;
  const commandTools = options.commandTools ?? DEFAULT_COMMAND_TOOLS;
  const fallbackTtlMs = options.fallbackTtlMs ?? Infinity;
  const warm = options.warm ?? DEFAULT_WARM_MASK_POLICY;
  /** The plan whose write has not landed yet, per conversation. */
  const pending = new Map<ConversationId, MaskPlan>();
  const writes = new Set<Promise<void>>();

  function schedule(conversationId: ConversationId, plan: MaskPlan, step: MaskStep): void {
    pending.set(conversationId, plan);
    // After the hook returns: the write commits to the conversation the hook's task is running.
    const written = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() =>
        options.write({
          conversationId,
          entry: { kind: MASK_ENTRY_KIND, data: stepData(step), edits: plan.edits },
        }),
      )
      .catch((error: unknown) => options.onWriteError?.({ conversationId, error }))
      .finally(() => {
        if (pending.get(conversationId) === plan) pending.delete(conversationId);
        writes.delete(written);
      });
    writes.add(written);
  }

  const registration = hook(GenerationTask, {
    async beforeRequest(request, api, context) {
      const { conversationId } = api;
      // A request before the write landed (the next round, a retry or a recovery attempt): send
      // the same placeholders again, so it matches the request the cache was written for.
      const inFlight = pending.get(conversationId);
      if (inFlight !== undefined) {
        const entries = await readActiveRange(api, context);
        const again = applyMaskPlan({ messages: request.messages, plan: inFlight, entries });
        return again.applied === 0 ? undefined : { messages: again.messages };
      }
      const recent = await readSinceNewestAnswer(api, context);
      const cold = requestColdReason({ api, entries: recent, fallbackTtlMs });
      if (cold === undefined && warm === false) return undefined;
      const entries = await readActiveRange(api, context);
      const plan = stepPlan({ entries, policy, commandTools, warm, cold: cold !== undefined });
      if (plan === undefined) return undefined;
      const reason = cold ?? "large";
      const masked = applyMaskPlan({ messages: request.messages, plan, entries });
      const step: MaskStep = {
        conversationId,
        reason,
        results: plan.results,
        args: plan.args,
        savedTokens: plan.savedTokens,
        applied: masked.applied,
      };
      schedule(conversationId, plan, step);
      options.onStep?.(step);
      return masked.applied === 0 ? undefined : { messages: masked.messages };
    },
  });
  return {
    hook: registration,
    async flush() {
      while (writes.size > 0) await Promise.all(writes);
    },
  };
}
