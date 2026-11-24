/**
 * Split with AI (W10.4, slice E): the splitter writes DRAFT proposals in a hidden fork of the parent
 * at the anchor, in the background, through the `split_threads` tool. Real server and Harness on
 * temp SQLite with the scripted faux provider.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ForkGroupView } from "@pi-canopy/shared/api/views";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  type CapturedRequest,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { forkGroupViews } from "@/features/threads/forks/fork-views";
import { SPLIT_HEADER, SPLIT_THREADS_TOOL_NAME } from "@/features/threads/forks/split";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-split-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider({ extraModelIds: ["faux-2"] });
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

async function shutdown(booted: RunsServer): Promise<void> {
  await booted.server.close();
  open.splice(open.indexOf(booted), 1);
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `split-req-${requests}`;
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

function userTexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

function isSplitRequest(request: CapturedRequest): boolean {
  return userTexts(request).at(-1)?.startsWith(SPLIT_HEADER) ?? false;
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

const PROPOSALS = [
  { title: "Eviction", brief: "Pick an eviction policy.", mode: "discuss" },
  { title: "Storage", brief: "Pick the storage.", mode: "build", dependsOnTitles: ["Eviction"] },
] as const;

/** The splitter's turn: one `split_threads` call, then a short answer after its result. */
function enqueueSplitter(threads: Parameters<typeof toolCall>[1][string] = PROPOSALS): void {
  provider.enqueue(callTools(toolCall(SPLIT_THREADS_TOOL_NAME, { threads })), answer("split done"));
}

function groups(booted: RunsServer, threadId: string): ForkGroupView[] {
  return forkGroupViews(booted.threads.projection(), threadId);
}

function status(booted: RunsServer, threadId: string) {
  return booted.threads.projection().status(threadId)?.kind;
}

async function split(booted: RunsServer, rootId: string, body: Record<string, unknown> = {}) {
  const requestId = rid();
  const res = await callApi(booted, "POST", `/threads/${rootId}/split`, { requestId, ...body });
  return { ...res, requestId };
}

describe("split with AI (W10.4)", () => {
  it("creates the splitter's proposals as DRAFTs in a new open group, from the parent context and the hint", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    enqueueSplitter();
    const res = await split(booted, rootId, { hint: "split by layer" });
    expect(res.status).toBe(200);

    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(2));
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toBeUndefined());
    const [group] = groups(booted, rootId);
    expect(group?.state).toBe("open");
    expect(group?.branches.map((b) => [b.title, b.status.kind])).toEqual([
      ["Eviction", "ready"],
      ["Storage", "waiting_on_sibling"],
    ]);
    expect(group?.branches[1]?.waitsOn.map((ref) => ref.title)).toEqual(["Eviction"]);
    const storage = booted.threads.projection().thread(group?.branches[1]?.id ?? "")?.doc;
    expect(storage).toMatchObject({
      lifecycle: "draft",
      mode: "build",
      brief: "Pick the storage.",
    });

    const request = provider.requests.find(isSplitRequest);
    expect(request).toBeDefined();
    const sent = JSON.stringify(request?.messages);
    expect(sent).toContain("We are designing the cache layer.");
    expect(userTexts(request as CapturedRequest).at(-1)).toContain("split by layer");
    expect(status(booted, rootId)).not.toBe("splitting");
  });

  it("shows running and Splitting while the splitter works, and clears both on success", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return callTools(toolCall(SPLIT_THREADS_TOOL_NAME, { threads: PROPOSALS }));
    }, answer("split done"));
    expect((await split(booted, rootId)).status).toBe(200);

    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toEqual({ state: "running" }));
    expect(status(booted, rootId)).toBe("splitting");
    expect(groups(booted, rootId)[0]?.branches).toEqual([]);

    release();
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toBeUndefined());
    expect(groups(booted, rootId)[0]?.branches).toHaveLength(2);
    expect(status(booted, rootId)).toBe("waiting");
  });

  it("joins the existing open group", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: rid(),
      title: "Manual",
    });
    expect(fork.status).toBe(201);
    enqueueSplitter();
    expect((await split(booted, rootId)).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(3));
    expect(groups(booted, rootId)).toHaveLength(1);
    expect(groups(booted, rootId)[0]?.branches.map((b) => b.title)).toEqual([
      "Manual",
      "Eviction",
      "Storage",
    ]);
  });

  it("is replay-safe by requestId: a retry of a finished split creates nothing and asks no model", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    enqueueSplitter();
    const first = await split(booted, rootId);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toBeUndefined());
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(2));
    const asked = provider.requests.length;

    const again = await callApi(booted, "POST", `/threads/${rootId}/split`, {
      requestId: first.requestId,
    });
    expect(again.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(provider.requests.length).toBe(asked);
    expect(groups(booted, rootId)[0]?.branches).toHaveLength(2);
    expect(groups(booted, rootId)[0]?.split).toBeUndefined();
  });

  it("writes execution into every created branch's run settings", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    enqueueSplitter();
    expect((await split(booted, rootId, { execution: "off_queue" })).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(2));
    for (const branch of groups(booted, rootId)[0]?.branches ?? []) {
      expect(booted.threads.projection().thread(branch.id)?.doc.settings).toEqual({
        buildExecution: "off_queue",
      });
    }
  });

  it("a request mode overrides the splitter's mode on every draft", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    enqueueSplitter();
    expect((await split(booted, rootId, { mode: "discuss" })).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(2));
    const modes = (groups(booted, rootId)[0]?.branches ?? []).map(
      (branch) => booted.threads.projection().thread(branch.id)?.doc.mode,
    );
    // The splitter proposed "Storage" as build; the user's explicit choice wins.
    expect(modes).toEqual(["discuss", "discuss"]);
  });

  it("persists a failure (no proposals) across a restart; Retry with a new requestId succeeds", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    provider.enqueue(answer("I would rather not split this."));
    const failed = await split(booted, rootId);
    expect(failed.status).toBe(200);
    await vi.waitFor(() =>
      expect(groups(booted, rootId)[0]?.split).toMatchObject({
        state: "failed",
        requestId: failed.requestId,
      }),
    );
    const view = groups(booted, rootId)[0]?.split;
    expect(view?.state === "failed" ? view.error : "").not.toBe("");
    expect(status(booted, rootId)).not.toBe("splitting");
    // An empty group waits on nothing.
    expect(status(booted, rootId)).toBe("idle");

    await shutdown(booted);
    const again = await boot();
    await again.threads.projection().ready();
    expect(groups(again, rootId)[0]?.split).toMatchObject({
      state: "failed",
      requestId: failed.requestId,
    });

    enqueueSplitter();
    expect((await split(again, rootId)).status).toBe(200);
    await vi.waitFor(() => expect(groups(again, rootId)[0]?.branches).toHaveLength(2));
    await vi.waitFor(() => expect(groups(again, rootId)[0]?.split).toBeUndefined());
    expect(groups(again, rootId)).toHaveLength(1);
  });

  it("answers 409 while a split of the same thread is still running", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return answer("no split");
    });
    expect((await split(booted, rootId)).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toEqual({ state: "running" }));
    expect((await split(booted, rootId)).status).toBe(409);
    release();
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split?.state).toBe("failed"));
  });

  it("Cancel fork stops a running split: no drafts, no new group, no Splitting, no failure", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return callTools(toolCall(SPLIT_THREADS_TOOL_NAME, { threads: PROPOSALS }));
    }, answer("split done"));
    expect((await split(booted, rootId)).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.split).toEqual({ state: "running" }));
    await vi.waitFor(() => expect(provider.requests.some(isSplitRequest)).toBe(true));
    const groupId = groups(booted, rootId)[0]?.id ?? "";

    // Cancel waits for the splitter to stop; the gated faux step ignores the abort signal, so
    // release it only after the cancel committed.
    const cancelling = callApi(booted, "POST", `/forks/${groupId}/cancel`, { requestId: rid() });
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.state).toBe("cancelled"));
    expect(groups(booted, rootId)[0]?.split).toBeUndefined();
    expect(status(booted, rootId)).not.toBe("splitting");

    release();
    expect((await cancelling).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // The aborted splitter never asks the model again, so its closing answer stays queued.
    expect(provider.pending()).toBe(1);
    const all = groups(booted, rootId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: groupId, state: "cancelled", branches: [] });
    expect(all[0]?.split).toBeUndefined();
    expect(
      booted.threads
        .projection()
        .threads()
        .map((thread) => thread.id),
    ).toEqual([rootId]);
    expect(status(booted, rootId)).not.toBe("splitting");
  });

  it("answers 400 for an anchor that is not an entry of the thread, 404 for an unknown thread", async () => {
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    expect((await split(booted, rootId, { anchorEntryId: "999999" })).status).toBe(400);
    expect((await split(booted, "424242")).status).toBe(404);
    expect(groups(booted, rootId)).toEqual([]);
  });

  it("uses config.splitterModel when set, else the thread's model", async () => {
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      join(dir, "config", "config.json"),
      JSON.stringify({ splitterModel: `${provider.provider.id}/faux-2` }),
    );
    const booted = await boot();
    const rootId = await rootAnswered(booted);
    enqueueSplitter();
    expect((await split(booted, rootId)).status).toBe(200);
    await vi.waitFor(() => expect(groups(booted, rootId)[0]?.branches).toHaveLength(2));
    expect(provider.requests.find(isSplitRequest)?.modelId).toBe("faux-2");
    expect(provider.requests[0]?.modelId).toBe("faux-1");
  });
});
