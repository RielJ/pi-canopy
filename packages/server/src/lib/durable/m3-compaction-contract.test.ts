/**
 * M3 contract: how Pi Durable 1.6.0 combines several `beforeCompact` hooks. The pi-vcc compaction
 * extension (features/context-economy/compaction) relies on each of these:
 * - the first hook that returns a decision wins, so an adapted pi extension installed earlier
 *   (memory) keeps its say (`compaction.js:84-91`);
 * - `{ decline: true }` cancels the compaction: no summary, and no LLM call either, so a manual
 *   Summarize must get `undefined`, never `decline`;
 * - a hook that throws is skipped and the LLM summarizer still runs, so a pi-vcc failure falls back.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CompactionTask,
  type Conversation,
  createRegistry,
  defineExtension,
  type Harness,
  hook,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "./open-harness";
import { answer, createScriptedProvider, type ScriptedProvider } from "./testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

type Decision = { readonly summary: string } | { readonly decline: true } | undefined;
type CompactHook = () => Decision;

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-m3-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

/** A root with three answered turns, and `hooks` installed in order, one extension each. */
async function setup(hooks: readonly CompactHook[]): Promise<{
  provider: ScriptedProvider;
  root: Conversation;
  calls: string[];
}> {
  const provider = createScriptedProvider();
  provider.enqueue(answer("ok-1"), answer("ok-2"), answer("ok-3"));
  const calls: string[] = [];
  const registry = createRegistry();
  for (const [index, decide] of hooks.entries()) {
    registry.install(
      defineExtension({
        name: `hook-${index}`,
        hooks: [
          hook(CompactionTask, {
            beforeCompact: () => {
              calls.push(`hook-${index}`);
              return decide();
            },
          }),
        ],
      }),
    );
  }
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: {
      models: provider.models,
      registry,
      settings: { compaction: { enabled: false, keepRecentTokens: 150 } },
    },
    context: ctx,
  });
  open.push(harness);
  const root = await harness.root(ctx, { agent: { model: provider.model } });
  for (const letter of ["a", "b", "c"]) {
    const settled = await (
      await root.submit({ type: "input", content: letter.repeat(400) }, ctx)
    ).wait(ctx);
    if (settled.status !== "done") throw new Error(`turn ${letter} did not finish`);
  }
  return { provider, root, calls };
}

/** Compacts `root` and returns the placed summary text, or `undefined` when none was placed. */
async function compact(root: Conversation): Promise<string | undefined> {
  const harness = open.at(-1);
  if (harness === undefined) throw new Error("no harness");
  const task = await harness.waitForTask(await root.compact(undefined, ctx), ctx);
  expect(task.state.outcome.status).toBe("completed");
  await root.waitForIdle(ctx);
  const view = await root.context(ctx);
  const head = view.messages[0];
  if (view.head === undefined || head?.role !== "user" || typeof head.content === "string") {
    return undefined;
  }
  return head.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

describe("beforeCompact with several hooks (pi-durable 1.6.0)", () => {
  it("places the first hook's summary and never asks the later hooks", async () => {
    const { provider, root, calls } = await setup([
      () => ({ summary: "FIRST" }),
      () => ({ summary: "SECOND" }),
    ]);
    const before = provider.requests.length;

    const summary = await compact(root);

    expect(summary).toContain("FIRST");
    expect(summary).not.toContain("SECOND");
    expect(calls).toEqual(["hook-0"]);
    expect(provider.requests).toHaveLength(before);
  });

  it("asks the next hook when one returns undefined", async () => {
    const { provider, root, calls } = await setup([() => undefined, () => ({ summary: "SECOND" })]);
    const before = provider.requests.length;

    expect(await compact(root)).toContain("SECOND");
    expect(calls).toEqual(["hook-0", "hook-1"]);
    expect(provider.requests).toHaveLength(before);
  });

  it("cancels the compaction on decline: no summary and no LLM call", async () => {
    const { provider, root } = await setup([() => ({ decline: true })]);
    const before = provider.requests.length;

    expect(await compact(root)).toBeUndefined();
    expect(provider.requests).toHaveLength(before);
  });

  it("falls through to the LLM summarizer when a hook throws", async () => {
    const { provider, root, calls } = await setup([
      () => {
        throw new Error("summarizer broke");
      },
      () => undefined,
    ]);
    provider.enqueue(answer("LLM SUMMARY"));
    const before = provider.requests.length;

    expect(await compact(root)).toContain("LLM SUMMARY");
    expect(calls).toEqual(["hook-0", "hook-1"]);
    expect(provider.requests).toHaveLength(before + 1);
  });
});
