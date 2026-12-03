/**
 * Harness-level: the telemetry hook on a real pi-durable Harness with a scripted model. It logs
 * each recall (hit or miss) and each repeated command or read, split by the first mask.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  type ConversationId,
  createRegistry,
  defineExtension,
  defineTool,
  type Harness,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { createContextEconomy, type ContextEconomy } from "./context-economy";
import type { RecallEvent, RepeatEvent } from "./telemetry";
import { callKey, newDupTracker } from "./vendor/condensed-milk/dup-calls";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-ce-telemetry-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

const anyArgs = { type: "object", additionalProperties: true } as const;

const runTool = defineTool({
  name: "run",
  description: "Run a program.",
  parameters: anyArgs,
  execute: async () => ({ output: [{ type: "text", text: "ok" }] }),
});

const bashTool = defineTool({
  name: "bash",
  description: "Run a shell command.",
  parameters: anyArgs,
  execute: async () => ({ output: [{ type: "text", text: "ok" }] }),
});

const readTool = defineTool({
  name: "read",
  description: "Read a file.",
  parameters: anyArgs,
  execute: async () => ({ output: [{ type: "text", text: "file body" }] }),
});

type Logged = { recalls: RecallEvent[]; repeats: RepeatEvent[] };

async function openConversation(
  provider: ScriptedProvider,
): Promise<{ conversation: Conversation; economy: ContextEconomy; logged: Logged }> {
  const logged: Logged = { recalls: [], repeats: [] };
  const economy = createContextEconomy({
    dataDir: dir,
    mode: "off",
    telemetry: {
      recall: (event) => logged.recalls.push(event),
      repeated: (event) => logged.repeats.push(event),
    },
  });
  const registry = createRegistry();
  const tools = defineExtension({ name: "test-tools", tools: [runTool, bashTool, readTool] });
  registry.install(tools);
  registry.install(economy.extension);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry },
    context: ctx,
  });
  open.push(harness);
  const conversation = await harness.root(ctx, {
    agent: { model: provider.model, extensions: [tools, economy.extension] },
  });
  return { conversation, economy, logged };
}

async function ask(conversation: Conversation, content: string): Promise<void> {
  const settled = await (await conversation.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done") throw new Error(`input not answered: ${JSON.stringify(settled)}`);
}

describe("context economy telemetry in a Harness", () => {
  it("logs repeated commands and reads, split by the first mask", async () => {
    const provider = createScriptedProvider();
    let economyRef: ContextEconomy | undefined;
    let conversationId: ConversationId | undefined;
    provider.enqueue(
      callTools(toolCall("run", { argv: ["git", "status"] }, "c1")),
      // The same command through bash shares the key with the run call.
      callTools(toolCall("bash", { command: "git status" }, "c2")),
      callTools(toolCall("read", { path: "a.ts" }, "c3")),
      // Another range of the same file is a new call.
      callTools(toolCall("read", { path: "a.ts", offset: 10 }, "c4")),
      () => {
        if (economyRef !== undefined && conversationId !== undefined) {
          economyRef.telemetry?.markMasked(conversationId);
        }
        return callTools(toolCall("read", { path: "a.ts" }, "c5"));
      },
      answer("done"),
    );
    const { conversation, economy, logged } = await openConversation(provider);
    economyRef = economy;
    conversationId = conversation.id;
    await ask(conversation, "go");

    expect(logged.repeats).toEqual([
      {
        conversationId: conversation.id,
        tool: "bash",
        afterMask: false,
        calls_before_mask: 2,
        dup_calls_before_mask: 1,
        calls_after_mask: 0,
        dup_calls_after_mask: 0,
      },
      {
        conversationId: conversation.id,
        tool: "read",
        afterMask: true,
        calls_before_mask: 4,
        dup_calls_before_mask: 1,
        calls_after_mask: 1,
        dup_calls_after_mask: 1,
      },
    ]);
    expect(logged.recalls).toEqual([]);
  });

  it("logs each recall and vcc_recall call as a hit or a miss", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(
      callTools(toolCall("run", { argv: ["git", "status"] }, "c1")),
      answer("clean"),
      // A new turn: vcc_recall leaves out matches from the current turn.
      callTools(toolCall("recall", { match: "git status" }, "c2")),
      callTools(toolCall("recall", { id: "#0000000000" }, "c3")),
      callTools(toolCall("vcc_recall", { query: "git status" }, "c4")),
      callTools(toolCall("vcc_recall", { query: "zzz-never-said" }, "c5")),
      answer("done"),
    );
    const { conversation, logged } = await openConversation(provider);
    await ask(conversation, "check git status");
    await ask(conversation, "what did git status say?");

    expect(logged.recalls.map(({ tool, by, hit }) => ({ tool, by, hit }))).toEqual([
      { tool: "recall", by: "match", hit: true },
      { tool: "recall", by: "id", hit: false },
      { tool: "vcc_recall", by: "query", hit: true },
      { tool: "vcc_recall", by: "query", hit: false },
    ]);
    for (const event of logged.recalls) {
      expect(event.conversationId).toBe(conversation.id);
      expect(event.chars).toBeGreaterThan(0);
    }
    // Recall calls are not counted as repeated commands.
    expect(logged.repeats).toEqual([]);
  });

  it("logs nothing when no telemetry log is given", () => {
    const economy = createContextEconomy({ dataDir: dir, mode: "off" });
    expect(economy.telemetry).toBeUndefined();
    expect(economy.hooks).toHaveLength(1);
  });
});

describe("dup-calls tracker", () => {
  it("keys a command by its text and a read by path and range", () => {
    const status = callKey({ toolName: "bash", args: {}, command: "git status" });
    expect(callKey({ toolName: "run", args: {}, command: "git status" })).toBe(status);
    expect(callKey({ toolName: "read", args: { path: "a" }, command: undefined })).not.toBe(
      callKey({ toolName: "read", args: { path: "a", limit: 5 }, command: undefined }),
    );
    expect(callKey({ toolName: "write", args: { path: "a" }, command: undefined })).toBeNull();
    expect(callKey({ toolName: "read", args: {}, command: undefined })).toBeNull();
  });

  it("counts before and after the first mask", () => {
    const tracker = newDupTracker();
    expect(tracker.note("a")).toBe(false);
    expect(tracker.note("a")).toBe(true);
    tracker.markMasked();
    expect(tracker.note("b")).toBe(false);
    expect(tracker.note("a")).toBe(true);
    expect(tracker.note(null)).toBe(false);
    expect(tracker.counts()).toEqual({
      calls_before_mask: 2,
      dup_calls_before_mask: 1,
      calls_after_mask: 2,
      dup_calls_after_mask: 1,
    });
  });
});
