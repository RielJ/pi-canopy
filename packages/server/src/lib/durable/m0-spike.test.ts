/**
 * M0 Pi Durable spike (spec §11 "Spike results"). Each `describe` proves one checklist item against
 * the real @earendil-works/pi-durable 1.6.0 with a scripted pi-ai provider: no network, no credentials.
 * Where Durable behaves differently than the spec assumed, the test asserts the observed behaviour and
 * says so in a comment.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type CommitPublication,
  CompactionTask,
  type Conversation,
  type ConversationInit,
  createRegistry,
  defineDocFamily,
  defineExtension,
  defineTool,
  type EntryId,
  type EntryRecord,
  type Harness,
  type HarnessOptions,
  hook,
  type Registry,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqliteHarness, type OpenedHarness } from "./open-harness";
import { scanSessionFamily } from "./scan-session-family";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "./testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let dbPath: string;
const open: Harness[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-m0-"));
  dbPath = join(dir, "harness.sqlite");
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

async function openHarness(input: {
  provider: ScriptedProvider;
  registry?: Registry;
  settings?: HarnessOptions["settings"];
}): Promise<OpenedHarness> {
  const opened = await openSqliteHarness({
    path: dbPath,
    options: {
      models: input.provider.models,
      registry: input.registry ?? createRegistry(),
      ...(input.settings === undefined ? {} : { settings: input.settings }),
    },
    context: ctx,
  });
  open.push(opened.harness);
  return opened;
}

describe("M0.1 harness boots on node SQLite", () => {
  it("completes a scripted turn and stores the assistant message", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("Paris."));
    const { harness } = await openHarness({ provider });
    harness.resume();
    const root = await harness.root(ctx, { agent: { model: provider.model } });

    const submission = await root.submit({ type: "input", content: "Capital of France?" }, ctx);
    const settled = await submission.wait(ctx);

    expect(settled.status).toBe("done");
    if (settled.status !== "done" || settled.type !== "input") throw new Error("not answered");
    const stored = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), ctx);
    const message = stored?.model?.[0];
    expect(message?.role).toBe("assistant");
    expect(message?.role === "assistant" ? message.content : []).toEqual([
      { type: "text", text: "Paris." },
    ]);
    expect(provider.requests).toHaveLength(1);
  });
});

/** Minimal `canopy.threads` row for the spike; the real `ThreadDoc` (spec §5.2) lives in features/threads. */
type ThreadRow = {
  kind: "head" | "fork" | "side_quest";
  title: string;
  parentId: string | null;
};

const Threads = defineDocFamily<ThreadRow, ThreadRow>({
  kind: "canopy.threads",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

function threadInit(row: ThreadRow): ConversationInit {
  return async (tx, conversationId) => {
    await tx.doc(Threads, String(conversationId), row);
  };
}

/** Run one input to its answer and return the input's and the answer's entry ids. */
async function runInput(
  conversation: Conversation,
  content: string,
): Promise<{ input: EntryId; answer: EntryId }> {
  const settled = await (await conversation.submit({ type: "input", content }, ctx)).wait(ctx);
  if (settled.status !== "done" || settled.type !== "input") {
    throw new Error(`input not answered: ${JSON.stringify(settled)}`);
  }
  return { input: settled.entry, answer: settled.answer };
}

/** Run one input to its answer and return the answer's entry id. */
async function answerOnce(conversation: Conversation, content: string): Promise<EntryId> {
  return (await runInput(conversation, content)).answer;
}

describe("M0.2 fork() with init writes the canopy.threads row in the creating commit", () => {
  it("publishes the fork's conversation record and its row in one commit", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("first"));
    const { harness } = await openHarness({ provider });
    const root = await harness.root(ctx, {
      agent: { model: provider.model },
      init: threadInit({ kind: "head", title: "Root", parentId: null }),
    });
    const at = await answerOnce(root, "hello");

    const publications: CommitPublication[] = [];
    const observation = harness.observeCommits({
      advance: (publication) => {
        publications.push(publication);
      },
      end: () => {},
    });
    const fork = await root.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: threadInit({ kind: "fork", title: "Branch", parentId: String(root.id) }),
      },
      ctx,
    );
    // Publications are dispatched a microtask after the commit is stored.
    await new Promise((resolve) => setTimeout(resolve, 0));
    observation.detach();

    const creating = publications.filter((publication) =>
      publication.changes.some(
        (change) => change.type === "conversation" && change.value.id === fork.id,
      ),
    );
    expect(creating).toHaveLength(1);
    const rowChanges = creating[0]?.changes.filter(
      (change) =>
        change.type === "document" &&
        change.record.kind === "canopy.threads" &&
        change.record.key === String(fork.id),
    );
    expect(rowChanges).toHaveLength(1);
    // No other publication touches the fork's row: there is no state with the fork and no row.
    const rowCommits = publications.filter((publication) =>
      publication.changes.some(
        (change) => change.type === "document" && change.record.key === String(fork.id),
      ),
    );
    expect(rowCommits).toEqual(creating);
    expect(await harness.snapshot(Threads, String(fork.id), ctx)).toEqual({
      kind: "fork",
      title: "Branch",
      parentId: String(root.id),
    });
  });

  it("stores no fork when init throws (the fork and its row commit together or not at all)", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("first"));
    const { harness, storage } = await openHarness({ provider });
    const root = await harness.root(ctx, { agent: { model: provider.model } });
    const at = await answerOnce(root, "hello");
    const before = await storage.scanConversations({}, 100, undefined, ctx);

    await expect(
      root.fork(
        at,
        {
          ownership: { kind: "ownerless" },
          init: async (tx, conversationId) => {
            await tx.doc(Threads, String(conversationId), {
              kind: "fork",
              title: "doomed",
              parentId: null,
            });
            throw new Error("init failed");
          },
        },
        ctx,
      ),
    ).rejects.toThrow("init failed");

    const after = await storage.scanConversations({}, 100, undefined, ctx);
    expect(after.items.map((record) => record.id)).toEqual(before.items.map((record) => record.id));
    const rows = await storage.scanDocuments(
      { scope: { kind: "session" }, at: "current", kind: "canopy.threads" },
      100,
      undefined,
      ctx,
    );
    expect(rows.items).toHaveLength(0);
  });
});

describe("M0.3 a fresh Harness.open lists every thread with one scanDocuments", () => {
  it("reads every canopy.threads row after reopening the file", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("first"));
    const first = await openHarness({ provider });
    const root = await first.harness.root(ctx, {
      agent: { model: provider.model },
      init: threadInit({ kind: "head", title: "Root", parentId: null }),
    });
    const at = await answerOnce(root, "hello");
    const forkA = await root.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: threadInit({ kind: "fork", title: "A", parentId: String(root.id) }),
      },
      ctx,
    );
    const quest = await first.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: threadInit({ kind: "side_quest", title: "Q", parentId: String(root.id) }),
      },
      ctx,
    );
    await first.harness.close(ctx);
    open.splice(open.indexOf(first.harness), 1);

    const second = await openHarness({ provider });
    const scan = vi.spyOn(second.storage, "scanDocuments");
    const members = await scanSessionFamily({
      storage: second.storage,
      kind: "canopy.threads",
      context: ctx,
    });

    expect(scan).toHaveBeenCalledTimes(1);
    expect(
      members.map((member) => [member.key, member.value]).sort(([a], [b]) => Number(a) - Number(b)),
    ).toEqual([
      [String(root.id), { kind: "head", title: "Root", parentId: null }],
      [String(forkA.id), { kind: "fork", title: "A", parentId: String(root.id) }],
      [String(quest.id), { kind: "side_quest", title: "Q", parentId: String(root.id) }],
    ]);
  });
});

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;

/** A tool that counts its executions and returns fixed output and details. */
function probeTool(output: string): { tool: ToolRegistration; executions: () => number } {
  let executions = 0;
  const tool = defineTool({
    name: "probe",
    description: "Return a fixed string.",
    parameters: NO_ARGS,
    execute: async () => {
      executions++;
      return { output: [{ type: "text", text: output }], details: { fromTool: true } };
    },
  });
  return { tool, executions: () => executions };
}

async function entriesOf(conversation: Conversation): Promise<readonly EntryRecord[]> {
  const page = await conversation.entries({ order: "ascending" }, 1000, undefined, ctx);
  return page.items;
}

function toolResultMessage(entry: EntryRecord | undefined): ToolResultMessage | undefined {
  const message = entry?.model?.[0];
  return message?.role === "toolResult" ? message : undefined;
}

describe("M0.4 afterTool details persist on the stored tool-result entry", () => {
  it("stores the hook's details on the result message and reads them back after reopen", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("probe", {}, "call-1")), answer("done"));
    const probe = probeTool("RAW OUTPUT");
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "spike",
        tools: [probe.tool],
        hooks: [
          hook(ToolTask, {
            afterTool: (_call, result) => ({
              ...result,
              output: [{ type: "text", text: "FILTERED" }],
              details: { filtered: true, rawBytes: 10 },
            }),
          }),
        ],
      }),
    );
    const first = await openHarness({ provider, registry });
    const root = await first.harness.root(ctx, { agent: { model: provider.model } });
    await answerOnce(root, "run probe");
    await first.harness.close(ctx);
    open.splice(open.indexOf(first.harness), 1);

    const second = await openHarness({ provider, registry });
    const reopened = await second.harness.root(ctx);
    const results = (await entriesOf(reopened)).filter((entry) => entry.kind === "pi.tool-result");
    expect(results).toHaveLength(1);
    const stored = toolResultMessage(results[0]);
    // Observed: details live on the stored ToolResultMessage (`model[0].details`), replacing the
    // tool's own details. `entry.data` holds only `{ diagnostics }` (dist/entries.d.ts:16).
    expect(stored?.details).toEqual({ filtered: true, rawBytes: 10 });
    expect(results[0]?.data).toEqual({ diagnostics: [] });
    expect(stored?.content).toEqual([{ type: "text", text: "FILTERED" }]);
    // The next request carries the replaced output; the provider adapter decides whether details are sent.
    expect(toolResultTexts(provider.requests[1]!)).toEqual(["FILTERED"]);
  });
});

describe("M0.8 beforeTool { block } becomes the tool result", () => {
  it("does not run the tool and shows the block reason to the model", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(callTools(toolCall("probe", {}, "call-1")), answer("ok, not running it"));
    const probe = probeTool("SHOULD NOT RUN");
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "spike",
        tools: [probe.tool],
        hooks: [hook(ToolTask, { beforeTool: () => ({ block: "git push is blocked in builds" }) })],
      }),
    );
    const { harness } = await openHarness({ provider, registry });
    const root = await harness.root(ctx, { agent: { model: provider.model } });
    await answerOnce(root, "run probe");

    expect(probe.executions()).toBe(0);
    const results = (await entriesOf(root)).filter((entry) => entry.kind === "pi.tool-result");
    const stored = toolResultMessage(results[0]);
    expect(stored?.isError).toBe(true);
    expect(results[0]?.data).toEqual({
      // Observed: Durable prefixes the hook's reason with "Tool call blocked: ".
      diagnostics: [
        {
          severity: "error",
          message: "Tool call blocked: git push is blocked in builds",
          code: "blocked",
        },
      ],
    });
    // Observed: the model sees the reason inside Durable's rendered diagnostics block.
    expect(toolResultTexts(provider.requests[1]!)).toEqual([
      "<harness>\n[error] Tool call blocked: git push is blocked in builds\n</harness>",
    ]);
  });
});

type Latch = { promise: Promise<void>; open: () => void };

function latch(): Latch {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A tool that signals when it starts, then waits for the test to release it. */
function gateTool(output: string): { tool: ToolRegistration; started: Latch; release: Latch } {
  const started = latch();
  const release = latch();
  const tool = defineTool({
    name: "gate",
    description: "Wait, then return a fixed string.",
    parameters: NO_ARGS,
    execute: async () => {
      started.open();
      await release.promise;
      return { output: [{ type: "text", text: output }] };
    },
  });
  return { tool, started, release };
}

describe("M0.5 a write submission with ContextEdit replace, committed mid-run", () => {
  it("is placed at the next tool-round boundary and the next request sees the replacement", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(
      callTools(toolCall("probe", {}, "call-1")),
      callTools(toolCall("gate", {}, "call-2")),
      answer("done"),
    );
    const probe = probeTool("RAW-1 ".repeat(50));
    const gate = gateTool("GATE");
    const registry = createRegistry();
    registry.install(defineExtension({ name: "spike", tools: [probe.tool, gate.tool] }));
    const { harness } = await openHarness({ provider, registry });
    const root = await harness.root(ctx, { agent: { model: provider.model } });

    const input = await root.submit({ type: "input", content: "go" }, ctx);
    await gate.started.promise;
    const firstResult = (await entriesOf(root)).find(
      (entry) => toolResultMessage(entry)?.toolCallId === "call-1",
    );
    if (firstResult === undefined) throw new Error("call-1 result missing");

    const placeholder: ToolResultMessage = {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "probe",
      content: [{ type: "text", text: "[masked: probe output, recall #1]" }],
      isError: false,
      timestamp: 0,
    };
    const write = await root.submit(
      {
        type: "write",
        entry: {
          kind: "canopy.mask",
          data: { threshold: 0.3 },
          edits: [{ target: firstResult.id, action: "replace", messages: [placeholder] }],
        },
      },
      ctx,
    );
    // A write with `edits` waits for the next boundary like a steer (README "Busy Conversations").
    expect((await write.status(ctx)).status).toBe("queued");

    gate.release.open();
    const settled = await input.wait(ctx);
    expect(settled.status).toBe("done");
    expect((await write.wait(ctx)).status).toBe("done");

    expect(provider.requests).toHaveLength(3);
    expect(toolResultTexts(provider.requests[1]!)).toEqual(["RAW-1 ".repeat(50)]);
    expect(toolResultTexts(provider.requests[2]!)).toEqual([
      "[masked: probe output, recall #1]",
      "GATE",
    ]);
    // The edit entry sits after the round's results; the raw result stays stored unchanged.
    const kinds = (await entriesOf(root)).map((entry) => entry.kind);
    expect(kinds.slice(kinds.indexOf("canopy.mask") - 2)).toEqual([
      "pi.assistant",
      "pi.tool-result",
      "canopy.mask",
      "pi.assistant",
    ]);
    const raw = await root.commit((tx) => tx.entry(firstResult.id), ctx);
    expect(toolResultMessage(raw)?.content).toEqual([{ type: "text", text: "RAW-1 ".repeat(50) }]);
  });
});

describe("M0.6 beforeCompact { summary } replaces the summarizer", () => {
  it("places the hook's summary with no model call, at the cut keepRecentTokens selects", async () => {
    const provider = createScriptedProvider();
    provider.enqueue(answer("ok-1"), answer("ok-2"), answer("ok-3"));
    const seen: { reason: string; entries: EntryId[]; firstKept: EntryId }[] = [];
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "spike",
        hooks: [
          hook(CompactionTask, {
            beforeCompact: (compaction) => {
              seen.push({
                reason: compaction.reason,
                entries: compaction.entries.map((entry) => entry.id),
                firstKept: compaction.firstKept,
              });
              return { summary: "SPIKE SUMMARY" };
            },
          }),
        ],
      }),
    );
    // Each user message is 400 characters (~100 tokens at Durable's 4 chars/token estimate).
    const { harness } = await openHarness({
      provider,
      registry,
      settings: { compaction: { enabled: false, keepRecentTokens: 150 } },
    });
    const root = await harness.root(ctx, { agent: { model: provider.model } });
    const turn1 = await runInput(root, "a".repeat(400));
    const turn2 = await runInput(root, "b".repeat(400));
    const turn3 = await runInput(root, "c".repeat(400));
    const requestsBefore = provider.requests.length;

    const taskId = await root.compact(undefined, ctx);
    const task = await harness.waitForTask(taskId, ctx);
    expect(task.state.outcome.status).toBe("completed");
    await root.waitForIdle(ctx);

    expect(provider.requests).toHaveLength(requestsBefore);
    // Observed cut: walking back from the tail, turn 3 (~101 tokens) is under 150, adding turn 2's
    // answer is still under, turn 2's user message crosses it, so the first kept entry is turn 2's
    // input. Turn 1 (input and answer) is summarized.
    expect(seen).toEqual([
      { reason: "manual", entries: [turn1.input, turn1.answer], firstKept: turn2.input },
    ]);
    const compaction = (await entriesOf(root)).find((entry) => entry.kind === "pi.compaction");
    expect(compaction?.head).toBe(turn2.input);
    expect(compaction?.data).toEqual({ reason: "manual" });

    const view = await root.context(ctx);
    expect(view.entries.map((entry) => entry.id)).toEqual([
      compaction?.id,
      turn2.input,
      turn2.answer,
      turn3.input,
      turn3.answer,
    ]);
    const summary = view.messages[0];
    expect(summary?.role).toBe("user");
    expect(JSON.stringify(summary)).toContain("SPIKE SUMMARY");
  });
});

const CRASH_CHILD = fileURLToPath(new URL("./testing/crash-child.mjs", import.meta.url));

/** Run crash-child.mjs until its tool starts, then SIGKILL it. Resolves once it has exited. */
async function crashMidToolCall(replay: "safe" | "unsafe"): Promise<void> {
  const child = spawn(process.execPath, [CRASH_CHILD, dbPath, replay], {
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

type Resumed = {
  executions: number;
  settled: string | undefined;
  finalAnswers: number;
  requests: number;
  resultTexts: string[];
  stored: ToolResultMessage | undefined;
  diagnostics: unknown;
};

/** Crash crash-child.mjs mid-tool-call, then reopen the file in this process and resume. */
async function resumeAfterCrash(replay: "safe" | "unsafe"): Promise<Resumed> {
  await crashMidToolCall(replay);

  const provider = createScriptedProvider();
  provider.enqueue(answer("final"));
  let executions = 0;
  const gate = defineTool({
    name: "gate",
    description: "Wait, then return a fixed string.",
    parameters: NO_ARGS,
    replay,
    execute: async () => {
      executions++;
      return { output: [{ type: "text", text: "GATE-RERUN" }] };
    },
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "spike", tools: [gate] }));
  const { harness, storage } = await openHarness({ provider, registry });
  const root = await harness.root(ctx);
  const record = await storage.submissionByRequest(root.id, "crash-1", ctx);
  if (record?.status !== "placed")
    throw new Error(`expected a placed input, got ${record?.status}`);

  harness.resume();
  const settled = await (await harness.submission(record.id, ctx))?.wait(ctx);
  const entries = await entriesOf(root);
  const result = entries.find((entry) => entry.kind === "pi.tool-result");
  return {
    executions,
    settled: settled?.status,
    finalAnswers: entries.filter((entry) => {
      const message = entry.model?.[0];
      return message?.role === "assistant" && message.stopReason === "stop";
    }).length,
    requests: provider.requests.length,
    resultTexts: provider.requests[0] === undefined ? [] : toolResultTexts(provider.requests[0]),
    stored: toolResultMessage(result),
    diagnostics: result?.data,
  };
}

describe("M0.7 crash mid-tool-call (child process SIGKILL), reopen, resume() finishes the run", () => {
  it("reruns a replay-safe tool and answers once", async () => {
    const resumed = await resumeAfterCrash("safe");
    expect(resumed).toMatchObject({
      executions: 1,
      settled: "done",
      finalAnswers: 1,
      requests: 1,
      resultTexts: ["GATE-RERUN"],
    });
  });

  it("gives an unsafe tool an interrupted error result and answers once", async () => {
    const resumed = await resumeAfterCrash("unsafe");
    // Observed: the unsafe tool does not rerun; Durable writes an `interrupted` error result.
    expect(resumed).toMatchObject({
      executions: 0,
      settled: "done",
      finalAnswers: 1,
      requests: 1,
      stored: { isError: true },
    });
    expect(resumed.diagnostics).toMatchObject({ diagnostics: [{ code: "interrupted" }] });
    expect(resumed.resultTexts).toEqual([
      "<harness>\n[error] Tool gate was interrupted and may have partially run\n</harness>",
    ]);
  });
});
