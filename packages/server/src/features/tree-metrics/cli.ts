/**
 * `pnpm --filter @pi-canopy/server tree-metrics <rootId> [--db <harness.sqlite>] [--json] [--save]`
 *
 * Prints one tree's metrics (tree workflow M1) from a harness file, without the server. The default
 * file is the server's (`PI_CANOPY_DATA_DIR` or `~/.local/share/pi-canopy/harness.sqlite`).
 * `--save` also writes the JSON to `.pi/plans/research/metrics/<date>-<slug>.json` in the repo, the
 * baseline later slices are measured against.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import slugify from "@sindresorhus/slugify";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { TreeMetrics } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { defaultServerPaths } from "@/app/config";
import { collectTreeTurns } from "./collect-turns";
import { aggregateTreeMetrics } from "./tree-metrics";

const USAGE = "usage: tree-metrics <rootId> [--db <harness.sqlite>] [--json] [--save]";

const METRICS_DIR = fileURLToPath(
  new URL("../../../../../.pi/plans/research/metrics/", import.meta.url),
);

/** `<date>-<slug>.json`, dated by when the report was taken. */
export function reportFileName(metrics: TreeMetrics, now: Date): string {
  const slug = slugify(metrics.title).slice(0, 60) || `root-${metrics.rootId}`;
  return `${now.toISOString().slice(0, 10)}-${slug}.json`;
}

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
    options: {
      db: { type: "string" },
      json: { type: "boolean", default: false },
      save: { type: "boolean", default: false },
    },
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
    if (values.save) {
      await mkdir(METRICS_DIR, { recursive: true });
      const file = join(METRICS_DIR, reportFileName(metrics, new Date()));
      await writeFile(file, `${JSON.stringify(metrics, null, 2)}\n`);
      process.stdout.write(`saved ${file}\n`);
    }
    return 0;
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main();
}
