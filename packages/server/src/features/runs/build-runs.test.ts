/**
 * Slice M4.2 B: build-mode runs through a real server and Harness on temp SQLite, the scripted faux
 * provider, and a temp git repository (spec §11.2, FR-18 to FR-21).
 */
import { access, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import { BuildQueue, buildLocation, ensureWorktree } from "@/features/build";
import { ThreadDocs } from "@/features/threads";
import { BUILD_EXTENSION } from "./build-tools";
import { PendingBuilds } from "./build-runs";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-build-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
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
  return `build-req-${requestCount}`;
}

async function createRoot(booted: RunsServer): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Add login",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function sendBuild(booted: RunsServer, threadId: string, text: string) {
  return callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
    mode: "build",
  });
}

function thread(booted: RunsServer, threadId: string) {
  const found = booted.threads.projection().thread(threadId);
  if (found === undefined) throw new Error(`no thread ${threadId}`);
  return found;
}

async function conversationOf(booted: RunsServer, threadId: string) {
  const conversation = await booted.server.harness.conversation(
    thread(booted, threadId).conversationId,
    ctx,
  );
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

/** Waits until the build launched (the thread has its worktree) and its run went idle. */
async function waitBuildDone(booted: RunsServer, threadId: string) {
  await vi.waitFor(() => expect(thread(booted, threadId).doc.build).toBeDefined(), {
    timeout: 10_000,
  });
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
  return thread(booted, threadId).doc.build!;
}

function worktreeCount(): number {
  return repo
    .git("worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree ")).length;
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

describe("POST /threads/:id/messages mode build", () => {
  it("creates the worktree, records it on the thread and runs with coding tools in it", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      callTools(toolCall("write", { path: "feature.txt", content: "built\n" })),
      answer("done"),
    );
    const res = await sendBuild(booted, threadId, "write feature.txt");
    expect(res.status).toBe(202);
    const build = await waitBuildDone(booted, threadId);

    expect(thread(booted, threadId).doc.mode).toBe("build");
    expect(build.branch).toMatch(/^pi-canopy\/add-login-/);
    expect(build.startSha).toBe(repo.git("rev-parse", "HEAD").trim());
    expect(await readFile(join(build.worktree, "feature.txt"), "utf8")).toBe("built\n");
    expect(await exists(join(repo.path, "feature.txt"))).toBe(false);

    const agent = await (await conversationOf(booted, threadId)).agent(ctx);
    expect(agent.cwd).toBe(build.worktree);
    expect(agent.extensions.map((e) => e.name)).toContain(BUILD_EXTENSION);
    expect(agent.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["read", "write", "edit", "bash", "ask_user"]),
    );
    expect(agent.tools.map((t) => t.name)).not.toContain("run");
    const context = provider.requests[0]!.messages.flatMap((m) =>
      m.role === "system" && m.sections !== undefined ? [m.sections["canopy_context"]] : [],
    );
    expect(context.join("\n")).toContain(
      `Build worktree: ${build.worktree}, branch ${build.branch}`,
    );
    expect(context.join("\n")).toContain("Never push");
    expect(provider.pending()).toBe(0);
  });

  it("refuses git push from the bash tool", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      callTools(toolCall("bash", { command: "git push origin HEAD" })),
      answer("ok"),
    );
    expect((await sendBuild(booted, threadId, "push it")).status).toBe(202);
    await waitBuildDone(booted, threadId);
    const results = toolResultTexts(provider.requests[1]!).join("\n");
    expect(results).toMatch(/push/i);
    expect(results).toMatch(/refused|blocked|not allowed/i);
  });

  it("refuses a write outside the worktree", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const outside = join(repo.path, "escaped.txt");
    provider.enqueue(
      callTools(toolCall("write", { path: outside, content: "nope\n" })),
      answer("ok"),
    );
    expect((await sendBuild(booted, threadId, "escape")).status).toBe(202);
    await waitBuildDone(booted, threadId);
    expect(await exists(outside)).toBe(false);
    const results = toolResultTexts(provider.requests[1]!).join("\n");
    expect(results).toMatch(/may only write inside the worktree/);
  });
});

describe("build launch recovery", () => {
  it("a crash between worktree creation and submit recovers without a second worktree", async () => {
    // First boot without the runs feature: nothing launches. Write the state a crash after
    // launch step 2 leaves: the queue item, the pending build with its location, the worktree.
    const first = await boot({ withRuns: false });
    const threadId = await createRoot(first);
    const doc = thread(first, threadId).doc;
    const location = buildLocation({
      dataDir: first.dataDir,
      rootId: doc.rootId,
      threadId,
      title: doc.title,
    });
    if (location.kind !== "ok") throw new Error(location.message);
    const requestId = nextRequestId();
    await first.server.harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, doc);
      row.mode = "build";
      // A rename after the location was chosen: the launch must keep the stored path and branch.
      row.title = "Renamed login";
      const queue = await tx.doc(BuildQueue);
      queue.items.push({ threadId, requestId, enqueuedAt: Date.now() });
      await tx.doc(PendingBuilds, threadId, {
        requestId,
        text: "after the crash",
        location: { path: location.path, branch: location.branch },
      });
    }, ctx);
    const made = await ensureWorktree({
      repoPath: repo.path,
      path: location.path,
      branch: location.branch,
      base: "main",
      dependencies: [],
      context: ctx,
    });
    expect(made.kind).toBe("ready");
    expect(worktreeCount()).toBe(2);
    await shutdown(first);

    provider.enqueue(answer("resumed"));
    const second = await boot();
    const build = await waitBuildDone(second, threadId);
    expect(build.worktree).toBe(location.path);
    expect(build.branch).toBe(location.branch);
    expect(worktreeCount()).toBe(2);
    expect(provider.requests).toHaveLength(1);
    expect(await second.server.harness.snapshot(PendingBuilds, threadId, ctx)).toBeUndefined();
    expect((await second.server.harness.snapshot(BuildQueue, ctx))?.items ?? []).toEqual([]);
  });
});
