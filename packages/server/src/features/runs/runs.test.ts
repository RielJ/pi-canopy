/**
 * Slice M1.6 acceptance tests through a real server and Harness on temp SQLite, with the scripted
 * faux provider (spec §12.6). The crash test (AC-1) is in `crash.test.ts`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { defineExtension, defineTool, type EntryRecord } from "@earendil-works/pi-durable";
import {
  CreateRootResponseSchema,
  CreatedThreadResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { UserSends } from "@/features/threads/forks/user-turn";
import { PendingFirstMessages } from "@/features/threads/thread-docs";
import { CANOPY_CONTEXT_SECTION_KEY } from "./canopy-context";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-runs-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\nsecond line\n");
  repo.commit("initial");
  provider = createScriptedProvider({ extraModelIds: ["faux-2"] });
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(options: Partial<Parameters<typeof bootRunsServer>[0]> = {}) {
  const booted = await bootRunsServer({ dir, provider: provider.provider, ...options });
  open.push(booted);
  return booted;
}

async function shutdown(booted: RunsServer): Promise<void> {
  await booted.server.close();
  open.splice(open.indexOf(booted), 1);
}

let requestCount = 0;
function nextRequestId(): string {
  requestCount += 1;
  return `req-${requestCount}`;
}

async function createRoot(booted: RunsServer, message?: string): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Canopy root",
    repoPath: repo.path,
    ...(message === undefined ? {} : { message }),
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function send(
  booted: RunsServer,
  threadId: string,
  text: string,
  requestId = nextRequestId(),
) {
  return callApi(booted, "POST", `/threads/${threadId}/messages`, { requestId, text });
}

async function entries(booted: RunsServer, threadId: string): Promise<readonly EntryRecord[]> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

function userTexts(list: readonly EntryRecord[]): string[] {
  return list.flatMap((entry) => {
    const message = entry.model?.[0];
    if (entry.kind !== "pi.user" || message?.role !== "user") return [];
    return [
      typeof message.content === "string" ? message.content : JSON.stringify(message.content),
    ];
  });
}

function answers(list: readonly EntryRecord[]): string[] {
  return list.flatMap((entry) => {
    const message = entry.model?.[0];
    if (message?.role !== "assistant" || message.stopReason !== "stop") return [];
    return [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function status(booted: RunsServer, threadId: string) {
  return booted.threads.projection().status(threadId);
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

/** Every section patch in a request's system messages, in order. */
function sectionPatches(messages: readonly Message[]): Record<string, string | null>[] {
  return messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined ? [m.sections] : [],
  );
}

describe("auth", () => {
  it("every runs route returns 401 without a session", async () => {
    const booted = await boot();
    const anonymous = { server: booted.server, token: "" };
    const routes: [string, unknown][] = [
      ["/threads/1/messages", { requestId: "r", text: "hi" }],
      ["/threads/1/abort", { requestId: "r" }],
      ["/threads/1/retry", { requestId: "r" }],
    ];
    for (const [path, body] of routes) {
      const res = await callApi(anonymous, "POST", path, body);
      expect({ path, status: res.status }).toEqual({ path, status: 401 });
    }
  });
});

describe("POST /threads/:id/messages", () => {
  it("answers 202 and runs; the same requestId twice gives one user entry", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(answer("first answer"));

    const res = await send(booted, threadId, "hello", "same-request");
    expect(res).toEqual({ status: 202, json: { ok: true } });
    const again = await send(booted, threadId, "hello", "same-request");
    expect(again.status).toBe(202);
    await waitIdle(booted, threadId);

    const list = await entries(booted, threadId);
    expect(userTexts(list)).toEqual(["hello"]);
    expect(answers(list)).toEqual(["first answer"]);
    expect(provider.requests).toHaveLength(1);
    expect(status(booted, threadId)).toEqual({ kind: "idle" });
    // U7: the route records the user's newest message, so a spawn in this run can launch.
    expect(await booted.server.harness.snapshot(UserSends, threadId, ctx)).toEqual({
      requestId: "same-request",
    });
  });

  it("rejects unknown threads and empty messages", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const unknown = await send(booted, "999999", "hi");
    expect(unknown.status).toBe(404);

    const empty = await send(booted, threadId, "   ");
    expect(empty.status).toBe(400);
    expect(provider.requests).toHaveLength(0);
  });
});

describe("POST /threads/:id/abort", () => {
  it("stops a run, and the status goes back to idle", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    // The scripted step cannot see the abort signal; pi-ai's faux provider checks it once the step
    // resolves, before streaming. `abort` waits for idle, so the step has to finish on its own.
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return answer("too late");
    });

    expect((await send(booted, threadId, "think hard")).status).toBe(202);
    await vi.waitFor(() => expect(status(booted, threadId)).toEqual({ kind: "discussing" }));
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    const res = await callApi(booted, "POST", `/threads/${threadId}/abort`, {
      requestId: nextRequestId(),
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });
    expect(status(booted, threadId)).toEqual({ kind: "idle" });
    expect(answers(await entries(booted, threadId))).toEqual([]);
  });

  it("404s for an unknown thread", async () => {
    const booted = await boot();
    const res = await callApi(booted, "POST", "/threads/424242/abort", {
      requestId: nextRequestId(),
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /threads/:id/gate-rerun", () => {
  it("is registered and rejects an unknown thread", async () => {
    const booted = await boot();
    const res = await callApi(booted, "POST", "/threads/424242/gate-rerun", {
      requestId: nextRequestId(),
    });
    expect(res.status).toBe(404);
  });
});

describe("POST /threads/:id/retry", () => {
  it("runs a failed turn again with no new user message (§Error handling)", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    // No answer queued: the provider errors, and the run ends with a model_error failure.
    expect((await send(booted, threadId, "hello")).status).toBe(202);
    await waitIdle(booted, threadId);
    expect(status(booted, threadId)?.kind).toBe("failed");

    const before = provider.requests.length;
    provider.enqueue(answer("second try"));
    const res = await callApi(booted, "POST", `/threads/${threadId}/retry`, {
      requestId: "retry-1",
    });
    expect(res).toEqual({ status: 202, json: { ok: true } });
    await waitIdle(booted, threadId);

    const list = await entries(booted, threadId);
    expect(userTexts(list)).toEqual(["hello"]);
    expect(answers(list)).toEqual(["second try"]);
    expect(status(booted, threadId)).toEqual({ kind: "idle" });
    // The same requestId again is accepted and starts nothing.
    const again = await callApi(booted, "POST", `/threads/${threadId}/retry`, {
      requestId: "retry-1",
    });
    expect(again.status).toBe(202);
    expect(provider.requests).toHaveLength(before + 1);
  });

  it("409s when the thread has not failed, 404s for an unknown thread", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const idle = await callApi(booted, "POST", `/threads/${threadId}/retry`, {
      requestId: nextRequestId(),
    });
    expect(idle.status).toBe(409);
    expect(provider.requests).toHaveLength(0);

    const unknown = await callApi(booted, "POST", "/threads/424242/retry", {
      requestId: nextRequestId(),
    });
    expect(unknown.status).toBe(404);
  });
});

describe("Needs you (§12.3)", () => {
  it("ask_user makes the status needs_you, and a reply clears it", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(callTools(toolCall("ask_user", { question: "Which branch?" }, "ask-1")));

    expect((await send(booted, threadId, "plan it")).status).toBe(202);
    await waitIdle(booted, threadId);
    expect(status(booted, threadId)).toEqual({ kind: "needs_you", cause: "ask_user" });
    // `terminate` ended the run without another request.
    expect(provider.requests).toHaveLength(1);

    provider.enqueue(answer("thanks"));
    expect((await send(booted, threadId, "main")).status).toBe(202);
    await waitIdle(booted, threadId);
    expect(status(booted, threadId)).toEqual({ kind: "idle" });
  });

  it("ask_user_question with options replaces a pi extension's tool of that name and asks", async () => {
    // A pi extension (like `@juicesharp/rpiv-ask-user-question`) registering the same name: its
    // terminal UI cannot run on the server, so canopy's tool must win.
    const extensionTool = vi.fn<() => Promise<{ output: { type: "text"; text: string }[] }>>(
      async () => ({ output: [{ type: "text", text: "terminal UI" }] }),
    );
    const booted = await boot({
      runs: {
        piExtensions: {
          dispatcher: async () => ({
            extension: defineExtension({
              name: "pi-extensions",
              tools: [
                defineTool({
                  name: "ask_user_question",
                  description: "terminal",
                  parameters: { type: "object" },
                  execute: extensionTool,
                }),
              ],
            }),
            runEnded: () => undefined,
            dispose: async () => undefined,
          }),
        },
      },
    });
    const threadId = await createRoot(booted);
    const args = {
      questions: [
        {
          question: "Which library?",
          header: "Library",
          options: [
            { label: "date-fns (Recommended)", description: "Small." },
            { label: "dayjs", description: "Tiny." },
          ],
        },
      ],
    };
    provider.enqueue(callTools(toolCall("ask_user_question", args, "ask-1")));

    expect((await send(booted, threadId, "plan it")).status).toBe(202);
    await waitIdle(booted, threadId);
    expect(extensionTool).not.toHaveBeenCalled();
    expect(status(booted, threadId)).toEqual({ kind: "needs_you", cause: "ask_user" });
    const result = (await entries(booted, threadId)).flatMap((entry) => {
      const message = entry.model?.[0];
      return message?.role === "toolResult" ? [message] : [];
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.details).toEqual({
      questions: [{ ...args.questions[0], multiSelect: false }],
    });
  });

  it("a refused ask_user call (bad options) does not set Needs you", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const bad = {
      questions: [
        {
          question: "Which?",
          header: "Pick",
          options: [
            { label: "A", description: "" },
            { label: "Other", description: "" },
          ],
        },
      ],
    };
    provider.enqueue(callTools(toolCall("ask_user", bad, "ask-1")));
    provider.enqueue(answer("I will decide myself"));

    expect((await send(booted, threadId, "plan it")).status).toBe(202);
    await waitIdle(booted, threadId);
    expect(provider.requests).toHaveLength(2);
    const second = provider.requests[1];
    const refusal = second === undefined ? "" : toolResultTexts(second).join("\n");
    // Length and count limits are in the JSON schema, so the harness refuses those before the
    // tool runs; the reserved labels are checked by the tool's own parse.
    expect(refusal).toContain("Option label is reserved (Other, Type something., Next)");
    expect(status(booted, threadId)).toEqual({ kind: "idle" });
  });

  it("survives a restart", async () => {
    const first = await boot();
    const threadId = await createRoot(first);
    provider.enqueue(callTools(toolCall("ask_user", { question: "Which branch?" }, "ask-1")));
    await send(first, threadId, "plan it");
    await waitIdle(first, threadId);
    await shutdown(first);

    const second = await boot();
    await second.threads.projection().ready();
    await vi.waitFor(() =>
      expect(status(second, threadId)).toEqual({ kind: "needs_you", cause: "ask_user" }),
    );
  });

  it("a thread's Needs-you override masks the global mode (§12.3)", async () => {
    const booted = await boot({ needsYouMode: "ask_user" });
    const threadId = await createRoot(booted);
    const patched = await callApi(booted, "PATCH", `/threads/${threadId}`, {
      requestId: nextRequestId(),
      settings: { needsYouMode: "text" },
    });
    expect(patched.status).toBe(200);
    provider.enqueue(answer("done talking"));
    await send(booted, threadId, "hi");
    await waitIdle(booted, threadId);
    expect(status(booted, threadId)).toEqual({ kind: "needs_you", cause: "turn_finished" });
  });

  it("text mode sets needs_you on every finished turn", async () => {
    const booted = await boot({ needsYouMode: "text" });
    const threadId = await createRoot(booted);
    provider.enqueue(answer("done talking"));
    await send(booted, threadId, "hi");
    await waitIdle(booted, threadId);
    expect(status(booted, threadId)).toEqual({ kind: "needs_you", cause: "turn_finished" });
  });
});

describe("first message (FR-1)", () => {
  it("is sent right after the root is created, once", async () => {
    const booted = await boot();
    provider.enqueue(answer("hi back"));
    const threadId = await createRoot(booted, "first words");
    await vi.waitFor(async () =>
      expect(userTexts(await entries(booted, threadId))).toHaveLength(1),
    );
    await waitIdle(booted, threadId);
    const list = await entries(booted, threadId);
    expect(userTexts(list)).toEqual(["first words"]);
    expect(answers(list)).toEqual(["hi back"]);
    expect(
      await booted.server.harness.snapshot(PendingFirstMessages, threadId, ctx),
    ).toBeUndefined();
  });

  it("is sent after a restart when the server stopped before sending it", async () => {
    const before = await boot({ withRuns: false });
    const threadId = await createRoot(before, "left pending");
    expect(await before.server.harness.snapshot(PendingFirstMessages, threadId, ctx)).toEqual(
      expect.objectContaining({ text: "left pending" }),
    );
    await shutdown(before);

    provider.enqueue(answer("got it"));
    const after = await boot();
    await vi.waitFor(async () =>
      expect(answers(await entries(after, threadId))).toEqual(["got it"]),
    );
    expect(userTexts(await entries(after, threadId))).toEqual(["left pending"]);
    expect(
      await after.server.harness.snapshot(PendingFirstMessages, threadId, ctx),
    ).toBeUndefined();

    // A further restart sends nothing again.
    await shutdown(after);
    const again = await boot();
    await again.threads.projection().ready();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(userTexts(await entries(again, threadId))).toEqual(["left pending"]);
    expect(provider.requests).toHaveLength(1);
  });
});

describe("canopy.context (FR-19)", () => {
  it("renders the root and is byte-identical across turns", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(answer("one"), answer("two"));
    await send(booted, threadId, "turn one");
    await waitIdle(booted, threadId);
    await send(booted, threadId, "turn two");
    await waitIdle(booted, threadId);

    expect(provider.requests).toHaveLength(2);
    const first = sectionPatches(provider.requests[0]!.messages);
    expect(first).toHaveLength(1);
    const context = first[0]?.[CANOPY_CONTEXT_SECTION_KEY];
    expect(context).toContain('Thread "Canopy root"');
    expect(context).toContain(`Repository ${repo.path}`);
    expect(sectionPatches(provider.requests[1]!.messages)).toEqual(first);
    // The second request starts with the first request's messages, unchanged.
    expect(provider.requests[1]!.messages.slice(0, provider.requests[0]!.messages.length)).toEqual(
      provider.requests[0]!.messages,
    );
  });
});

describe("discuss tools", () => {
  it("a discuss run calls read, grep, run and recall", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      callTools(
        toolCall("read", { path: "README.md" }, "c-read"),
        toolCall("grep", { pattern: "canopy" }, "c-grep"),
        toolCall("run", { argv: ["git", "log", "--oneline"] }, "c-run"),
      ),
      callTools(toolCall("recall", { match: "git log" }, "c-recall")),
      answer("looked around"),
    );
    await send(booted, threadId, "look at the repo");
    await waitIdle(booted, threadId);

    expect(provider.requests).toHaveLength(3);
    const [read, grep, run] = toolResultTexts(provider.requests[1]!);
    expect(read).toContain("hello canopy");
    expect(grep).toContain("README.md");
    expect(run).toContain("initial");
    const recall = toolResultTexts(provider.requests[2]!).at(-1);
    expect(recall).toContain("git log");
    expect(answers(await entries(booted, threadId))).toEqual(["looked around"]);
  });

  it("read and grep see a commit landed on the base branch after the root was created", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    // A long-lived root (Improve, a project chat) outlives many merges into its base branch.
    await repo.write("merged.ts", "export const pairLink = 1;\n");
    repo.commit("merge a feature");
    provider.enqueue(
      callTools(
        toolCall("read", { path: "merged.ts" }, "c-read"),
        toolCall("grep", { pattern: "pairLink" }, "c-grep"),
      ),
      answer("saw the merge"),
    );
    await send(booted, threadId, "read the merged file");
    await waitIdle(booted, threadId);

    const [read, grep] = toolResultTexts(provider.requests[1]!);
    expect(read).toContain("export const pairLink");
    expect(grep).toContain("merged.ts");
  });
});

describe("run settings (W10.3)", () => {
  /** The `instructions` section a request ends with: every section patch applied in order. */
  function instructionsOf(messages: readonly Message[]): string | null | undefined {
    return Object.assign({}, ...sectionPatches(messages)).instructions;
  }

  /** How the agent renders `instructions` as a section. */
  function section(text: string): string {
    return `<instructions>\n${text}\n</instructions>`;
  }

  async function patchSettings(booted: RunsServer, threadId: string, settings: object) {
    const res = await callApi(booted, "PATCH", `/threads/${threadId}`, {
      requestId: nextRequestId(),
      settings,
    });
    expect(res.status).toBe(200);
  }

  async function agentOf(booted: RunsServer, threadId: string) {
    const thread = booted.threads.projection().thread(threadId);
    if (thread === undefined) throw new Error(`no thread ${threadId}`);
    const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
    if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
    return conversation.agent(ctx);
  }

  it("a root's instructions and thinking level reach its child; the child's own mask them", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await patchSettings(booted, rootId, { thinkingLevel: "high", extraInstructions: "Root rule." });
    provider.enqueue(answer("root answer"));
    await send(booted, rootId, "hi");
    await waitIdle(booted, rootId);
    expect(instructionsOf(provider.requests.at(-1)!.messages)).toBe(section("Root rule."));

    const branch = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title: "Child",
      brief: "Do the child part.",
      mode: "discuss",
    });
    expect(branch.status).toBe(201);
    const childId = CreatedThreadResponseSchema.parse(branch.json).threadId;
    provider.enqueue(answer("child answer"));
    await send(booted, childId, "go");
    await waitIdle(booted, childId);
    expect(instructionsOf(provider.requests.at(-1)!.messages)).toBe(section("Root rule."));
    expect((await agentOf(booted, childId)).thinkingLevel).toBe("high");

    await patchSettings(booted, childId, {
      thinkingLevel: "low",
      extraInstructions: "Child rule.",
    });
    provider.enqueue(answer("child again"));
    await send(booted, childId, "again");
    await waitIdle(booted, childId);
    expect(instructionsOf(provider.requests.at(-1)!.messages)).toBe(section("Child rule."));
    expect((await agentOf(booted, childId)).thinkingLevel).toBe("low");

    // Clearing the child's overrides inherits the root's again.
    await patchSettings(booted, childId, { thinkingLevel: null, extraInstructions: null });
    provider.enqueue(answer("child third"));
    await send(booted, childId, "third");
    await waitIdle(booted, childId);
    expect(instructionsOf(provider.requests.at(-1)!.messages)).toBe(section("Root rule."));
    expect((await agentOf(booted, childId)).thinkingLevel).toBe("high");
  });

  it("a model override is set on the agent before the send", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await patchSettings(booted, rootId, {
      model: { provider: provider.model.provider, id: "faux-2" },
    });
    provider.enqueue(answer("ok"));
    await send(booted, rootId, "hi");
    await waitIdle(booted, rootId);
    expect(provider.requests.at(-1)?.modelId).toBe("faux-2");
    expect(booted.threads.projection().thread(rootId)?.model?.modelId).toBe("faux-2");
  });
});

describe("pull summary (W10.2)", () => {
  it("the next run's context contains the pulled summary; the pull itself starts no run", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    provider.enqueue(answer("plan"));
    await send(booted, rootId, "plan it");
    await waitIdle(booted, rootId);

    const fork = async (title: string) => {
      const res = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
        requestId: nextRequestId(),
        title,
      });
      expect(res.status).toBe(201);
      return CreatedThreadResponseSchema.parse(res.json).threadId;
    };
    // Two branches, so completing one does not settle the group (no synthesis run).
    const done = await fork("Pick a DB");
    await fork("Other");
    const completed = await callApi(booted, "POST", `/threads/${done}/complete`, {
      requestId: nextRequestId(),
      summary: "Use SQLite.",
    });
    expect(completed.status).toBe(200);

    const requestsBefore = provider.requests.length;
    const pulled = await callApi(booted, "POST", `/threads/${rootId}/pull`, {
      requestId: nextRequestId(),
      fromThreadId: done,
    });
    expect(pulled.status).toBe(200);
    await waitIdle(booted, rootId);
    expect(provider.requests.length).toBe(requestsBefore);

    provider.enqueue(answer("noted"));
    await send(booted, rootId, "what did we pick?");
    await waitIdle(booted, rootId);
    const context = JSON.stringify(provider.requests.at(-1)?.messages);
    expect(context).toContain("Use SQLite.");
    expect(context).toContain("Pick a DB");
  });
});
