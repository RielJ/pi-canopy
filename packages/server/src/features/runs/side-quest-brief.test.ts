/**
 * Side-quest brief (spec W4.2–3, W5.1, FR-19): the parent agent writes the brief in a hidden fork
 * of the parent, so the parent's own queue is not blocked; the brief lands on the side quest's row,
 * in `GET /threads`, and in the side quest's `canopy_context`. Real server and Harness on temp
 * SQLite with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { SIDE_QUEST_BRIEF_HEADER } from "@/features/threads/forks/side-quest-briefs";
import { SideQuestBriefs } from "@/features/threads/thread-docs";
import { CANOPY_CONTEXT_SECTION_KEY } from "./canopy-context";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-side-quest-brief-");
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

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

function userTexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function isBriefRequest(request: CapturedRequest): boolean {
  return userTexts(request).at(-1)?.startsWith(SIDE_QUEST_BRIEF_HEADER) ?? false;
}

/** The newest `canopy_context` section text sent in `messages`. */
function canopyContext(messages: readonly Message[]): string {
  const patches = messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined ? [m.sections] : [],
  );
  return patches.flatMap((patch) => patch[CANOPY_CONTEXT_SECTION_KEY] ?? []).at(-1) ?? "";
}

async function rootAnswered(booted: RunsServer): Promise<string> {
  provider.enqueue(answer("root answer"));
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title: "Root",
    repoPath: repo.path,
    message: "We are designing the cache layer.",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
  await waitIdle(booted, rootId);
  return rootId;
}

async function sideQuest(booted: RunsServer, rootId: string): Promise<string> {
  const res = await callApi(booted, "POST", `/threads/${rootId}/side-quest`, {
    requestId: rid(),
    title: "Eviction policy",
    instruction: "Compare LRU and LFU",
  });
  expect(res.status).toBe(201);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

async function listedBrief(booted: RunsServer, threadId: string) {
  const res = await callApi(booted, "GET", "/threads");
  return ListThreadsResponseSchema.parse(res.json).threads.find((item) => item.id === threadId)
    ?.brief;
}

const BRIEF = "Goal: pick an eviction policy. Context: cache layer. Constraints: none.";

describe("side-quest brief (W4.2–3)", () => {
  it("is written while the parent's run is still working, and joins the open fork group", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    // The parent starts a long run: it waits on `release` before answering.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return answer("parent done");
    });
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: rid(),
      text: "Keep going on the cache.",
    });
    expect(sent.status).toBeLessThan(300);
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    provider.enqueue(answer(BRIEF));

    const questId = await sideQuest(booted, rootId);
    const projection = booted.threads.projection();
    expect(projection.forkGroups(rootId)[0]?.branchIds).toContain(questId);
    await vi.waitFor(() => expect(projection.thread(questId)?.doc.brief).toBe(BRIEF), {
      timeout: 5_000,
    });
    // The parent is still in its run: the brief did not wait for it.
    expect(projection.status(rootId)?.kind).toBe("discussing");
    const briefRequest = provider.requests.find(isBriefRequest);
    expect(userTexts(briefRequest!).at(-1)).toContain("Eviction policy");
    expect(userTexts(briefRequest!).at(-1)).toContain("Compare LRU and LFU");
    // It ran on the parent's history, in a fork that is not a thread.
    expect(userTexts(briefRequest!)).toContain("We are designing the cache layer.");
    expect(projection.threads().map((thread) => thread.id)).toHaveLength(2);
    expect(await booted.server.harness.snapshot(SideQuestBriefs, questId, ctx)).toBeUndefined();
    expect(await listedBrief(booted, questId)).toBe(BRIEF);

    release();
    await waitIdle(booted, rootId);
  });

  it("is in the side quest's first context", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    provider.enqueue(answer(BRIEF));
    const questId = await sideQuest(booted, rootId);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.thread(questId)?.doc.brief).toBe(BRIEF));

    // W5.1: the first send activates the draft side quest and runs.
    provider.enqueue(answer("on it"));
    const sent = await callApi(booted, "POST", `/threads/${questId}/messages`, {
      requestId: rid(),
      text: "Start",
    });
    expect(sent.status).toBe(202);
    await vi.waitFor(() => expect(projection.thread(questId)?.doc.lifecycle).toBe("active"));
    await vi.waitFor(() => expect(userTexts(provider.requests.at(-1)!).at(-1)).toBe("Start"));
    await waitIdle(booted, questId);
    const first = provider.requests.at(-1);
    expect(userTexts(first!)).toEqual(["Start"]);
    expect(canopyContext(first!.messages)).toContain(`Brief: ${BRIEF}`);
  });

  it("survives a restart, also when the server stopped while the brief was being written", async () => {
    const first = await boot();
    const rootId = await rootAnswered(first);
    // The writer's first request outlives the server: it answers only after the close.
    provider.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return answer("stale");
    });
    const questId = await sideQuest(first, rootId);
    await vi.waitFor(() => expect(provider.requests.some(isBriefRequest)).toBe(true));
    await first.server.close();
    open.splice(open.indexOf(first), 1);

    provider.enqueue(answer(BRIEF));
    const second = await boot();
    const projection = second.threads.projection();
    await vi.waitFor(() => expect(projection.thread(questId)?.doc.brief).toBe(BRIEF), {
      timeout: 5_000,
    });
    expect(await second.server.harness.snapshot(SideQuestBriefs, questId, ctx)).toBeUndefined();
    await second.server.close();
    open.splice(open.indexOf(second), 1);

    const third = await boot();
    await third.threads.projection().ready();
    expect(await listedBrief(third, questId)).toBe(BRIEF);
  });

  it("falls back to the title and instruction when the writer's turn fails", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    // No answer queued: the writer's request gets a provider error.
    const questId = await sideQuest(booted, rootId);
    const projection = booted.threads.projection();
    await vi.waitFor(() =>
      expect(projection.thread(questId)?.doc.brief).toBe(
        "Goal: Eviction policy. Compare LRU and LFU",
      ),
    );
  });
});
