/**
 * What a background run member's card row shows, read from its `*.session.jsonl`: pi appends each
 * message there as it ends, so the numbers move once per reply. Reads are cached by the file's
 * size and mtime, since the card polls while a run goes.
 */
import { stat } from "node:fs/promises";
import { readSessionFile, type SessionFileContents } from "@pi-canopy/host/protocol/read-session";
import { z } from "zod";

export interface MemberStats {
  /** Input plus output over every reply; null when no reply reported usage (US-2). */
  tokens: number | null;
  /** USD over every reply; null when no reply reported a cost. */
  cost: number | null;
  /** ms since epoch; undefined before the file exists. */
  startedAt: number | undefined;
  updatedAt: number | undefined;
  lastLine: string | undefined;
}

const EMPTY: MemberStats = {
  tokens: null,
  cost: null,
  startedAt: undefined,
  updatedAt: undefined,
  lastLine: undefined,
};

const Usage = z.looseObject({
  input: z.number().optional(),
  output: z.number().optional(),
  cost: z.looseObject({ total: z.number().optional() }).optional(),
});

const Block = z.union([
  z.looseObject({ type: z.literal("text"), text: z.string() }),
  z.looseObject({ type: z.literal("toolCall"), name: z.string(), arguments: z.unknown() }),
  z.looseObject({ type: z.string() }),
]);

const Assistant = z.looseObject({
  role: z.literal("assistant"),
  content: z.array(Block).optional(),
  usage: Usage.optional(),
});

const MessageEntry = z.looseObject({ type: z.literal("message"), message: z.unknown() });

const LINE_MAX = 160;

function lastTextLine(text: string): string | undefined {
  const lines = text.split("\n").map((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line) return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;
  }
  return undefined;
}

/** A tool call as one line: `write plan-b.md`, `bash rg -n foo`. */
function toolLine(name: string, args: unknown): string {
  const record = z.record(z.string(), z.unknown()).safeParse(args);
  const first = record.success
    ? ["path", "command", "pattern", "query", "url"]
        .map((k) => record.data[k])
        .find((v): v is string => typeof v === "string")
    : undefined;
  const subject = first === undefined ? "" : ` ${first.split("/").at(-1) ?? first}`;
  return lastTextLine(`${name}${subject}`) ?? name;
}

function lineOf(content: readonly z.infer<typeof Block>[]): string | undefined {
  for (let i = content.length - 1; i >= 0; i -= 1) {
    const block = content[i];
    if (block === undefined) continue;
    if (block.type === "text" && "text" in block && typeof block.text === "string") {
      const line = lastTextLine(block.text);
      if (line !== undefined) return line;
    }
    if (block.type === "toolCall" && "name" in block && typeof block.name === "string") {
      return toolLine(block.name, "arguments" in block ? block.arguments : undefined);
    }
  }
  return undefined;
}

export async function readMemberStats(sessionFile: string): Promise<MemberStats> {
  const contents: SessionFileContents = await readSessionFile(sessionFile).catch(() => ({
    entries: [],
  }));
  if (contents.entries.length === 0) return EMPTY;
  let tokens: number | null = null;
  let cost: number | null = null;
  let lastLine: string | undefined;
  for (const { entry } of contents.entries) {
    const message = MessageEntry.safeParse(entry);
    if (!message.success) continue;
    const assistant = Assistant.safeParse(message.data.message);
    if (!assistant.success) continue;
    const usage = assistant.data.usage;
    if (usage?.input !== undefined || usage?.output !== undefined) {
      tokens = (tokens ?? 0) + (usage.input ?? 0) + (usage.output ?? 0);
    }
    if (usage?.cost?.total !== undefined) cost = (cost ?? 0) + usage.cost.total;
    lastLine = lineOf(assistant.data.content ?? []) ?? lastLine;
  }
  const first = contents.header?.timestamp ?? contents.entries[0]?.entry.timestamp;
  const last = contents.entries.at(-1)?.entry.timestamp;
  return {
    tokens,
    cost,
    startedAt: first === undefined ? undefined : Date.parse(first),
    updatedAt: last === undefined ? undefined : Date.parse(last),
    lastLine,
  };
}

/** `readMemberStats` with a cache keyed by path, size and mtime. */
export class MemberStatsCache {
  private readonly cache = new Map<string, { key: string; stats: MemberStats }>();

  async read(sessionFile: string): Promise<MemberStats> {
    const info = await stat(sessionFile).catch(() => undefined);
    if (info === undefined) {
      this.cache.delete(sessionFile);
      return EMPTY;
    }
    const key = `${info.size}:${info.mtimeMs}`;
    const hit = this.cache.get(sessionFile);
    if (hit?.key === key) return hit.stats;
    const stats = await readMemberStats(sessionFile);
    this.cache.set(sessionFile, { key, stats });
    return stats;
  }
}
