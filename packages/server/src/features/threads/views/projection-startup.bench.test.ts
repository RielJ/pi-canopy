/**
 * F20 startup benchmark: how long the thread projection takes to become ready over a large store.
 * Opt-in, like the live tests: `PI_CANOPY_BENCH=1 pnpm exec vitest run projection-startup`.
 *
 * Input: 1,000 conversations, each with a `canopy.threads` row and 200 message entries of about
 * 1 KB. The store is seeded once into `$TMPDIR/pi-canopy-bench-<n>x<m>.sqlite` and reused (delete
 * the file to reseed). Each repeat opens a fresh Harness on the file, builds a projection, and times
 * `ready()`. Correctness check: every thread reports 200 messages and the newest timestamp.
 */
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, type Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { createThreadProjection } from "./projection";
import { ThreadDocs } from "../thread-docs";

const ctx = BACKGROUND_CONTEXT;
const CONVERSATIONS = Number(process.env.PI_CANOPY_BENCH_CONVERSATIONS ?? 1000);
const ENTRIES = Number(process.env.PI_CANOPY_BENCH_ENTRIES ?? 200);
const REPEATS = Number(process.env.PI_CANOPY_BENCH_REPEATS ?? 5);
const dbPath = join(tmpdir(), `pi-canopy-bench-${CONVERSATIONS}x${ENTRIES}.sqlite`);
const body = "x".repeat(1000);
/** Bench results go to stdout as structured lines. */
const report = pino({ level: "info" });

function row(index: number): ThreadDoc {
  return {
    kind: "head",
    title: `Bench ${index}`,
    rootId: String(index),
    parentId: null,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 1,
  };
}

async function openHarness(): Promise<Harness> {
  const provider = createScriptedProvider();
  const { harness } = await openSqliteHarness({
    path: dbPath,
    options: { models: provider.models, registry: createRegistry() },
    context: ctx,
  });
  return harness;
}

async function seed(): Promise<void> {
  const harness = await openHarness();
  try {
    for (let c = 0; c < CONVERSATIONS; c += 1) {
      const conversation = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          init: async (tx, id) => {
            await tx.doc(ThreadDocs, String(id), row(c));
          },
        },
        ctx,
      );
      await harness.commit(async (tx) => {
        for (let e = 0; e < ENTRIES; e += 1) {
          await tx.appendEntry(conversation.id, {
            kind: "canopy.test.message",
            model: [{ role: "user", content: `${e} ${body}`, timestamp: 1000 + e }],
          });
        }
      }, ctx);
    }
  } finally {
    await harness.close(ctx);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.env.PI_CANOPY_BENCH !== "1")("projection startup benchmark (F20)", () => {
  it(
    `becomes ready over ${CONVERSATIONS} conversations x ${ENTRIES} entries`,
    async () => {
      if (!(await exists(dbPath))) {
        const seedStart = performance.now();
        await seed();
        report.info({ dbPath, ms: Math.round(performance.now() - seedStart) }, "seeded");
      }
      const times: number[] = [];
      // One warm-up run, then REPEATS measured runs, each on a fresh Harness.
      for (let run = 0; run <= REPEATS; run += 1) {
        const harness = await openHarness();
        try {
          const start = performance.now();
          const projection = createThreadProjection({
            harness,
            log: pino({ level: "silent" }),
            context: ctx,
          });
          await projection.ready();
          const elapsed = performance.now() - start;
          const threads = projection.threads();
          expect(threads).toHaveLength(CONVERSATIONS);
          for (const thread of threads) {
            expect(thread.messageCount).toBe(ENTRIES);
            expect(thread.lastActivityAt).toBe(1000 + ENTRIES - 1);
          }
          projection.stop();
          if (run > 0) times.push(elapsed);
        } finally {
          await harness.close(ctx);
        }
      }
      times.sort((a, b) => a - b);
      const ms = (value: number | undefined) => Math.round(value ?? Number.NaN);
      report.info(
        {
          conversations: CONVERSATIONS,
          entries: ENTRIES,
          runs: times.length,
          minMs: ms(times[0]),
          medianMs: ms(times[Math.floor(times.length / 2)]),
          maxMs: ms(times.at(-1)),
        },
        "projection ready",
      );
    },
    30 * 60_000,
  );
});
