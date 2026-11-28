/**
 * `pnpm --filter @pi-canopy/server tree-metrics <rootId> [--db <harness.sqlite>] [--json]`
 *
 * Prints one tree's metrics (tree workflow M1) from a harness file, without the server. The default
 * file is the server's (`PI_CANOPY_DATA_DIR` or `~/.local/share/pi-canopy/harness.sqlite`).
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { TreeMetrics } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { defaultServerPaths } from "@/app/config";
import { collectTreeTurns } from "./collect-turns";
import { aggregateTreeMetrics } from "./tree-metrics";

const USAGE = "usage: tree-metrics <rootId> [--db <harness.sqlite>] [--json]";

function minutes(ms: number): string {
  return `${(ms / 60_000).toFixed(1)}m`;
}

function tokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : `${(n / 1_000).toFixed(1)}k`;
}

export function formatTreeMetrics(metrics: TreeMetrics): string {
  const { total, needsYou } = metrics;
  const lines = [
    `${metrics.title} (root ${metrics.rootId})`,
    `turns ${total.turns}  requests ${total.requests}  cost $${total.cost.toFixed(2)}`,
    `tokens in ${tokens(total.input)}  out ${tokens(total.output)}  cache read ${tokens(total.cacheRead)}  cache write ${tokens(total.cacheWrite)}`,
    `Done clicks ${metrics.doneClicks}`,
    `Needs you: ${needsYou.stops} stops, ${needsYou.open} open, waited ${minutes(needsYou.totalWaitMs)} (max ${minutes(needsYou.maxWaitMs)})`,
    "",
    "by kind:",
    ...metrics.byKind.map(
      (row) =>
        `  ${row.kind.padEnd(12)} turns ${String(row.turns).padStart(4)}  requests ${String(row.usage.requests).padStart(5)}  $${row.usage.cost.toFixed(2)}`,
    ),
    "",
    "cache by idle gap:",
    ...metrics.cacheByIdleGap.map((row) => {
      const hit = row.hitRatio === null ? "-" : `${(row.hitRatio * 100).toFixed(0)}%`;
      return `  ${row.gap.padEnd(10)} requests ${String(row.requests).padStart(5)}  cache hit ${hit}`;
    }),
  ];
  return lines.join("\n");
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { db: { type: "string" }, json: { type: "boolean", default: false } },
  });
  const rootId = positionals[0];
  if (rootId === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const db = values.db ?? defaultServerPaths().harnessDb;
  if (!existsSync(db)) {
    process.stderr.write(`no harness file at ${db}\n`);
    return 1;
  }
  const storage = await openNodeSqliteStorage(db);
  try {
    const tree = await collectTreeTurns({ storage, rootId, context: BACKGROUND_CONTEXT });
    if (tree === undefined) {
      process.stderr.write(`no tree with root ${rootId}\n`);
      return 1;
    }
    const metrics = aggregateTreeMetrics(tree);
    const text = values.json ? JSON.stringify(metrics, null, 2) : formatTreeMetrics(metrics);
    process.stdout.write(`${text}\n`);
    return 0;
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
