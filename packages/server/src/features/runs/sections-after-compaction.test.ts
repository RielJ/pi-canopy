/**
 * Node context rec #7: after a compaction, the next request carries one current `canopy_context`
 * (the edited brief and the tree roster) and no stale section patch. Durable's `planSystemEntries`
 * writes a full baseline after the head marker (pi-durable 1.6.0 `dist/harness/prompt.js:57-63`);
 * this test locks that in, because the brief living only in `canopy_context` relies on it.
 * Real server and Harness on temp SQLite, scripted provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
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
  dir = await tempDir("pi-canopy-sections-compaction-");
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

/** Every `canopy_context` text sent in `request`, oldest first. */
function canopyContexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined
      ? (m.sections[CANOPY_CONTEXT_SECTION_KEY] ?? [])
      : [],
  );
}

const OLD_BRIEF = "Goal: build the waiter. Old-brief-marker 41c2.";
const NEW_BRIEF = "Goal: build the waiter with a timeout. New-brief-marker 9d0e.";

async function send(booted: RunsServer, threadId: string, text: string): Promise<void> {
  const before = provider.requests.length;
  provider.enqueue(answer(`ok: ${text}`));
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: rid(),
    text,
  });
  expect(res.status).toBeLessThan(300);
  await vi.waitFor(() => expect(provider.requests.length).toBe(before + 1));
  await waitIdle(booted, threadId);
}

async function conversationOf(booted: RunsServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

describe("sections after compaction (node context rec #7)", () => {
  it("sends one current canopy_context with the edited brief and the roster, no stale patch", async () => {
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      settings: { compaction: { enabled: false, keepRecentTokens: 20 } },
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
    await waitIdle(booted, rootId);
    const projection = booted.threads.projection();
    const { harness } = booted.server;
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

    await send(booted, leaf, `first turn ${"filler ".repeat(60)}`);
    expect(canopyContexts(provider.requests.at(-1)!).join("\n")).toContain(OLD_BRIEF);
    // A brief edit re-renders the section: the next request stacks a patch with the new brief.
    await harness.commit(async (tx) => {
      const thread = projection.thread(leaf);
      if (thread === undefined) throw new Error("no leaf");
      (await tx.doc(ThreadDocs, leaf, thread.doc)).brief = NEW_BRIEF;
    }, ctx);
    await vi.waitFor(() => expect(projection.thread(leaf)?.doc.brief).toBe(NEW_BRIEF));
    await send(booted, leaf, `second turn ${"filler ".repeat(60)}`);
    const stacked = canopyContexts(provider.requests.at(-1)!);
    expect(stacked.length).toBeGreaterThanOrEqual(2);
    expect(stacked.join("\n")).toContain(OLD_BRIEF);
    // Node context rec #1: until a compaction drops it, the old brief rides only in the section
    // baseline it was rendered into, once; no user message repeats it.
    const messages = JSON.stringify(provider.requests.at(-1)!.messages);
    expect(messages.split(OLD_BRIEF).length - 1).toBe(1);
    expect(messages.split(NEW_BRIEF).length - 1).toBe(1);

    await send(booted, leaf, `third turn ${"filler ".repeat(60)}`);
    const conversation = await conversationOf(booted, leaf);
    // A manual compaction goes to Durable's LLM summarizer: one scripted answer.
    provider.enqueue(answer("LLM SUMMARY"));
    await harness.waitForTask(await conversation.compact(undefined, ctx), ctx);
    await conversation.waitForIdle(ctx);
    expect((await conversation.context(ctx)).head).toBeDefined();

    await send(booted, leaf, "after compaction");
    const after = canopyContexts(provider.requests.at(-1)!);
    expect(after).toHaveLength(1);
    expect(after[0]).toContain(`Brief: ${NEW_BRIEF}`);
    expect(after[0]).toContain("Tree roster (ask and send take these ids):");
    expect(after[0]).toContain('"Waiter"');
    expect(JSON.stringify(provider.requests.at(-1)!.messages)).not.toContain(OLD_BRIEF);
  });
});
