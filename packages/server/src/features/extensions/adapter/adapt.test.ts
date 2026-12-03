/**
 * The adapter against a real pi-durable harness on SQLite with the scripted provider: fixtures in
 * `../testing/fixtures` are loaded by pi's own loader, adapted, and installed in the registry.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  type Harness,
  type HarnessOptions,
  type Storage,
} from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { loadExtensionAt } from "../recorder/record";
import { adaptExtension, type AdaptedExtension, INTERRUPTED_TEXT } from "./adapt";

const ctx = BACKGROUND_CONTEXT;
const fixtures = join(import.meta.dirname, "..", "testing", "fixtures");
const CRASH_CHILD = join(import.meta.dirname, "../../../lib/durable/testing/crash-child.mjs");

let dir: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-adapt-"));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

/** A plain host tool, so hook-only fixtures have a call to guard. */
const echo = defineTool({
  name: "echo",
  description: "Echo the text.",
  parameters: { type: "object", properties: { text: { type: "string" } } },
  execute: async (args) => ({
    output: [{ type: "text", text: `echo ${z.object({ text: z.string() }).parse(args).text}` }],
  }),
});

type Posted = { conversationId: number; extensionId: string; text: string };

type Setup = {
  readonly adapted: AdaptedExtension[];
  readonly logs: string[];
  readonly posted: Posted[];
  readonly provider: ScriptedProvider;
  readonly harness: Harness;
  readonly storage: Storage;
};

async function setup(
  names: readonly string[],
  sessionId = "thread-test",
  settings?: HarnessOptions["settings"],
): Promise<Setup> {
  const logs: string[] = [];
  const posted: Posted[] = [];
  const provider = createScriptedProvider();
  const registry = createRegistry();
  registry.install(defineExtension({ name: "host", tools: [echo] }));
  const adapted: AdaptedExtension[] = [];
  for (const name of names) {
    const loaded = await loadExtensionAt(join(fixtures, name));
    if (loaded.error !== undefined) throw new Error(loaded.error);
    for (const extension of loaded.extensions) {
      const one = adaptExtension({
        extension,
        extensionId: name,
        cwd: dir,
        sessionId,
        log: (line) => logs.push(line),
        postSystemEntry: (entry) => {
          posted.push(entry);
        },
      });
      await one.onSessionStart();
      registry.install(one.extension);
      adapted.push(one);
    }
  }
  const { harness, storage } = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry, ...(settings === undefined ? {} : { settings }) },
    context: ctx,
  });
  open.push(harness);
  return { adapted, logs, posted, provider, harness, storage };
}

async function run(conversation: Conversation, content: string): Promise<void> {
  const submission = await conversation.submit({ type: "input", content }, ctx);
  const settled = await submission.wait(ctx);
  if (settled.status !== "done") throw new Error(`run did not finish: ${JSON.stringify(settled)}`);
}

async function toolResults(conversation: Conversation): Promise<ToolResultMessage[]> {
  const page = await conversation.entries({ order: "ascending" }, 100, undefined, ctx);
  return page.items.flatMap((entry) => {
    const message = entry.model?.[0];
    return message?.role === "toolResult" ? [message] : [];
  });
}

/** How the model reads a Harness diagnostic (a block, an interruption). */
function harness(message: string): string {
  return `<harness>\n[error] ${message}\n</harness>`;
}

function text(message: ToolResultMessage | undefined): string {
  return (message?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
}

async function start(s: Setup): Promise<Conversation> {
  s.harness.resume();
  return s.harness.root(ctx, { agent: { model: s.provider.model } });
}

describe("adaptExtension", () => {
  it("runs an extension tool and blocks a call its tool_call hook rejects (supported.js)", async () => {
    const s = await setup(["supported.js"]);
    const conversation = await start(s);
    s.provider.enqueue(
      callTools(toolCall("fixture_count", { text: "a" }, "c1")),
      callTools(toolCall("fixture_count", { text: "forbidden" }, "c2")),
      callTools(toolCall("fixture_count", { text: "b" }, "c3")),
      answer("done"),
    );
    await run(conversation, "count");

    const results = await toolResults(conversation);
    expect(results.map((r) => [r.toolCallId, text(r), r.isError])).toEqual([
      ["c1", "count=1 text=a", false],
      ["c2", harness("Tool call blocked: fixture says no"), true],
      ["c3", "count=2 text=b", false],
    ]);
    expect(s.posted).toEqual([]);
  });

  it("gives session_start and every tool call one session id: the thread's (session-id.js)", async () => {
    // pi-agent-browser names its browser after this id and keeps it open; a new id per call
    // started a new Chrome on every browser tool call.
    const s = await setup(["session-id.js"], "thread-42");
    const conversation = await start(s);
    s.provider.enqueue(
      callTools(toolCall("fixture_session_id", {}, "c1")),
      callTools(toolCall("fixture_session_id", {}, "c2")),
      answer("done"),
    );
    await run(conversation, "id");

    const results = await toolResults(conversation);
    expect(results.map(text)).toEqual([
      "start=thread-42 call=thread-42",
      "start=thread-42 call=thread-42",
    ]);
  });

  it("denies ctx.ui.confirm, so the guard blocks without hanging (guard.js)", async () => {
    const s = await setup(["guard.js"]);
    const conversation = await start(s);
    s.provider.enqueue(callTools(toolCall("echo", { text: "hi" }, "c1")), answer("done"));
    await run(conversation, "echo");

    const [result] = await toolResults(conversation);
    expect([text(result), result?.isError]).toEqual([
      harness("Tool call blocked: guard denied"),
      true,
    ]);
    expect(s.logs).toEqual([
      "extension guard.js: skipped ctx.ui.confirm (resolved false) (not supported on the server)",
    ]);
  }, 5_000);

  it("disables a throwing extension for the run, posts a system entry, and finishes (throws.js)", async () => {
    const s = await setup(["throws.js", "supported.js"]);
    const conversation = await start(s);
    s.provider.enqueue(
      callTools(toolCall("echo", { text: "one" }, "c1")),
      callTools(toolCall("fixture_count", { text: "forbidden" }, "c2")),
      answer("done"),
    );
    await run(conversation, "echo, then count");

    const posted = {
      conversationId: conversation.id,
      extensionId: "throws.js",
      text: "Extension throws.js threw in tool_call and is disabled for the rest of this run: fixture hook failed",
    };
    // One entry for two calls: the second call skipped the disabled hook. supported.js still ran.
    expect((await toolResults(conversation)).map(text)).toEqual([
      "echo one",
      harness("Tool call blocked: fixture says no"),
    ]);
    expect(s.posted).toEqual([posted]);

    // The next run starts with the extension enabled again.
    s.provider.enqueue(callTools(toolCall("echo", { text: "three" }, "c3")), answer("done"));
    await run(conversation, "echo again");
    expect((await toolResults(conversation)).map(text).at(-1)).toBe("echo three");
    expect(s.posted).toEqual([posted, posted]);
    expect(s.adapted[1]?.isDisabled(conversation.id)).toBe(false);
  });

  it("adds a before_agent_start section, applies context, and logs skipped APIs once (hooks.js)", async () => {
    const s = await setup(["hooks.js"]);
    const conversation = await start(s);
    s.provider.enqueue(answer("one"), answer("two"));
    await run(conversation, "first");
    await run(conversation, "second");

    const [first] = s.provider.requests;
    const serialized = JSON.stringify(first?.messages);
    expect(serialized).toContain("FIXTURE RULES");
    expect(first?.messages.at(-1)).toMatchObject({ role: "user", content: "FIXTURE NOTE" });
    expect(s.logs).toEqual([
      "extension hooks.js: skipped registerCommand(fixture) (not supported on the server)",
      "extension hooks.js: skipped ctx.ui.notify (not supported on the server)",
    ]);
  });

  it("fires before_agent_start with each run's prompt before the model calls a tool (prompt.js)", async () => {
    const s = await setup(["prompt.js"]);
    const conversation = await start(s);
    s.provider.enqueue(
      callTools(toolCall("fixture_prompts", {}, "p-1")),
      answer("one"),
      callTools(toolCall("fixture_prompts", {}, "p-2")),
      answer("two"),
    );
    await run(conversation, "first");
    await run(conversation, "remember this: tabs");

    // The memory extension reads the latest prompt as lastUserText when the model calls
    // memory_write, so the last prompt each call sees must be its run's.
    const [one, two] = (await toolResults(conversation)).map(
      (result) => JSON.parse(text(result)) as string[],
    );
    expect(one?.at(-1)).toBe("first");
    expect(two?.at(-1)).toBe("remember this: tabs");
  });

  it("lists its tools' prompt guidelines in its section, once each, like pi's rules", async () => {
    const s = await setup(["guidelines.js"]);
    const conversation = await start(s);
    s.provider.enqueue(answer("one"));
    await run(conversation, "first");

    const serialized = JSON.stringify(s.provider.requests[0]?.messages);
    expect(serialized.match(/- Prefer fixture_search over grep\./g)).toHaveLength(1);
  });

  it("fires session_start and session_shutdown without a session (FR-E5)", async () => {
    const loaded = await loadExtensionAt(join(fixtures, "supported.js"));
    const [extension] = loaded.extensions;
    if (extension === undefined) throw new Error("not loaded");
    const adapted = adaptExtension({
      extension,
      extensionId: "supported.js",
      cwd: dir,
      sessionId: "thread-test",
      log: () => {},
      postSystemEntry: () => {},
    });
    await expect(adapted.onSessionStart()).resolves.toBeUndefined();
    await expect(adapted.onSessionShutdown()).resolves.toBeUndefined();
    expect(adapted.tools.map((tool) => tool.name)).toEqual(["fixture_count"]);
  });
});

/** Run crash-child.mjs until its `gate` tool starts, then SIGKILL it. */
async function crashMidToolCall(dbPath: string): Promise<void> {
  const child = spawn(process.execPath, [CRASH_CHILD, dbPath, "unsafe"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<NodeJS.Signals | number | null>((resolve) => {
    child.on("exit", (code, signal) => resolve(signal ?? code));
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("STARTED\n")) resolve();
    });
    void exited.then((how) => reject(new Error(`child exited early (${how}): ${stderr}`)));
  });
  child.kill("SIGKILL");
  expect(await exited).toBe("SIGKILL");
}

describe("session_before_compact (compact.js)", () => {
  // As in the M0.6 spike: each user message is ~100 tokens, so keepRecentTokens 150 summarizes
  // turn 1 and keeps turns 2 and 3.
  const settings = { compaction: { enabled: false, keepRecentTokens: 150 } };

  async function compactOnce(instructions: string) {
    const s = await setup(["compact.js"], "thread-test", settings);
    const conversation = await start(s);
    s.provider.enqueue(
      callTools(toolCall("read", { path: "notes.md" }, "r1")),
      answer("ok-1"),
      answer("ok-2"),
      answer("ok-3"),
    );
    await run(conversation, "a".repeat(400));
    await run(conversation, "b".repeat(400));
    await run(conversation, "c".repeat(400));
    // The handler's own model request, through ctx.modelRegistry.
    s.provider.enqueue(answer("extracted"));
    const requestsBefore = s.provider.requests.length;
    Reflect.deleteProperty(globalThis, "__canopyCompactSeen");

    const taskId = await conversation.compact(instructions, ctx);
    const task = await s.harness.waitForTask(taskId, ctx);
    await conversation.waitForIdle(ctx);
    const page = await conversation.entries({ order: "ascending" }, 100, undefined, ctx);
    const compaction = page.items.find((entry) => entry.kind === "pi.compaction");
    const view = await conversation.context(ctx);
    return {
      seen: Reflect.get(globalThis, "__canopyCompactSeen"),
      status: task.state.outcome.status,
      compaction,
      requests: s.provider.requests.length - requestsBefore,
      viewText: JSON.stringify(view.messages),
    };
  }

  it("hands the handler pi's event and a working ctx.modelRegistry", async () => {
    const result = await compactOnce("observe");
    expect(result.seen).toMatchObject({
      reason: "manual",
      willRetry: false,
      // pi-durable's model context for turn 1, its system entry included.
      summarized: ["user", "system", "assistant", "toolResult", "assistant"],
      read: ["notes.md"],
      aborted: false,
      completed: "extracted",
    });
    expect(result.seen).toHaveProperty("tokensBefore", expect.any(Number));
  });

  it("places the handler's summary with no summarizer request", async () => {
    const result = await compactOnce("summary");
    expect(result.status).toBe("completed");
    expect(result.compaction).toBeDefined();
    expect(result.viewText).toContain("FIXTURE SUMMARY");
    // One request: the handler's own `complete`. Durable's summarizer never ran.
    expect(result.requests).toBe(1);
  });

  it("declines the compaction when the handler cancels", async () => {
    const result = await compactOnce("cancel");
    expect(result.compaction).toBeUndefined();
    expect(result.viewText).not.toContain("FIXTURE SUMMARY");
    expect(result.requests).toBe(1);
  });
});

describe("provider, message and run events (events.js)", () => {
  it("fires message_end per answer and agent_end with the run's messages; skips a replacement", async () => {
    const s = await setup(["events.js"]);
    const conversation = await start(s);
    s.provider.enqueue(callTools(toolCall("echo", { text: "hi" }, "c1")), answer("done"));
    await run(conversation, "go");
    // afterRun runs after the submission settles, before the conversation is idle.
    await conversation.waitForIdle(ctx);

    expect(Reflect.get(globalThis, "__canopyEventsSeen")).toEqual({
      messageEnd: ["assistant", "assistant"],
      agentEnd: [["user", "system", "assistant", "toolResult", "assistant"]],
    });
    expect(s.logs).toContain(
      "extension events.js: skipped message_end replacement message (not supported on the server)",
    );
  });

  it("chains before_provider_request: each handler sees the body the one before returned", async () => {
    // The scripted provider never builds a body, so call the hook the harness would.
    const s = await setup(["events.js"]);
    const generation = s.adapted[0]?.hooks.find(
      (registration) => registration.task === hook(GenerationTask, {}).task,
    );
    const handler: unknown = Reflect.get(generation?.handlers ?? {}, "beforeProviderRequest");
    if (typeof handler !== "function") throw new Error("no beforeProviderRequest hook");
    const api = { conversationId: 1, models: s.provider.models };
    const result: unknown = await handler({ model: undefined, payload: { body: 1 } }, api, ctx);
    expect(result).toEqual({ payload: { body: 1, tagged: true, second: true } });
  });
});

describe("FR-E9 interrupted extension tool call", () => {
  it("resumes with the interrupted text and does not rerun the tool", async () => {
    await crashMidToolCall(join(dir, "harness.sqlite"));
    const s = await setup(["interrupt.js"]);
    s.provider.enqueue(answer("final"));
    const root = await s.harness.root(ctx);
    const record = await s.storage.submissionByRequest(root.id, "crash-1", ctx);
    if (record?.status !== "placed") throw new Error(`expected a placed input: ${record?.status}`);

    s.harness.resume();
    const settled = await (await s.harness.submission(record.id, ctx))?.wait(ctx);

    expect(settled?.status).toBe("done");
    const [result] = await toolResults(root);
    // `GATE-RERUN` would mean the tool ran again.
    expect([text(result), result?.isError]).toEqual([harness(INTERRUPTED_TEXT), true]);
    const [request] = s.provider.requests;
    expect(request === undefined ? [] : toolResultTexts(request)).toEqual([
      harness(INTERRUPTED_TEXT),
    ]);
  }, 20_000);
});
