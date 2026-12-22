import type { AssistantMessage, Context, Model, Models } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { runOneShot } from "../one-shot";
import { loadPiModels } from "../pi-models";

const MODEL = { provider: "anthropic", id: "small" };

type Stub = Pick<Models, "getModel" | "completeSimple">;

const MODEL_STUB: Model<"anthropic-messages"> = {
  id: "small",
  name: "small",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "http://localhost",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100,
};

function reply(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: "A title" }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "small",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1,
    ...overrides,
  };
}

function stub(result: () => Promise<AssistantMessage>) {
  const calls: { context: Context; options: unknown }[] = [];
  const models: Stub = {
    getModel: () => MODEL_STUB,
    completeSimple: (_model, context, options) => {
      calls.push({ context, options });
      return result();
    },
  };
  return { calls, models };
}

function run(args: {
  result: () => Promise<AssistantMessage>;
  model?: typeof MODEL | undefined;
  signal?: AbortSignal;
}) {
  const { models, calls } = stub(args.result);
  const out = runOneShot({
    models,
    model: "model" in args ? args.model : MODEL,
    request: {
      system: "Name it.",
      input: "fix the login bug",
      signal: args.signal ?? new AbortController().signal,
    },
  });
  return { out, calls };
}

describe("runOneShot", () => {
  it("sends the system prompt and the input only, and returns the reply text", async () => {
    const signal = new AbortController().signal;
    const { out, calls } = run({ result: () => Promise.resolve(reply()), signal });
    expect(await out).toEqual({ ok: true, value: "A title" });
    expect(calls[0]?.context).toMatchObject({
      systemPrompt: "Name it.",
      messages: [{ role: "user", content: "fix the login bug" }],
    });
    expect(calls[0]?.context.tools).toBeUndefined();
    expect(calls[0]?.options).toMatchObject({ signal });
  });

  it("has no small model: no call", async () => {
    const { out, calls } = run({ result: () => Promise.resolve(reply()), model: undefined });
    expect(await out).toEqual({ ok: false, error: { reason: "no_small_model" } });
    expect(calls).toHaveLength(0);
  });

  it("maps abort, model errors, empty replies and throws to failures", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const early = run({ result: () => Promise.resolve(reply()), signal: aborted.signal });
    expect(await early.out).toEqual({ ok: false, error: { reason: "aborted" } });
    expect(early.calls).toHaveLength(0);

    const cases: [() => Promise<AssistantMessage>, object][] = [
      [() => Promise.resolve(reply({ stopReason: "aborted" })), { reason: "aborted" }],
      [
        () => Promise.resolve(reply({ stopReason: "error", errorMessage: "429" })),
        { reason: "failed", message: "429" },
      ],
      [
        () => Promise.resolve(reply({ content: [] })),
        { reason: "failed", message: "The model replied with no text." },
      ],
      [
        () => Promise.reject(new Error("socket hang up")),
        { reason: "failed", message: "socket hang up" },
      ],
    ];
    for (const [result, error] of cases) {
      expect(await run({ result }).out).toEqual({ ok: false, error });
    }
  });

  it("fails, without a network call, when pi has no credentials for the small model", async () => {
    const models = await loadPiModels({ agentDir: "/nonexistent-pi-agent-dir", env: {} });
    const known = models.getModels("anthropic")[0];
    if (known === undefined) throw new Error("pi-ai lists no anthropic model");
    const out = await runOneShot({
      models,
      model: { provider: known.provider, id: known.id },
      request: { system: "s", input: "i", signal: new AbortController().signal },
    });
    expect(out).toMatchObject({ ok: false, error: { reason: "failed" } });
  });
});
