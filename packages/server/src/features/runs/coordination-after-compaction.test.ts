/**
 * Node context rec #6: a pi-vcc compaction keeps the node's coordination state. After an automatic
 * compaction the next request still carries the latest brief once (in `canopy_context`, with only
 * the brief update's pointer line in the summary), the node's own ask with its state, and the
 * question another node asked it. Real server and Harness on temp SQLite, scripted provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import {
  CHILD_QUESTION_ENTRY_KIND,
  type ChildQuestionEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  type CapturedRequest,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { COORDINATION_HEADER } from "@/features/context-economy/compaction/coordination";
import { briefUpdateMessage } from "@/features/threads/tree-edit/brief-change";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { CANOPY_CONTEXT_SECTION_KEY } from "./canopy-context";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-coordination-compaction-");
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

let requests = 0;
function rid(): string {
  requests += 1;
  return `req-${requests}`;
}

function canopyContexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined
      ? (m.sections[CANOPY_CONTEXT_SECTION_KEY] ?? [])
      : [],
  );
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const OLD_BRIEF = "Goal: build the waiter. Old-brief-marker 41c2.";
const NEW_BRIEF = "Goal: build the waiter with a timeout. New-brief-marker 9d0e.";
const MY_QUESTION = "Warm or cold palette? Ask-marker 7f3a";
const THEIR_QUESTION = "Which token names? Question-marker 91bc";
/** About 50k tokens at the faux provider's 4 chars per token: two of these pass the threshold. */
const FILLER = "filler ".repeat(28_000);

async function conversationOf(booted: RunsServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

async function send(booted: RunsServer, threadId: string, text: string): Promise<void> {
  const before = provider.requests.length;
  provider.enqueue(answer(`ok: ${text.slice(0, 20)}`));
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: rid(),
    text,
  });
  expect(res.status).toBeLessThan(300);
  await vi.waitFor(() => expect(provider.requests.length).toBe(before + 1), { timeout: 10_000 });
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

describe("coordination after compaction (node context rec #6)", () => {
  it("keeps the latest brief once, the node's ask and the question it was asked", async () => {
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      settings: {
        compaction: {
          enabled: true,
          reserveTokens: 20_000,
          keepRecentTokens: 20,
          backgroundTokens: 0,
        },
      },
    });
    open.push(booted);
    provider.enqueue(answer("root answer"));
    const created = await callApi(booted, "POST", "/roots", {
      requestId: rid(),
      title: "Root",
      repoPath: repo.path,
      message: "Plan the waiter.",
    });
    const rootId = CreateRootResponseSchema.parse(created.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    const { harness } = booted.server;
    const projection = booted.threads.projection();
    await (await conversationOf(booted, rootId)).waitForIdle(ctx);
    await harness.commit(async (tx) => {
      const root = projection.thread(rootId);
      if (root === undefined) throw new Error("no root");
      const row = await tx.doc(ThreadDocs, rootId, root.doc);
      row.featureOf = "driver";
      row.featureBranch = "canopy/feat-waiter";
      row.lead = "head";
    }, ctx);
    const branch = await booted.threads.branches().addBranch({
      parentId: rootId,
      requestId: rid(),
      title: "Waiter",
      brief: OLD_BRIEF,
      mode: "build",
    });
    if (branch.kind !== "created") throw new Error(`addBranch: ${branch.kind}`);
    const leaf = branch.threadId;
    const leafConversation = await conversationOf(booted, leaf);

    // The node asks the user; the ask ends its turn until the user replies.
    provider.enqueue(
      callTools(toolCall("ask", { to: "you", kind: "product", question: MY_QUESTION }, "ask-1")),
    );
    await callApi(booted, "POST", `/threads/${leaf}/messages`, { requestId: rid(), text: "go" });
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await leafConversation.waitForIdle(ctx);

    // Another node's question waits in its conversation, and the brief changes.
    await harness.commit(async (tx) => {
      await tx.appendEntry(leafConversation.id, {
        kind: CHILD_QUESTION_ENTRY_KIND,
        data: {
          fromThreadId: rootId,
          title: "Docs",
          summary: THEIR_QUESTION,
          askId: `${rootId}:q-1`,
        } satisfies ChildQuestionEntryData,
        model: [
          { role: "user", content: `[Question from "Docs"] ${THEIR_QUESTION}`, timestamp: 0 },
        ],
      });
    }, ctx);
    provider.enqueue(answer("re-read the brief"));
    await harness.commit(async (tx) => {
      const thread = projection.thread(leaf);
      if (thread === undefined) throw new Error("no leaf");
      (await tx.doc(ThreadDocs, leaf, thread.doc)).brief = NEW_BRIEF;
      await leafConversation.submit(tx, {
        type: "input",
        content: briefUpdateMessage({ editor: "Root", before: OLD_BRIEF, after: NEW_BRIEF }),
        requestId: rid(),
      });
    }, ctx);
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await leafConversation.waitForIdle(ctx);
    const beforeCompaction = JSON.stringify(provider.requests.at(-1)!.messages);
    // The section and the update's diff: the brief rides twice until compaction drops the diff.
    expect(count(beforeCompaction, NEW_BRIEF)).toBe(2);

    await send(booted, leaf, `first ${FILLER}`);
    await send(booted, leaf, `second ${FILLER}`);
    await send(booted, leaf, "after compaction");
    expect((await leafConversation.context(ctx)).head).toBeDefined();

    const last = provider.requests.at(-1)!;
    const messages = JSON.stringify(last.messages);
    expect(canopyContexts(last)).toHaveLength(1);
    expect(canopyContexts(last)[0]).toContain(`Brief: ${NEW_BRIEF}`);
    expect(count(messages, NEW_BRIEF)).toBe(1);
    expect(messages).not.toContain(OLD_BRIEF);
    expect(count(messages, COORDINATION_HEADER)).toBe(1);
    const summary = last.messages.flatMap((m) =>
      m.role === "user" && typeof m.content !== "string"
        ? m.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    );
    const withBlock = summary.find((text) => text.includes(COORDINATION_HEADER)) ?? "";
    const block = withBlock.slice(withBlock.indexOf(COORDINATION_HEADER));
    expect(block).toContain("Latest brief change (#");
    expect(block).toContain(`You asked the user: ${MY_QUESTION}`);
    expect(block).toContain(`"Docs" asked you (askId ${rootId}:q-1): ${THEIR_QUESTION}`);
    expect(block).toContain("Pending: no answer yet.");
  }, 60_000);
});
