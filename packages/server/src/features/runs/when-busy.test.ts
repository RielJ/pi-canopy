/**
 * FR-22a: steer, queue (follow-up) and interrupt through `POST /threads/:id/messages`, on a real
 * server and Harness with the scripted faux provider.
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
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let booted: RunsServer | undefined;
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-when-busy-");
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
  return `busy-req-${requestCount}`;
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
    title: "Busy root",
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
  whenBusy?: WhenBusy,
  requestId = nextRequestId(),
) {
  return callApi(server, "POST", `/threads/${threadId}/messages`, {
    requestId,
    text,
    ...(whenBusy === undefined ? {} : { whenBusy }),
  });
}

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

/** User message texts in one request. */
function requestUserTexts(messages: readonly Message[]): string[] {
  return messages.flatMap((m) =>
    m.role === "user" && typeof m.content === "string" ? [m.content] : [],
  );
}

async function inboxModes(server: RunsServer, conversation: Conversation): Promise<string[]> {
  const inbox = await server.server.harness.snapshot(InboxDoc, conversation.id, ctx);
  return (inbox?.items ?? []).map((item) => item.mode);
}

/** A promise and the function that resolves it. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe("whenBusy (FR-22a)", () => {
  it("steer joins the running run after its tool round", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(async () => {
      await hold.promise;
      return callTools(toolCall("read", { path: "README.md" }, "c-read"));
    }, answer("steered"));

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect((await send(server, threadId, "also this", "steer")).status).toBe(202);
    expect(await inboxModes(server, conversation)).toEqual(["steer"]);

    hold.open();
    await conversation.waitForIdle(ctx);

    expect(provider.requests).toHaveLength(2);
    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start", "also this"]);
    expect(answers(await entries(conversation))).toEqual(["steered"]);
    expect(await inboxModes(server, conversation)).toEqual([]);
  });

  it("a send without whenBusy to a busy thread steers", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(async () => {
      await hold.promise;
      return callTools(toolCall("read", { path: "README.md" }, "c-read"));
    }, answer("steered"));

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect((await send(server, threadId, "no mode")).status).toBe(202);
    expect(await inboxModes(server, conversation)).toEqual(["steer"]);

    hold.open();
    await conversation.waitForIdle(ctx);

    expect(provider.requests).toHaveLength(2);
    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start", "no mode"]);
    expect(answers(await entries(conversation))).toEqual(["steered"]);
  });

  it("followUp waits for the run to end and starts the next one", async () => {
    const { server, threadId, conversation } = await setup();
    const hold = gate();
    provider.enqueue(
      async () => {
        await hold.promise;
        return callTools(toolCall("read", { path: "README.md" }, "c-read"));
      },
      answer("first"),
      answer("second"),
    );

    expect((await send(server, threadId, "start")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    expect((await send(server, threadId, "later", "followUp")).status).toBe(202);
    expect(await inboxModes(server, conversation)).toEqual(["followUp"]);

    hold.open();
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3));
    await conversation.waitForIdle(ctx);

    expect(requestUserTexts(provider.requests[1]!.messages)).toEqual(["start"]);
    expect(requestUserTexts(provider.requests[2]!.messages)).toEqual(["start", "later"]);
    expect(answers(await entries(conversation))).toEqual(["first", "second"]);
  });

  it("interrupt aborts the run and starts one new run; a retry adds nothing", async () => {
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
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    const requestId = nextRequestId();
    const first = await send(server, threadId, "change of plan", "interrupt", requestId);
    expect(first.status).toBe(202);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    const retry = await send(server, threadId, "change of plan", "interrupt", requestId);
    expect(retry.status).toBe(202);
    await conversation.waitForIdle(ctx);

    const list = await entries(conversation);
    expect(userTexts(list)).toEqual(["think hard", "change of plan"]);
    expect(answers(list)).toEqual(["after interrupt"]);
    expect(provider.requests).toHaveLength(2);
  });

  it("an idle thread ignores whenBusy and starts a run", async () => {
    const { server, threadId, conversation } = await setup();
    provider.enqueue(answer("one"), answer("two"));

    expect((await send(server, threadId, "steer idle", "steer")).status).toBe(202);
    await conversation.waitForIdle(ctx);
    expect((await send(server, threadId, "interrupt idle", "interrupt")).status).toBe(202);
    await conversation.waitForIdle(ctx);

    expect(answers(await entries(conversation))).toEqual(["one", "two"]);
  });
});
