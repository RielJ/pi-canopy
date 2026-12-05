/**
 * Harness-level: the masking trigger on a real pi-durable Harness (node SQLite, scripted provider).
 * The harness clock runs `skew` ahead of the wall clock, so a test moves time past the cache
 * lifetime without waiting; the provider's answers are stamped with the wall clock.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  defineTool,
  type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { isPlaceholder } from "./mask-message";
import type { MaskPolicy, WarmMaskPolicy } from "./plan-mask";
import { createMaskingTrigger, MASK_ENTRY_KIND, type MaskStep } from "./trigger";

const ctx = BACKGROUND_CONTEXT;
const TTL_MS = 300_000;
const GAP_MS = 10 * 60_000;

/** Small budgets, so a few 2,000-char reads already have old ones to mask. */
const POLICY: MaskPolicy = {
  keepRecentTokens: 100,
  keepRecentRounds: 1,
  minResultChars: 500,
  maskableTools: new Set(["read"]),
};

let dir: string;
let skew = 0;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-mask-trigger-"));
  skew = 0;
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

const readTool = defineTool({
  name: "read",
  description: "Read a file.",
  parameters: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
    additionalProperties: false,
  },
  execute: async (args) => {
    const { path } = z.object({ path: z.string() }).parse(args);
    const text = Array.from({ length: 40 }, (_, line) =>
      `${path} line ${line} `.padEnd(50, "x"),
    ).join("\n");
    return { output: [{ type: "text", text }], details: {} };
  },
});

type Opened = {
  readonly harness: Harness;
  /** Waits for the trigger's scheduled writes. */
  readonly flush: () => Promise<void>;
  readonly steps: MaskStep[];
  readonly writeErrors: unknown[];
  readonly extensions: readonly Extension[];
};

async function openHarness(
  provider: ScriptedProvider,
  warm?: WarmMaskPolicy | false,
): Promise<Opened> {
  const steps: MaskStep[] = [];
  const writeErrors: unknown[] = [];
  let bound: Harness | undefined;
  const trigger = createMaskingTrigger({
    policy: POLICY,
    ...(warm === undefined ? {} : { warm }),
    fallbackTtlMs: TTL_MS,
    onStep: (step) => steps.push(step),
    onWriteError: ({ error }) => writeErrors.push(error),
    write: async ({ conversationId, entry }) => {
      const conversation = await bound?.conversation(conversationId, ctx);
      if (conversation === undefined) throw new Error("no conversation");
      const settled = await (await conversation.submit({ type: "write", entry }, ctx)).wait(ctx);
      if (settled.status !== "done") throw new Error(`write: ${settled.status}`);
    },
  });
  const tools = defineExtension({ name: "test-read", tools: [readTool] });
  const masking = defineExtension({ name: "test-masking", hooks: [trigger.hook] });
  const registry = createRegistry();
  registry.install(tools);
  registry.install(masking);
  const { harness } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry, now: () => Date.now() + skew },
    context: ctx,
  });
  bound = harness;
  open.push(harness);
  return { harness, flush: trigger.flush, steps, writeErrors, extensions: [tools, masking] };
}

async function ask(
  opened: Pick<Opened, "flush">,
  conversation: Conversation,
  content: string,
): Promise<void> {
  const settled = await (await conversation.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done") throw new Error(`input not answered: ${JSON.stringify(settled)}`);
  await opened.flush();
}

async function maskEntries(conversation: Conversation): Promise<number> {
  const page = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
  return page.items.filter((entry) => entry.kind === MASK_ENTRY_KIND).length;
}

function placeholders(request: CapturedRequest): string[] {
  return request.messages.flatMap((message) =>
    message.role === "toolResult"
      ? message.content.flatMap((part) =>
          part.type === "text" && isPlaceholder(part.text) ? [part.text] : [],
        )
      : [],
  );
}

/** The request's messages as the provider would serialize them. */
function bytes(messages: readonly Message[]): string[] {
  return messages.map((message) => JSON.stringify(message));
}

/** Every tool result answers a call of an earlier assistant message, and no call is answered twice. */
function pairingIsValid(request: CapturedRequest): boolean {
  const open = new Set<string>();
  for (const message of request.messages) {
    if (message.role === "assistant")
      for (const part of message.content) if (part.type === "toolCall") open.add(part.id);
    if (message.role === "toolResult") {
      if (!open.has(message.toolCallId)) return false;
      open.delete(message.toolCallId);
    }
  }
  return true;
}

/** Run 1: three reads of `a.ts` and one of `b.ts`, then an answer. Four requests. */
function enqueueFirstRun(provider: ScriptedProvider): void {
  provider.enqueue(
    callTools(toolCall("read", { path: "a.ts" }, "r1")),
    callTools(toolCall("read", { path: "a.ts" }, "r2")),
    callTools(toolCall("read", { path: "a.ts" }, "r3")),
    callTools(toolCall("read", { path: "b.ts" }, "r4")),
    answer("done"),
  );
}

async function firstRun(
  provider: ScriptedProvider,
): Promise<{ opened: Opened; root: Conversation }> {
  const opened = await openHarness(provider);
  const root = await opened.harness.root(ctx, {
    agent: { model: provider.model, extensions: [...opened.extensions] },
  });
  enqueueFirstRun(provider);
  await ask(opened, root, "go");
  return { opened, root };
}

describe("masking trigger in a Harness", () => {
  it("masks on the request after a cache-lifetime gap, and the next request keeps its prefix", async () => {
    const provider = createScriptedProvider();
    const { opened, root } = await firstRun(provider);
    // Warm requests all through run 1; the first request had nothing old enough to mask.
    expect(opened.steps).toEqual([]);
    expect(await maskEntries(root)).toBe(0);

    skew += GAP_MS;
    const before = provider.requests.length;
    provider.enqueue(callTools(toolCall("read", { path: "c.ts" }, "r5")), answer("again"));
    await ask(opened, root, "next");

    const cold = provider.requests[before];
    const after = provider.requests[before + 1];
    if (cold === undefined || after === undefined) throw new Error("requests missing");
    expect(opened.steps).toEqual([
      expect.objectContaining({ reason: "ttl", results: 2, applied: 2 }),
    ]);
    // r1 and r2 are masked; r3 is the newest read of a.ts, r4 the only one of b.ts.
    expect(placeholders(cold)).toHaveLength(2);
    expect(bytes(after.messages).slice(0, cold.messages.length)).toEqual(bytes(cold.messages));
    expect(await maskEntries(root)).toBe(1);
    expect(opened.writeErrors).toEqual([]);
    for (const request of provider.requests) expect(pairingIsValid(request)).toBe(true);
  });

  it("writes nothing on a warm request, or on a cold one with nothing new to mask", async () => {
    const provider = createScriptedProvider();
    const { opened, root } = await firstRun(provider);
    skew += GAP_MS;
    provider.enqueue(answer("masked"));
    await ask(opened, root, "next");
    expect(await maskEntries(root)).toBe(1);

    // Warm: same clock. A new file, so no older read becomes stale.
    provider.enqueue(callTools(toolCall("read", { path: "c.ts" }, "r6")), answer("warm"));
    await ask(opened, root, "warm");
    // Cold again, but r1 and r2 are masked already and nothing else is old enough.
    skew += GAP_MS;
    provider.enqueue(answer("cold"));
    await ask(opened, root, "cold");
    expect(opened.steps.map((step) => step.reason)).toEqual(["ttl"]);
    expect(await maskEntries(root)).toBe(1);
  });

  describe("large results on a warm cache", () => {
    /** Each read returns about 2,040 chars, so three old ones clear the gain and two do not. */
    const WARM: WarmMaskPolicy = { minResultChars: 1_500, minGainChars: 5_000 };

    async function warmRun(
      warm: WarmMaskPolicy | false,
    ): Promise<{ opened: Opened; root: Conversation; provider: ScriptedProvider }> {
      const provider = createScriptedProvider();
      const opened = await openHarness(provider, warm);
      const root = await opened.harness.root(ctx, {
        agent: { model: provider.model, extensions: [...opened.extensions] },
      });
      provider.enqueue(
        ...["a", "b", "c", "d", "e"].map((name) =>
          callTools(toolCall("read", { path: `${name}.ts` }, `w-${name}`)),
        ),
        answer("done"),
      );
      await ask(opened, root, "go");
      return { opened, root, provider };
    }

    it("masks old large results once, in one batch, without waiting for a cold cache", async () => {
      const { opened, root } = await warmRun(WARM);
      // Each read is the only one of its file, so the cold rule alone would never mask them.
      expect(opened.steps).toEqual([
        expect.objectContaining({ reason: "large", results: 3, applied: 3 }),
      ]);
      expect(await maskEntries(root)).toBe(1);
      expect(opened.writeErrors).toEqual([]);
    });

    it("breaks the cached prefix once: later requests extend the masked one", async () => {
      const { opened, root, provider } = await warmRun(WARM);
      provider.enqueue(answer("next"));
      await ask(opened, root, "next");

      const counts = provider.requests.map((request) => placeholders(request).length);
      // Requests 1-4 carry no placeholder; request 5 masks a, b and c; every later one keeps them.
      expect(counts).toEqual([0, 0, 0, 0, 3, 3, 3]);
      const breaks = provider.requests.slice(1).filter((request, index) => {
        const previous = provider.requests[index];
        if (previous === undefined) return false;
        const prefix = bytes(request.messages).slice(0, previous.messages.length);
        return JSON.stringify(prefix) !== JSON.stringify(bytes(previous.messages));
      });
      expect(breaks).toHaveLength(1);
      for (const request of provider.requests) expect(pairingIsValid(request)).toBe(true);
    });

    it("masks nothing on a warm cache when the warm rule is off", async () => {
      const { opened, root } = await warmRun(false);
      expect(opened.steps).toEqual([]);
      expect(await maskEntries(root)).toBe(0);
    });
  });

  it("masks a read that a newer read of the same file made stale, on the next cold request", async () => {
    const provider = createScriptedProvider();
    const { opened, root } = await firstRun(provider);
    skew += GAP_MS;
    provider.enqueue(answer("masked"));
    await ask(opened, root, "next");
    provider.enqueue(callTools(toolCall("read", { path: "b.ts" }, "r6")), answer("warm"));
    await ask(opened, root, "warm");
    skew += GAP_MS;
    provider.enqueue(answer("cold"));
    await ask(opened, root, "cold");
    expect(opened.steps).toEqual([
      expect.objectContaining({ reason: "ttl", results: 2 }),
      expect.objectContaining({ reason: "ttl", results: 1 }),
    ]);
    expect(await maskEntries(root)).toBe(2);
    const last = provider.requests.at(-1);
    if (last === undefined) throw new Error("request missing");
    expect(placeholders(last)).toHaveLength(3);
  });

  it("rebuilds the same request from storage after a restart", async () => {
    const provider = createScriptedProvider();
    const { opened, root } = await firstRun(provider);
    skew += GAP_MS;
    provider.enqueue(answer("masked"));
    await ask(opened, root, "next");
    const cold = provider.requests.at(-1);
    if (cold === undefined) throw new Error("request missing");
    await opened.harness.close(ctx);
    open.splice(open.indexOf(opened.harness), 1);

    const reopened = await openHarness(provider);
    const again = await reopened.harness.conversation(root.id, ctx);
    if (again === undefined) throw new Error("conversation missing");
    provider.enqueue(answer("after restart"));
    await ask(reopened, again, "after restart");
    const next = provider.requests.at(-1);
    if (next === undefined) throw new Error("request missing");
    expect(reopened.steps).toEqual([]);
    expect(bytes(next.messages).slice(0, cold.messages.length)).toEqual(bytes(cold.messages));
  });

  describe("forks", () => {
    async function fork(root: Conversation): Promise<Conversation> {
      const newest = (await root.entries({ order: "descending" }, 1, undefined, ctx)).items[0];
      if (newest === undefined) throw new Error("root has no entries");
      return root.fork(newest.id, { ownership: { kind: "ownerless" } }, ctx);
    }

    async function maskOwners(conversation: Conversation): Promise<number[]> {
      const page = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
      return page.items
        .filter((entry) => entry.kind === MASK_ENTRY_KIND)
        .map((entry) => entry.conversationId);
    }

    it("a child's first request is cold and masks the history it inherited", async () => {
      const provider = createScriptedProvider();
      const { opened, root } = await firstRun(provider);
      const child = await fork(root);

      // No time gap: the parent's newest answer is recent, but it is not the child's.
      provider.enqueue(callTools(toolCall("read", { path: "c.ts" }, "c1")), answer("child done"));
      const before = provider.requests.length;
      await ask(opened, child, "child task");
      const first = provider.requests[before];
      const second = provider.requests[before + 1];
      if (first === undefined || second === undefined) throw new Error("requests missing");
      expect(opened.steps).toEqual([
        expect.objectContaining({ conversationId: child.id, reason: "first", results: 2 }),
      ]);
      expect(placeholders(first)).toHaveLength(2);
      expect(bytes(second.messages).slice(0, first.messages.length)).toEqual(bytes(first.messages));
      expect(await maskOwners(child)).toEqual([child.id]);

      // The child's edits target entries it shares with the parent, but stay the child's.
      expect(await maskOwners(root)).toEqual([]);
      provider.enqueue(answer("parent again"));
      await ask(opened, root, "parent again");
      expect(placeholders(provider.requests.at(-1) ?? first)).toEqual([]);
    });

    it("a parent's mask after the fork never reaches the child", async () => {
      const provider = createScriptedProvider();
      const { opened, root } = await firstRun(provider);
      const child = await fork(root);

      skew += GAP_MS;
      provider.enqueue(answer("parent masked"));
      await ask(opened, root, "parent next");
      expect(await maskOwners(root)).toEqual([root.id]);
      expect(await maskOwners(child)).toEqual([]);

      provider.enqueue(answer("child done"));
      await ask(opened, child, "child task");
      // The child masks for itself on its own first request, with its own entry.
      expect(await maskOwners(child)).toEqual([child.id]);
      expect(opened.steps.map((step) => [step.conversationId, step.reason])).toEqual([
        [root.id, "ttl"],
        [child.id, "first"],
      ]);
    });
  });
});
