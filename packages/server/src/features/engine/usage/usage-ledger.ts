/**
 * The spend ledger (option1-rewrite.md slice 36, rule R7): one `usage` row per model request of a
 * pi node or Terminal tab. Spend is tracked, never blocking.
 *
 * A row is keyed by the session entry id of the request's assistant message. The live record
 * (`turn_end` carries `messageEntryId`) and {@link UsageLedger.backfill} from the session file
 * after a crash write the same key, and both insert-or-ignore, so a turn is counted once.
 *
 * Spend that cannot be measured is marked, never shown as zero: a request that called a tool which
 * runs its own models (a subagent, a multi-model plan or review) has `complete = false`, since the
 * ledger sees only the caller's tokens.
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Store } from "@/features/store/open-store";

export type UsageOwnerKind = "node" | "terminal";

export interface UsageOwner {
  readonly kind: UsageOwnerKind;
  readonly id: string;
}

/** One model request's spend. */
export interface UsageTurn {
  readonly turnId: string;
  readonly provider: string;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number;
  /** False when a tool the request called spends on models the ledger cannot see. */
  readonly complete: boolean;
  /** The tools the request called, in order. */
  readonly tools: readonly string[];
  /** Epoch ms of the request. */
  readonly at: number;
}

/** An owner's spend so far. */
export interface UsageSummary {
  /** Model requests recorded. */
  readonly requests: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number;
  /** False when any request's spend is partly unmeasured; the totals are then a lower bound. */
  readonly complete: boolean;
  /** Tool calls by name, largest count first, ties by name. */
  readonly toolCalls: readonly { readonly name: string; readonly count: number }[];
  /** The newest request with usage, for the context gauge; undefined before the first. */
  readonly last: UsageTurn | undefined;
}

/**
 * Tools that run models of their own (pi config extensions: subagents and the multi-model
 * planner and reviewer). Their spend is not in the caller's usage.
 */
export const UNMEASURED_SPEND_TOOLS: ReadonlySet<string> = new Set([
  "subagent",
  "subagent_message",
  "plan_multi",
  "plan_followup",
  "review_multi",
  "review_followup",
]);

const Count = z.number().nonnegative();

/** The fields of a pi assistant message the ledger reads. */
const AssistantUsage = z.looseObject({
  role: z.literal("assistant"),
  provider: z.string(),
  model: z.string(),
  timestamp: z.number().optional(),
  content: z.array(z.unknown()),
  usage: z.looseObject({
    input: Count,
    output: Count,
    cacheRead: Count,
    cacheWrite: Count,
    cost: z.looseObject({ total: Count }),
  }),
});

const ToolCallBlock = z.looseObject({ type: z.literal("toolCall"), name: z.string() });

/**
 * The spend of one assistant message, or undefined when `message` is not an assistant message
 * with usage (a user message, or an old entry without it).
 */
export function usageTurnOf({
  turnId,
  message,
  at,
}: {
  readonly turnId: string;
  readonly message: unknown;
  /** Used when the message has no timestamp. */
  readonly at: number;
}): UsageTurn | undefined {
  const parsed = AssistantUsage.safeParse(message);
  if (!parsed.success) return undefined;
  const { usage, content } = parsed.data;
  const tools = content.flatMap((block) => {
    const call = ToolCallBlock.safeParse(block);
    return call.success ? [call.data.name] : [];
  });
  const unmeasured = tools.some((name) => UNMEASURED_SPEND_TOOLS.has(name));
  return {
    turnId,
    provider: parsed.data.provider,
    model: parsed.data.model,
    input: Math.round(usage.input),
    output: Math.round(usage.output),
    cacheRead: Math.round(usage.cacheRead),
    cacheWrite: Math.round(usage.cacheWrite),
    cost: usage.cost.total,
    complete: !unmeasured,
    tools,
    at: parsed.data.timestamp ?? at,
  };
}

/** The `turn_end` event fields the ledger reads. */
const TurnEndEvent = z.looseObject({
  type: z.literal("turn_end"),
  messageEntryId: z.string(),
  message: z.unknown(),
});

/** A pi session file line that holds a message. */
const MessageEntry = z.looseObject({
  type: z.literal("message"),
  id: z.string(),
  timestamp: z.string().optional(),
  message: z.unknown(),
});

const SummaryRow = z.object({
  requests: z.number(),
  input: z.number().nullable(),
  output: z.number().nullable(),
  cache_read: z.number().nullable(),
  cache_write: z.number().nullable(),
  cost: z.number().nullable(),
  incomplete: z.number().nullable(),
});

const ToolsRow = z.object({ tools: z.string() });

const TurnRow = z.object({
  tools: z.string(),
  turn_id: z.string(),
  provider: z.string(),
  model: z.string(),
  input: z.number(),
  output: z.number(),
  cache_read: z.number(),
  cache_write: z.number(),
  cost: z.number(),
  complete: z.number(),
  at: z.number(),
});

export interface UsageLedger {
  /** Records one request; a second record of the same turn is ignored. */
  record(owner: UsageOwner, turn: UsageTurn): void;
  /** Records the request a pi `turn_end` event ends; other events are ignored. */
  recordEvent(owner: UsageOwner, event: unknown): void;
  /**
   * Records every request in a pi session file that the ledger missed (the server was down when
   * it ended). Returns how many rows it added. A missing file adds none.
   */
  backfill(owner: UsageOwner, sessionFile: string): Promise<number>;
  summary(owner: UsageOwner): UsageSummary;
}

export function sqliteUsageLedger({
  store,
  now = Date.now,
}: {
  readonly store: Store;
  readonly now?: () => number;
}): UsageLedger {
  const insert = store.db.prepare(
    `INSERT OR IGNORE INTO usage (owner_kind, owner_id, turn_id, provider, model, input, output,
       cache_read, cache_write, cost, complete, tools, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const totals = store.db.prepare(
    `SELECT count(*) AS requests, sum(input) AS input, sum(output) AS output,
       sum(cache_read) AS cache_read, sum(cache_write) AS cache_write, sum(cost) AS cost,
       sum(1 - complete) AS incomplete
     FROM usage WHERE owner_kind = ? AND owner_id = ?`,
  );
  // An aborted or failed request reports no usage; it says nothing about the prompt size.
  const newest = store.db.prepare(
    `SELECT turn_id, provider, model, input, output, cache_read, cache_write, cost, complete,
       tools, at
     FROM usage WHERE owner_kind = ? AND owner_id = ?
       AND input + output + cache_read + cache_write > 0
     ORDER BY at DESC, turn_id DESC LIMIT 1`,
  );
  const toolLists = store.db.prepare(
    "SELECT tools FROM usage WHERE owner_kind = ? AND owner_id = ? AND tools != '[]'",
  );

  const record = (owner: UsageOwner, turn: UsageTurn): boolean =>
    insert.run(
      owner.kind,
      owner.id,
      turn.turnId,
      turn.provider,
      turn.model,
      turn.input,
      turn.output,
      turn.cacheRead,
      turn.cacheWrite,
      turn.cost,
      turn.complete ? 1 : 0,
      JSON.stringify(turn.tools),
      turn.at,
    ).changes > 0;

  return {
    record: (owner, turn) => {
      record(owner, turn);
    },
    recordEvent: (owner, event) => {
      const parsed = TurnEndEvent.safeParse(event);
      if (!parsed.success) return;
      const turn = usageTurnOf({
        turnId: parsed.data.messageEntryId,
        message: parsed.data.message,
        at: now(),
      });
      if (turn !== undefined) record(owner, turn);
    },
    backfill: async (owner, sessionFile) => {
      let added = 0;
      const lines = createInterface({
        input: createReadStream(sessionFile, { encoding: "utf8" }),
        crlfDelay: Infinity,
      });
      try {
        for await (const line of lines) {
          // Only message lines hold usage; skip the rest without parsing them.
          if (!line.includes('"assistant"')) continue;
          let json: unknown;
          try {
            json = JSON.parse(line);
          } catch {
            continue; // a torn last line after a crash
          }
          const entry = MessageEntry.safeParse(json);
          if (!entry.success) continue;
          const stamped =
            entry.data.timestamp === undefined ? Number.NaN : Date.parse(entry.data.timestamp);
          const turn = usageTurnOf({
            turnId: entry.data.id,
            message: entry.data.message,
            at: Number.isNaN(stamped) ? now() : stamped,
          });
          if (turn !== undefined && record(owner, turn)) added += 1;
        }
      } catch (err) {
        if (isMissingFile(err)) return added;
        throw err;
      }
      return added;
    },
    summary: (owner) => {
      const row = SummaryRow.parse(totals.get(owner.kind, owner.id));
      const lastRaw = newest.get(owner.kind, owner.id);
      const last = lastRaw === undefined ? undefined : toTurn(TurnRow.parse(lastRaw));
      const counts = new Map<string, number>();
      for (const raw of toolLists.all(owner.kind, owner.id)) {
        for (const name of parseTools(ToolsRow.parse(raw).tools)) {
          counts.set(name, (counts.get(name) ?? 0) + 1);
        }
      }
      return {
        requests: row.requests,
        input: row.input ?? 0,
        output: row.output ?? 0,
        cacheRead: row.cache_read ?? 0,
        cacheWrite: row.cache_write ?? 0,
        cost: row.cost ?? 0,
        complete: (row.incomplete ?? 0) === 0,
        toolCalls: [...counts]
          .map(([name, count]) => ({ name, count }))
          .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
        last,
      };
    },
  };
}

function toTurn(row: z.infer<typeof TurnRow>): UsageTurn {
  return {
    turnId: row.turn_id,
    provider: row.provider,
    model: row.model,
    input: row.input,
    output: row.output,
    cacheRead: row.cache_read,
    cacheWrite: row.cache_write,
    cost: row.cost,
    complete: row.complete === 1,
    tools: parseTools(row.tools),
    at: row.at,
  };
}

const ToolNames = z.array(z.string());

function parseTools(json: string): string[] {
  return ToolNames.parse(JSON.parse(json));
}

function isMissingFile(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}
