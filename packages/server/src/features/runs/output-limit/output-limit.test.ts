/**
 * A reply cut off at the output limit is retried: the run continues with a notice, and the retry's
 * request carries the cut-off reply without its thinking and half-written tool call. Real server
 * and Harness on temp SQLite with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxThinking } from "@earendil-works/pi-ai/providers/faux";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { isOutputLimitNotice } from "@pi-canopy/shared/threads/output-limit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
  text,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "../testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "../tools/testing/temp-repo";
import { condenseCutOff, cutOffNotice, OUTPUT_LIMIT_RETRIES } from "./output-limit";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-output-limit-");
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

/** A reply that stopped at the output limit while writing a `propose_threads` call. */
function cutToolReply(): AssistantMessage {
  return fauxAssistantMessage(
    [
      fauxThinking("long plan ".repeat(50)),
      text("Proposing the wave."),
      toolCall("propose_threads", { threads: [{ title: "01", brief: "half writ" }] }, "cut-1"),
    ],
    { stopReason: "length" },
  );
}

function cutTextReply(): AssistantMessage {
  return fauxAssistantMessage("The first half of a long answer", { stopReason: "length" });
}

function userTexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function assistants(request: CapturedRequest): AssistantMessage[] {
  return request.messages.filter((m: Message): m is AssistantMessage => m.role === "assistant");
}

/**
 * Tool results that answer no call in the assistant message before them. Anthropic rejects a
 * request with one (`unexpected tool_use_id found in tool_result blocks`); the faux provider does
 * not, so the test checks it.
 */
function unansweredResults(request: CapturedRequest): string[] {
  const stray: string[] = [];
  let calls = new Set<string>();
  for (const message of request.messages) {
    if (message.role === "assistant") {
      calls = new Set(
        message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])),
      );
    } else if (message.role === "toolResult") {
      if (!calls.has(message.toolCallId)) stray.push(message.toolCallId);
    } else {
      calls = new Set();
    }
  }
  return stray;
}

/** Start a root whose first message runs at once; wait until its run ends. */
async function runRoot(): Promise<void> {
  const booted = await bootRunsServer({ dir, provider: provider.provider });
  open.push(booted);
  const res = await callApi(booted, "POST", "/roots", {
    requestId: "root-1",
    title: "Root",
    repoPath: repo.path,
    message: "Plan the wave",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const thread = booted.threads.projection().thread(rootId);
  const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
  await vi.waitFor(async () => {
    await conversation!.waitForIdle(ctx);
    expect(provider.requests.length).toBeGreaterThan(0);
  });
  await conversation!.waitForIdle(ctx);
}

describe("output limit retry", () => {
  it("retries a cut-off tool call with the half-written call left out", async () => {
    provider.enqueue(cutToolReply(), answer("Proposed in a shorter form."));
    await runRoot();

    expect(provider.requests).toHaveLength(2);
    const retry = provider.requests[1]!;
    const notice = userTexts(retry).at(-1)!;
    expect(isOutputLimitNotice(notice)).toBe(true);
    expect(notice).toContain("`propose_threads`");
    const cut = assistants(retry).at(-1)!;
    expect(cut.content.map((block) => block.type)).toEqual(["text", "text"]);
    expect(cut.content.at(-1)).toMatchObject({
      text: expect.stringContaining("writing a propose_threads call"),
    });
    // pi-durable's context adds a missing-result entry for the dropped call; it must go too.
    expect(unansweredResults(retry)).toEqual([]);
  }, 20_000);

  it(`stops after ${OUTPUT_LIMIT_RETRIES} retries in a row`, async () => {
    provider.enqueue(cutTextReply(), cutTextReply(), cutTextReply(), answer("never asked"));
    await runRoot();

    expect(provider.requests).toHaveLength(1 + OUTPUT_LIMIT_RETRIES);
    expect(provider.pending()).toBe(1);
    expect(userTexts(provider.requests.at(-1)!).filter(isOutputLimitNotice)).toHaveLength(
      OUTPUT_LIMIT_RETRIES,
    );
  }, 20_000);

  it("does not retry an answer that finished", async () => {
    provider.enqueue(answer("done"), answer("never asked"));
    await runRoot();

    expect(provider.requests).toHaveLength(1);
  }, 20_000);
});

describe("output limit helpers", () => {
  it("asks a cut-off text answer to continue", () => {
    const notice = cutOffNotice(cutTextReply());
    expect(isOutputLimitNotice(notice)).toBe(true);
    expect(notice).toContain("Continue from where it stopped");
  });

  it("leaves a cut-off text answer as it is when condensing has no call to drop", () => {
    const reply = cutTextReply();
    expect(condenseCutOff(reply).content).toEqual(reply.content);
  });
});
