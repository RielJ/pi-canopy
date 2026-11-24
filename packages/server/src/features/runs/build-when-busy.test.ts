/**
 * FR-22a for build threads: steer, queue (follow-up) and interrupt through
 * `POST /threads/:id/messages` with `mode: "build"`, on a real server and Harness with the scripted
 * faux provider and a temp git repository. Mirrors `when-busy.test.ts`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { type Conversation, type EntryRecord, InboxDoc } from "@earendil-works/pi-durable";
import { CreateRootResponseSchema, type WhenBusy } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { BuildQueue } from "@/features/build/queue";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let booted: RunsServer | undefined;
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-build-busy-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await removeDir(dir);
});

function nextRequestId(): string {
  requestCount += 1;
  return `build-busy-req-${requestCount}`;
}

async function setup(): Promise<{
  server: RunsServer;
  threadId: string;
  conversation: Conversation;
}> {
  const server = await bootRunsServer({ dir, provider: provider.provider });
  booted = server;
  const res = await callApi(server, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Busy build",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const threadId = CreateRootResponseSchema.parse(res.json).root.id;
  const thread = server.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await server.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return { server, threadId, conversation };
}

function send(
  server: RunsServer,
  threadId: string,
  text: string,
  { whenBusy, requestId = nextRequestId(), mode = "build" }: SendOptions = {},
) {
  return callApi(server, "POST", `/threads/${threadId}/messages`, {
    requestId,
    text,
    ...(mode === "build" ? { mode } : {}),
    ...(whenBusy === undefined ? {} : { whenBusy }),
  });
}

type SendOptions = {
  readonly whenBusy?: WhenBusy;
  readonly requestId?: string;
  readonly mode?: "build" | "discuss";
};

async function entries(conversation: Conversation): Promise<readonly EntryRecord[]> {
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

function userTexts(list: readonly EntryRecord[]): string[] {
  return list.flatMap((entry) => {
    const message = entry.model?.[0];
    if (entry.kind !== "pi.user" || message?.role !== "user") return [];
    return [typeof message.content === "string" ? message.content : ""];
  });
}

function answers(list: readonly EntryRecord[]): string[] {
  return list.flatMap((entry) => {
    const message = entry.model?.[0];
    if (message?.role !== "assistant" || message.stopReason !== "stop") return [];
    return [message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function requestUserTexts(messages: readonly Message[]): string[] {
  return messages.flatMap((m) =>
    m.role === "user" && typeof m.content === "string" ? [m.content] : [],
  );
}

async function inboxModes(server: RunsServer, conversation: Conversation): Promise<string[]> {
  const inbox = await server.server.harness.snapshot(InboxDoc, conversation.id, ctx);
  return (inbox?.items ?? []).map((item) => item.mode);
}

async function queuedThreads(server: RunsServer): Promise<string[]> {
  const queue = await server.server.harness.snapshot(BuildQueue, ctx);
  return (queue?.items ?? []).map((item) => item.threadId);
}

function buildRequestId(server: RunsServer, threadId: string): string | undefined {
  return server.threads.projection().thread(threadId)?.doc.build?.requestId;
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/** A first build request that waits on `hold`, then reads README.md: a tool round to steer into. */
function heldToolRound(hold: Promise<void>) {
  return async () => {
    await hold;
    return callTools(toolCall("read", { path: "README.md" }, "c-read"));
  };
}

describe("whenBusy for build threads (FR-22a)", { timeout: 20_000 }, () => {
  it("steer joins the running build after its tool round; a retry adds nothing", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(heldToolRound(hold.promise), answer("steered"));

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    const requestId = nextRequestId();
    const steer = await send(server, threadId, "also this", { whenBusy: "steer", requestId });
    expect(steer.status).toBe(202);
    expect(await inboxModes(server, conversation)).toEqual(["steer"]);
    expect(await queuedThreads(server)).toEqual([]);

    hold.open();
    await conversation.waitForIdle(ctx);
    const retry = await send(server, threadId, "also this", { whenBusy: "steer", requestId });
    expect(retry.status).toBe(202);
    await conversation.waitForIdle(ctx);

    expect(provider.requests).toHaveLength(2);
    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start", "also this"]);
    expect(answers(await entries(conversation))).toEqual(["steered"]);
    expect(await queuedThreads(server)).toEqual([]);
  });

  it("a build send without whenBusy to a running build steers", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(heldToolRound(hold.promise), answer("steered"));

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    expect((await send(server, threadId, "no mode")).status).toBe(202);
    expect(await inboxModes(server, conversation)).toEqual(["steer"]);

    hold.open();
    await conversation.waitForIdle(ctx);
    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start", "no mode"]);
  });

  it("followUp queues the next build, which launches when the run ends", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(heldToolRound(hold.promise), answer("first"), answer("second"));

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    const requestId = nextRequestId();
    const later = await send(server, threadId, "later", { whenBusy: "followUp", requestId });
    expect(later.status).toBe(202);
    expect(await queuedThreads(server)).toEqual([threadId]);
    expect(await inboxModes(server, conversation)).toEqual([]);

    hold.open();
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3), { timeout: 10_000 });
    await conversation.waitForIdle(ctx);

    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start"]);
    expect(requestUserTexts(provider.requests[2]!.messages)).toEqual(["start", "later"]);
    expect(answers(await entries(conversation))).toEqual(["first", "second"]);
    expect(buildRequestId(server, threadId)).toBe(requestId);
  });

  it("interrupt aborts the build and launches one new build; a retry adds nothing", async () => {
    const { server, threadId, conversation } = await setup();
    // The scripted step cannot see the abort signal; pi-ai's faux provider checks it once the
    // step resolves. The second step is slow too, so a retried interrupt arrives mid-run.
    provider.enqueue(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return answer("too late");
      },
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return answer("after interrupt");
      },
    );

    expect((await send(server, threadId, "think hard")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    const requestId = nextRequestId();
    const first = await send(server, threadId, "change of plan", {
      whenBusy: "interrupt",
      requestId,
    });
    expect(first.status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    const retry = await send(server, threadId, "change of plan", {
      whenBusy: "interrupt",
      requestId,
    });
    expect(retry.status).toBe(202);
    await conversation.waitForIdle(ctx);

    const list = await entries(conversation);
    expect(userTexts(list)).toEqual(["think hard", "change of plan"]);
    expect(answers(list)).toEqual(["after interrupt"]);
    expect(provider.requests).toHaveLength(2);
    expect(buildRequestId(server, threadId)).toBe(requestId);
  });

  it("a queued build that has not started: interrupt aborts nothing and is refused like a second build", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(async () => {
      await hold.promise;
      return answer("discussed");
    }, answer("built"));

    // A discuss run holds the thread, so the build waits in the queue.
    expect((await send(server, threadId, "talk", { mode: "discuss" })).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    expect((await send(server, threadId, "build it", { whenBusy: "followUp" })).status).toBe(202);
    expect(await queuedThreads(server)).toEqual([threadId]);

    const interrupt = await send(server, threadId, "no, this", { whenBusy: "interrupt" });
    expect(interrupt.status).toBe(409);

    hold.open();
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await conversation.waitForIdle(ctx);
    const list = await entries(conversation);
    expect(userTexts(list)).toEqual(["talk", "build it"]);
    expect(answers(list)).toEqual(["discussed", "built"]);
  });

  it("an idle build thread ignores whenBusy and launches a build", async () => {
    const { server, threadId, conversation } = await setup();
    provider.enqueue(answer("one"), answer("two"));

    expect((await send(server, threadId, "steer idle", { whenBusy: "steer" })).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    await conversation.waitForIdle(ctx);
    const requestId = nextRequestId();
    const second = await send(server, threadId, "interrupt idle", {
      whenBusy: "interrupt",
      requestId,
    });
    expect(second.status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await conversation.waitForIdle(ctx);

    expect(answers(await entries(conversation))).toEqual(["one", "two"]);
    expect(buildRequestId(server, threadId)).toBe(requestId);
  });
});
