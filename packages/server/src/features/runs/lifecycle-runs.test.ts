/**
 * Branch lifecycle with runs (spec W6, FR-16, FR-22): the completion turn and `write_summary`, and
 * Drop aborting a running branch. Real server and Harness on temp SQLite with the scripted faux
 * provider. The lifecycle rules without a model are in `features/threads/lifecycle.test.ts`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryRecord } from "@earendil-works/pi-durable";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { WRITE_SUMMARY_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { forkGroupViews } from "@/features/threads/forks/fork-views";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-lifecycle-runs-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<RunsServer> {
  const booted = await bootRunsServer({ dir, provider: provider.provider });
  open.push(booted);
  return booted;
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `req-${requests}`;
}

async function conversationOf(booted: RunsServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

async function offeredTools(booted: RunsServer, threadId: string): Promise<string[]> {
  const agent = await (await conversationOf(booted, threadId)).agent(ctx);
  return agent.tools.map((tool) => tool.name);
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

async function entries(booted: RunsServer, threadId: string): Promise<readonly EntryRecord[]> {
  const conversation = await conversationOf(booted, threadId);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

function textOf(entry: EntryRecord): string {
  const message = entry.model?.[0];
  if (message === undefined || message.role === "toolResult") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

function finalAnswers(list: readonly EntryRecord[]): string[] {
  return list.flatMap((entry) => {
    const message = entry.model?.[0];
    return message?.role === "assistant" && message.stopReason === "stop" ? [textOf(entry)] : [];
  });
}

/** A root that answered its first message, with forks `titles` at that answer. */
async function rootWithForks(booted: RunsServer, titles: readonly string[]) {
  provider.enqueue(answer("root answer"));
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title: "Root",
    repoPath: repo.path,
    message: "start",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
  await waitIdle(booted, rootId);
  const branchIds: string[] = [];
  for (const title of titles) {
    const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: rid(),
      title,
    });
    expect(fork.status).toBe(201);
    branchIds.push(CreatedThreadResponseSchema.parse(fork.json).threadId);
  }
  return { rootId, branchIds };
}

describe("completion turn (W6.1, FR-16)", () => {
  it("offers write_summary only during the turn; the call makes the branch Done and settles the group", async () => {
    const booted = await boot();
    const { rootId, branchIds } = await rootWithForks(booted, ["A"]);
    const branchId = branchIds[0] ?? "";
    expect(await offeredTools(booted, branchId)).not.toContain(WRITE_SUMMARY_TOOL_NAME);

    let duringTurn: string[] = [];
    provider.enqueue(async () => {
      duringTurn = await offeredTools(booted, branchId);
      return callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Picked option A." }));
    });
    // The parent's synthesis turn.
    provider.enqueue(answer("synthesized"));

    const res = await callApi(booted, "POST", `/threads/${branchId}/complete`, {
      requestId: "complete-1",
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });

    const projection = booted.threads.projection();
    await vi.waitFor(() =>
      expect(projection.thread(branchId)?.doc).toMatchObject({
        lifecycle: "completed",
        summary: "Picked option A.",
      }),
    );
    expect(duringTurn).toContain(WRITE_SUMMARY_TOOL_NAME);
    // The parent's synthesis request runs on the parent after the branch's commit, so a loaded
    // machine can get here first: wait for it, then for both conversations to settle.
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    await waitIdle(booted, branchId);
    await waitIdle(booted, rootId);
    // `control.terminate` ended the run: one request for the completion turn, no answer after it.
    expect(provider.requests).toHaveLength(3);
    expect(await offeredTools(booted, branchId)).not.toContain(WRITE_SUMMARY_TOOL_NAME);

    await vi.waitFor(async () =>
      expect(finalAnswers(await entries(booted, rootId))).toEqual(["root answer", "synthesized"]),
    );
    const synthesis = (await entries(booted, rootId))
      .map(textOf)
      .filter((text) => text.startsWith("[Fork settled]"));
    expect(synthesis).toHaveLength(1);
    expect(synthesis[0]).toContain("### A: done\n\nPicked option A.");
    expect(projection.status(branchId)).toEqual({ kind: "done" });
  });
});

describe("Drop (W6.2, FR-22)", () => {
  it("aborts the branch's running run", async () => {
    const booted = await boot();
    const { branchIds } = await rootWithForks(booted, ["A", "B"]);
    const branchId = branchIds[0] ?? "";
    // The scripted step cannot see the abort signal; pi-ai's faux provider checks it once the step
    // resolves, before streaming (as in runs.test.ts "POST /threads/:id/abort").
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return answer("too late");
    });
    const sent = await callApi(booted, "POST", `/threads/${branchId}/messages`, {
      requestId: rid(),
      text: "think hard",
    });
    expect(sent.status).toBe(202);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.status(branchId)).toEqual({ kind: "discussing" }));

    const res = await callApi(booted, "POST", `/threads/${branchId}/drop`, {
      requestId: rid(),
      reason: "not needed",
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });
    expect(projection.thread(branchId)?.doc).toMatchObject({
      lifecycle: "dropped",
      dropReason: "not needed",
    });
    expect(projection.status(branchId)).toEqual({ kind: "dropped" });
    // Without the abort the delayed step would land "too late" once the run finishes.
    await waitIdle(booted, branchId);
    expect(finalAnswers(await entries(booted, branchId))).toEqual(["root answer"]);
  });
});

/** The `completion` of `branchId` in its parent's `thread.forks` rows. */
function branchCompletion(booted: RunsServer, rootId: string, branchId: string) {
  return forkGroupViews(booted.threads.projection(), rootId)
    .flatMap((group) => group.branches)
    .find((branch) => branch.id === branchId)?.completion;
}

async function listedCompletion(booted: RunsServer, threadId: string) {
  const res = await callApi(booted, "GET", "/threads");
  return ListThreadsResponseSchema.parse(res.json).threads.find((item) => item.id === threadId)
    ?.completion;
}

async function synthesisInputs(booted: RunsServer, rootId: string): Promise<string[]> {
  return (await entries(booted, rootId))
    .map(textOf)
    .filter((text) => text.startsWith("[Fork settled]"));
}

const NO_SUMMARY = "The completion turn ended without calling write_summary.";

describe("failed completion (§12.3: a failed summary offers Retry)", () => {
  /** A branch whose completion turn answered in text and never called `write_summary`. */
  async function failedBranch(booted: RunsServer) {
    const { rootId, branchIds } = await rootWithForks(booted, ["A"]);
    const branchId = branchIds[0] ?? "";
    provider.enqueue(answer("I forgot the tool."));
    const res = await callApi(booted, "POST", `/threads/${branchId}/complete`, {
      requestId: "complete-1",
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });
    const projection = booted.threads.projection();
    await vi.waitFor(() =>
      expect(projection.status(branchId)).toEqual({ kind: "failed", reason: NO_SUMMARY }),
    );
    return { rootId, branchId };
  }

  it("a turn without write_summary fails the completion instead of going back to Idle", async () => {
    const booted = await boot();
    const { rootId, branchId } = await failedBranch(booted);
    await waitIdle(booted, branchId);
    const projection = booted.threads.projection();
    expect(projection.thread(branchId)?.doc.lifecycle).toBe("active");
    expect(branchCompletion(booted, rootId, branchId)).toEqual({
      state: "failed",
      error: NO_SUMMARY,
    });
    expect(await listedCompletion(booted, branchId)).toEqual({
      state: "failed",
      error: NO_SUMMARY,
    });
    // The failed turn is over: write_summary is no longer offered, and Complete stays enabled.
    expect(await offeredTools(booted, branchId)).not.toContain(WRITE_SUMMARY_TOOL_NAME);
    expect(
      forkGroupViews(projection, rootId)[0]?.branches.find((branch) => branch.id === branchId)
        ?.canComplete,
    ).toBe(true);
    // The same request again is a replay: it changes nothing and starts no turn.
    const replay = await callApi(booted, "POST", `/threads/${branchId}/complete`, {
      requestId: "complete-1",
    });
    expect(replay.status).toBe(200);
    expect(provider.requests).toHaveLength(2);
    expect(projection.status(branchId)).toEqual({ kind: "failed", reason: NO_SUMMARY });
  });

  it("Retry (a new request) clears the failure and completes; the parent gets one synthesis (AC-4)", async () => {
    const booted = await boot();
    const { rootId, branchId } = await failedBranch(booted);
    await waitIdle(booted, branchId);
    provider.enqueue(callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Second try." })));
    provider.enqueue(answer("synthesized"));
    const retry = await callApi(booted, "POST", `/threads/${branchId}/complete`, {
      requestId: "complete-2",
    });
    expect(retry).toEqual({ status: 200, json: { ok: true } });
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.status(branchId)).toEqual({ kind: "done" }));
    expect(branchCompletion(booted, rootId, branchId)).toBeUndefined();
    expect(await listedCompletion(booted, branchId)).toBeUndefined();
    await vi.waitFor(() => expect(provider.requests).toHaveLength(4));
    await waitIdle(booted, branchId);
    await waitIdle(booted, rootId);
    const synthesis = await synthesisInputs(booted, rootId);
    expect(synthesis).toHaveLength(1);
    expect(synthesis[0]).toContain("### A: done\n\nSecond try.");
  });

  it("keeps the failure across a restart", async () => {
    const first = await boot();
    const { rootId, branchId } = await failedBranch(first);
    await waitIdle(first, branchId);
    await first.server.close();
    open.splice(open.indexOf(first), 1);

    const second = await boot();
    await second.threads.projection().ready();
    await vi.waitFor(() =>
      expect(second.threads.projection().status(branchId)).toEqual({
        kind: "failed",
        reason: NO_SUMMARY,
      }),
    );
    expect(branchCompletion(second, rootId, branchId)).toEqual({
      state: "failed",
      error: NO_SUMMARY,
    });
  });

  it("an aborted completion turn fails with the abort as its error", async () => {
    const booted = await boot();
    const { branchIds } = await rootWithForks(booted, ["A"]);
    const branchId = branchIds[0] ?? "";
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "too late" }));
    });
    await callApi(booted, "POST", `/threads/${branchId}/complete`, { requestId: rid() });
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.status(branchId)).toEqual({ kind: "completing" }));
    const aborted = await callApi(booted, "POST", `/threads/${branchId}/abort`, {
      requestId: rid(),
    });
    expect(aborted.status).toBe(200);
    await waitIdle(booted, branchId);
    await vi.waitFor(() => expect(projection.status(branchId)?.kind).toBe("failed"));
    expect(projection.thread(branchId)?.doc.lifecycle).toBe("active");
  });
});
