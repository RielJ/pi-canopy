/**
 * `pnpm --filter @pi-canopy/server replay-compactions [--db <db>] [--show <id>]... [--out <file.md>] [--no-chain]`
 *
 * Runs every recorded compaction through pi-vcc and prints its summary size and time next to the
 * recorded LLM summary (M3 slice 6). It reads a copy of the harness file (default: the server's),
 * so the live server is never touched. `--show` prints both summaries of a compaction; `--out`
 * writes the table and the shown pairs as markdown, for a side-by-side review. A later compaction
 * builds on pi-vcc's own earlier summary; `--no-chain` builds on the recorded LLM summary, the
 * first compaction after pi-vcc is turned on in a thread that already has one.
 */
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { CompactionEntry, type Storage } from "@earendil-works/pi-durable";
import { defaultServerPaths } from "@/app/config";
import { conversationIds, visibleEntries, withStoreCopy } from "../replay-store";
import { formatReplay, type ReplayRow, replayCompaction } from "./replay";

const USAGE =
  "usage: replay-compactions [--db <harness.sqlite>] [--show <compactionId>]... [--out <file.md>] [--no-chain]";

async function replayAll(storage: Storage, chain: boolean): Promise<ReplayRow[]> {
  // Each conversation's own compactions; a fork sees its parent's too, but those replay with the parent.
  const conversations = await conversationIds(storage);
  const rows: ReplayRow[] = [];
  const chained = new Map<number, string>();
  for (const conversationId of conversations) {
    const visible = await visibleEntries(storage, conversationId);
    for (const compaction of visible) {
      if (compaction.kind !== CompactionEntry.kind || compaction.conversationId !== conversationId)
        continue;
      const row = replayCompaction({
        conversationId,
        visible,
        compaction,
        ...(chain ? { chained } : {}),
      });
      chained.set(compaction.id, row.vccSummary);
      rows.push(row);
    }
  }
  return rows.sort((a, b) => a.compactionId - b.compactionId);
}

function pair(row: ReplayRow): string {
  return [
    `## Compaction ${row.compactionId} (thread ${row.conversationId}, ${row.replaced} entries replaced)`,
    "",
    `### LLM summary (${row.llmChars} chars)`,
    "",
    row.llmSummary,
    "",
    `### pi-vcc summary (${row.vccChars} chars, ${row.vccMs.toFixed(0)} ms)`,
    "",
    row.vccSummary,
    "",
  ].join("\n");
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      db: { type: "string" },
      show: { type: "string", multiple: true },
      out: { type: "string" },
      "no-chain": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const db = values.db ?? defaultServerPaths().harnessDb;
  if (!existsSync(db)) {
    process.stderr.write(`no harness file at ${db}\n`);
    return 1;
  }
  return withStoreCopy(db, async (storage) => {
    const rows = await replayAll(storage, values["no-chain"] !== true);
    const table = formatReplay(rows);
    const shown = (values.show ?? []).map((id) => {
      const row = rows.find((r) => r.compactionId === Number(id));
      if (row === undefined) throw new Error(`no compaction ${id}`);
      return pair(row);
    });
    process.stdout.write(`${table}\n${shown.length > 0 ? `\n${shown.join("\n")}` : ""}`);
    if (values.out !== undefined) {
      await writeFile(
        values.out,
        `# pi-vcc compaction replay\n\n\`\`\`\n${table}\n\`\`\`\n\n${shown.join("\n")}`,
      );
      process.stdout.write(`saved ${values.out}\n`);
    }
    return 0;
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
