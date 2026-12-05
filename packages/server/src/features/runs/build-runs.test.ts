/**
 * Slice M4.2 B: build-mode runs through a real server and Harness on temp SQLite, the scripted faux
 * provider, and a temp git repository (spec §11.2, FR-18 to FR-21).
 */
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  DiffResponseSchema,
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
import { BuildQueue } from "@/features/build/queue";
import { buildLocation } from "@/features/build/naming";
import { ensureWorktree } from "@/features/build/worktrees";
import { COMPLETION_PROMPT } from "@/features/threads/lifecycle/lifecycle";
import { STOP_NUDGE_TEXT } from "@/features/threads/lifecycle/stop-nudge";
import { Completions, ThreadDocs } from "@/features/threads/thread-docs";
import { integrationPath } from "@/features/feature-roots/merge/feature-git";
import { BUILD_EXTENSION } from "./agent-for";
import { BUILD_NOTICE_KIND, BuildConflicts, PendingBuilds } from "./build-runs";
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

async function createRoot(booted: RunsServer, title = "Add login"): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title,
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

/**
 * A Build child under a fresh root, through the add-branch route. Per-node build mechanics are
 * tested on a child: a root sent in Build mode builds on its feature branch (tree-roles FR-R6).
 */
async function createChild(
  booted: RunsServer,
  title = "Add login",
  rootId?: string,
): Promise<string> {
  const parentId = rootId ?? (await createRoot(booted, "Tree"));
  // The add-branch route needs an anchor: give the root one entry.
  const conversation = thread(booted, parentId).conversationId;
  if (rootId === undefined) {
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(conversation, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
    }, ctx);
  }
  const branch = await callApi(booted, "POST", `/threads/${parentId}/branches`, {
    requestId: nextRequestId(),
    title,
    brief: `${title}.`,
    mode: "build",
  });
  expect(branch.status).toBe(201);
  return CreatedThreadResponseSchema.parse(branch.json).threadId;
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
    const threadId = await createChild(booted);
    provider.enqueue(
      callTools(toolCall("write", { path: "feature.txt", content: "built\n" })),
      answer("done"),
    );
    const res = await sendBuild(booted, threadId, "write feature.txt");
    expect(res.status).toBe(202);
    const build = await waitBuildDone(booted, threadId);

    expect(thread(booted, threadId).doc.mode).toBe("build");
    expect(build.branch).toMatch(/^pi-canopy\/add-login-/);
    // The start is the tree's feature branch, cut from main when the build promoted the root.
    expect(build.startSha).toBe(repo.git("rev-parse", "main").trim());
    expect(await readFile(join(build.worktree, "feature.txt"), "utf8")).toBe("built\n");
    expect(await exists(join(repo.path, "feature.txt"))).toBe(false);

    const agent = await (await conversationOf(booted, threadId)).agent(ctx);
    expect(agent.cwd).toBe(build.worktree);
    // A build has no turn cap (spec §6.9): it runs until it finishes or is stopped.
    expect(agent.maxTurns).toBeUndefined();
    expect(agent.extensions.map((e) => e.name)).toContain(BUILD_EXTENSION);
    expect(agent.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["read", "write", "edit", "bash", "ask_user"]),
    );
    expect(agent.tools.map((t) => t.name)).not.toContain("run");
    const context = provider.requests[0]!.messages.flatMap((m) =>
      m.role === "system" && m.sections !== undefined ? [m.sections["canopy_context"]] : [],
    );
    expect(context.join("\n")).toContain(
      `the build worktree ${build.worktree} (branch ${build.branch},`,
    );
    expect(context.join("\n")).toContain("Never push");
    expect(provider.pending()).toBe(0);
  });

  it("a root sent in Build mode is promoted and builds on its feature branch (tree-roles FR-R2, FR-R6)", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    const baseHead = repo.git("rev-parse", "main").trim();
    const commit =
      "git add login.ts && git -c user.name=Agent -c user.email=agent@example.com commit --no-gpg-sign -q -m 'Add login form'";
    provider.enqueue(
      callTools(toolCall("write", { path: "login.ts", content: "export const login = 1;\n" })),
      callTools(toolCall("bash", { command: commit })),
      answer("committed"),
    );
    expect((await sendBuild(booted, rootId, "add a login form")).status).toBe(202);
    const build = await waitBuildDone(booted, rootId);

    const doc = thread(booted, rootId).doc;
    expect(doc.lead).toBe("head");
    expect(doc.featureBranch).toBe("canopy/feat-add-login");
    expect(doc.featureBase).toBe("main");
    expect(build.branch).toBe("canopy/feat-add-login");
    expect(build.worktree).toBe(
      integrationPath({ dataDir: booted.dataDir, rootId, featureBranch: build.branch }),
    );
    // The commit is on the feature branch itself: nothing lands, and base stays.
    expect(repo.git("log", "-1", "--format=%s", "canopy/feat-add-login").trim()).toBe(
      "Add login form",
    );
    expect(repo.git("rev-parse", "main").trim()).toBe(baseHead);
    expect(doc.landing).toBeUndefined();
  });

  it("a root that only talks in Discuss stays plain, with no feature branch (tree-roles FR-R2)", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    provider.enqueue(answer("Here is how login works."));
    const sent = await callApi(booted, "POST", `/threads/${rootId}/messages`, {
      requestId: nextRequestId(),
      text: "how does login work?",
      mode: "discuss",
    });
    expect(sent.status).toBe(202);
    await (await conversationOf(booted, rootId)).waitForIdle(ctx);

    const doc = thread(booted, rootId).doc;
    expect(doc.lead).toBeUndefined();
    expect(doc.featureBranch).toBeUndefined();
    expect(repo.git("branch", "--list", "canopy/*").trim()).toBe("");
  });

  it("puts the worktree's AGENTS.md in the build run's project_context (FR-P9)", async () => {
    await repo.write("AGENTS.md", "Commit one slice at a time.\n");
    repo.commit("rules");
    const agentDir = join(dir, "agent");
    await mkdir(agentDir, { recursive: true });
    const booted = await boot({ runs: { projectContextAgentDir: agentDir } });
    const threadId = await createRoot(booted);
    provider.enqueue(answer("done"));
    await sendBuild(booted, threadId, "build it");
    const build = await waitBuildDone(booted, threadId);
    const sections = provider.requests[0]!.messages.flatMap((m) =>
      m.role === "system" && m.sections !== undefined ? [m.sections["project_context"]] : [],
    );
    expect(sections.join("\n")).toContain(
      `<project_instructions path="${join(build.worktree, "AGENTS.md")}">`,
    );
    expect(sections.join("\n")).toContain("Commit one slice at a time.");
  });

  it("installs dependencies in a new build worktree and tells the agent the outcome", async () => {
    await writeFile(join(repo.path, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await writeFile(join(repo.path, "package.json"), "{}\n");
    repo.git("add", "pnpm-lock.yaml", "package.json");
    repo.git("commit", "-q", "-m", "lockfile");
    const installs: string[] = [];
    const booted = await boot({
      runs: {
        runInstall: async ({ cwd }) => {
          installs.push(cwd);
          await mkdir(join(cwd, "node_modules"), { recursive: true });
          return { ok: true, output: "" };
        },
      },
    });
    const threadId = await createRoot(booted);
    provider.enqueue(answer("done"));

    expect((await sendBuild(booted, threadId, "build it")).status).toBe(202);
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);

    const build = thread(booted, threadId).doc.build!;
    expect(installs).toEqual([build.worktree]);
    expect(await exists(join(build.worktree, "node_modules"))).toBe(true);
    const users = provider.requests[0]!.messages.filter((m) => m.role === "user").map((m) =>
      JSON.stringify(m.content),
    );
    expect(users.join("\n")).toContain("dependencies installed offline with pnpm");
    expect(users.join("\n")).toContain("build it");

    // A second send reuses the worktree: no second install, no second note.
    provider.enqueue(answer("again"));
    expect((await sendBuild(booted, threadId, "more")).status).toBe(202);
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    expect(installs).toHaveLength(1);
  });

  it("a discuss send after a build puts back the discuss turn cap and tools, which read the branch", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      answer("built"),
      callTools(toolCall("read", { path: "README.md" })),
      answer("discussed"),
    );
    expect((await sendBuild(booted, threadId, "build it")).status).toBe(202);
    await waitBuildDone(booted, threadId);
    expect((await (await conversationOf(booted, threadId)).agent(ctx)).maxTurns).toBeUndefined();

    const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: nextRequestId(),
      text: "what changed?",
      mode: "discuss",
    });
    expect(res.status).toBe(202);
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);

    const agent = await (await conversationOf(booted, threadId)).agent(ctx);
    expect(agent.maxTurns).toBe(30);
    expect(agent.cwd).toBeUndefined();
    expect(agent.extensions.map((e) => e.name)).not.toContain(BUILD_EXTENSION);
    // The discuss read tool reads the build branch's head, not "only available in discuss threads".
    expect(toolResultTexts(provider.requests.at(-1)!).join("\n")).toContain("hello canopy");
  });

  it("a send with no mode on a build thread builds again, in the same worktree", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      answer("built"),
      callTools(toolCall("write", { path: "more.txt", content: "more\n" })),
      answer("continued"),
    );
    expect((await sendBuild(booted, threadId, "build it")).status).toBe(202);
    const build = await waitBuildDone(booted, threadId);

    const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
      requestId: nextRequestId(),
      text: "continue",
    });
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);

    const agent = await (await conversationOf(booted, threadId)).agent(ctx);
    expect(agent.extensions.map((e) => e.name)).toContain(BUILD_EXTENSION);
    expect(agent.cwd).toBe(build.worktree);
    expect(await readFile(join(build.worktree, "more.txt"), "utf8")).toBe("more\n");
  });

  it("Retry of a failed build continues it as a build, with no new user message", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    // No answer queued: the provider errors and the build run fails.
    expect((await sendBuild(booted, threadId, "build it")).status).toBe(202);
    const build = await waitBuildDone(booted, threadId);
    const projection = booted.threads.projection();
    expect(projection.status(threadId)?.kind).toBe("failed");

    provider.enqueue(
      callTools(toolCall("write", { path: "retried.txt", content: "again\n" })),
      answer("done"),
    );
    const res = await callApi(booted, "POST", `/threads/${threadId}/retry`, {
      requestId: "build-retry-1",
    });
    expect(res).toEqual({ status: 202, json: { ok: true } });
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);

    expect(await readFile(join(build.worktree, "retried.txt"), "utf8")).toBe("again\n");
    const agent = await (await conversationOf(booted, threadId)).agent(ctx);
    expect(agent.extensions.map((e) => e.name)).toContain(BUILD_EXTENSION);
    const users = provider.requests
      .at(-1)!
      .messages.filter((m) => m.role === "user")
      .map((m) => JSON.stringify(m.content));
    expect(users).toHaveLength(1);
    expect(users[0]).toContain("build it");
    expect(projection.status(threadId)?.kind).not.toBe("failed");

    // The same requestId again is accepted and queues nothing.
    const before = provider.requests.length;
    const again = await callApi(booted, "POST", `/threads/${threadId}/retry`, {
      requestId: "build-retry-1",
    });
    expect(again.status).toBe(202);
    expect(booted.threads.projection().runtime(threadId).queuePosition ?? null).toBeNull();
    expect(provider.requests).toHaveLength(before);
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

  /** Waits until the build's call is parked on an approval, and returns it. */
  async function parkedCall(booted: RunsServer, threadId: string) {
    await vi.waitFor(
      () => expect(booted.threads.projection().runtime(threadId).approvals).toHaveLength(1),
      { timeout: 10_000 },
    );
    return booted.threads.projection().runtime(threadId).approvals[0]!;
  }

  it("parks a write outside the worktree until the user approves it, then writes", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const outside = join(repo.path, "approved.txt");
    provider.enqueue(
      callTools(toolCall("write", { path: outside, content: "yes\n" })),
      answer("ok"),
    );
    expect((await sendBuild(booted, threadId, "write outside")).status).toBe(202);
    const parked = await parkedCall(booted, threadId);
    expect(parked).toMatchObject({ tool: "write", detail: outside });
    expect(parked.reason).toContain("outside the worktree");
    expect(booted.threads.projection().status(threadId)).toEqual({
      kind: "needs_you",
      cause: "approval",
    });
    expect(await exists(outside)).toBe(false);

    const res = await callApi(booted, "POST", `/threads/${threadId}/approvals`, {
      requestId: nextRequestId(),
      taskId: parked.taskId,
      approve: true,
    });
    expect(res).toEqual({ status: 202, json: { ok: true } });
    await waitBuildDone(booted, threadId);
    expect(await readFile(outside, "utf8")).toBe("yes\n");
    expect(booted.threads.projection().runtime(threadId).approvals).toEqual([]);

    // The call ran, so it no longer waits: answering again is a 409.
    const again = await callApi(booted, "POST", `/threads/${threadId}/approvals`, {
      requestId: nextRequestId(),
      taskId: parked.taskId,
      approve: true,
    });
    expect(again.status).toBe(409);
  });

  it("a denied call is blocked and the model is told not to retry it", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    provider.enqueue(
      callTools(toolCall("bash", { command: "git remote add up https://example.com/x.git" })),
      answer("ok"),
    );
    expect((await sendBuild(booted, threadId, "add a remote")).status).toBe(202);
    const parked = await parkedCall(booted, threadId);
    expect(parked.tool).toBe("bash");
    const res = await callApi(booted, "POST", `/threads/${threadId}/approvals`, {
      requestId: nextRequestId(),
      taskId: parked.taskId,
      approve: false,
    });
    expect(res.status).toBe(202);
    await waitBuildDone(booted, threadId);
    // Worktrees share the repository's config, so the main checkout lists the worktree's remotes.
    expect(repo.git("remote")).not.toContain("up");
    const results = toolResultTexts(provider.requests[1]!).join("\n");
    expect(results).toMatch(/denied this call/);
  });

  it("refuses an approval for a task the thread does not park", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const res = await callApi(booted, "POST", `/threads/${threadId}/approvals`, {
      requestId: nextRequestId(),
      taskId: 1,
      approve: true,
    });
    expect(res.status).toBe(409);
  });
});

describe("off-queue builds (W10.3)", () => {
  it("a root's off_queue override reaches a child's build, which launches off-queue", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    const patched = await callApi(booted, "PATCH", `/threads/${rootId}`, {
      requestId: nextRequestId(),
      settings: { buildExecution: "off_queue" },
    });
    expect(patched.status).toBe(200);
    // The add-branch route needs an anchor: give the root one entry.
    const rootConversation = thread(booted, rootId).conversationId;
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(rootConversation, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
    }, ctx);
    const branch = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title: "Child",
      brief: "Build the child.",
      mode: "build",
    });
    expect(branch.status).toBe(201);
    const childId = CreatedThreadResponseSchema.parse(branch.json).threadId;

    provider.enqueue(answer("built"));
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    const build = await waitBuildDone(booted, childId);
    expect(build.offQueue).toBe(true);

    // The child's own `queued` masks the root's: the next launch holds a slot again.
    await callApi(booted, "PATCH", `/threads/${childId}`, {
      requestId: nextRequestId(),
      settings: { buildExecution: "queued" },
    });
    provider.enqueue(answer("built again"));
    expect((await sendBuild(booted, childId, "again")).status).toBe(202);
    await vi.waitFor(() => expect(thread(booted, childId).doc.build?.offQueue).toBeUndefined(), {
      timeout: 10_000,
    });
  });
});

describe("auto-complete (W10.3)", { timeout: 20_000 }, () => {
  /** A build-mode branch of `rootId`, from an anchor entry on the root. */
  async function addBuildBranch(booted: RunsServer, rootId: string): Promise<string> {
    const rootConversation = thread(booted, rootId).conversationId;
    await booted.server.harness.commit(async (tx) => {
      await tx.appendEntry(rootConversation, {
        kind: "canopy.test.message",
        model: [{ role: "user", content: "plan", timestamp: 1 }],
      });
    }, ctx);
    const branch = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
      requestId: nextRequestId(),
      title: "Child",
      brief: "Build the child.",
      mode: "build",
    });
    expect(branch.status).toBe(201);
    return CreatedThreadResponseSchema.parse(branch.json).threadId;
  }

  async function setAutoComplete(booted: RunsServer, threadId: string, on: boolean) {
    const patched = await callApi(booted, "PATCH", `/threads/${threadId}`, {
      requestId: nextRequestId(),
      settings: { autoComplete: on },
    });
    expect(patched.status).toBe(200);
  }

  /**
   * Completion prompts sent so far: the most prompt messages in any one request's history. (The
   * prompt is not always the newest message: pi-durable adds a system note for `write_summary`.)
   */
  function completionPrompts(): number {
    return promptsWith(COMPLETION_PROMPT);
  }

  /** As {@link completionPrompts}, for any prompt text. */
  function promptsWith(prompt: string): number {
    const prompts = provider.requests.map(
      (request) =>
        request.messages.filter((message) => {
          if (message.role !== "user") return false;
          const text =
            typeof message.content === "string"
              ? message.content
              : message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
          return text.includes(prompt);
        }).length,
    );
    return Math.max(0, ...prompts);
  }

  /** The thread has no completion turn, running or failed: none was ever started. */
  async function expectNoCompletion(booted: RunsServer, threadId: string) {
    const doc = await booted.server.harness.snapshot(Completions, ctx);
    expect(doc?.active[threadId]).toBeUndefined();
    expect(doc?.failed?.[threadId]).toBeUndefined();
    expect(thread(booted, threadId).doc.lifecycle).toBe("active");
  }

  /** Lets background reactions to a run's end finish, then waits for the thread to be idle. */
  async function settle(booted: RunsServer, threadId: string) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await (await conversationOf(booted, threadId)).waitForIdle(ctx);
  }

  it("a branch whose build ends without a failure completes itself, from the root's setting", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);
    const childId = await addBuildBranch(booted, rootId);

    provider.enqueue(
      answer("built"),
      callTools(toolCall("write_summary", { summary: "Built the child." })),
    );
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    await vi.waitFor(() => expect(thread(booted, childId).doc.lifecycle).toBe("completed"), {
      timeout: 10_000,
    });
    await settle(booted, childId);
    expect(completionPrompts()).toBe(1);
  });

  /** Marks a branch as launched from a plan, as `launch` does. */
  async function markPlanned(booted: RunsServer, threadId: string) {
    await booted.server.harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, thread(booted, threadId).doc);
      row.planId = "p1";
    }, ctx);
  }

  it("nudges a plan node once after a silent stop, then completes it (K2)", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);
    const childId = await addBuildBranch(booted, rootId);
    await markPlanned(booted, childId);

    provider.enqueue(
      answer("built"),
      answer("still no finish"),
      callTools(toolCall("write_summary", { summary: "Built the child." })),
    );
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    await vi.waitFor(() => expect(thread(booted, childId).doc.lifecycle).toBe("completed"), {
      timeout: 10_000,
    });
    await settle(booted, childId);
    expect(promptsWith(STOP_NUDGE_TEXT)).toBe(1);
    expect(completionPrompts()).toBe(1);
    const build = thread(booted, childId).doc.build;
    expect(build?.nudgedFor).toBe(build?.requestId);
  });

  it("does not nudge a hand-made branch (K2)", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);
    const childId = await addBuildBranch(booted, rootId);
    provider.enqueue(
      answer("built"),
      callTools(toolCall("write_summary", { summary: "Built the child." })),
    );
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    await vi.waitFor(() => expect(thread(booted, childId).doc.lifecycle).toBe("completed"), {
      timeout: 10_000,
    });
    await settle(booted, childId);
    expect(promptsWith(STOP_NUDGE_TEXT)).toBe(0);
  });

  it("starts no completion turn for a node finish already made Done (K1b)", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);
    const childId = await addBuildBranch(booted, rootId);
    const { harness } = booted.server;

    // `finish` sets Done from inside the build turn, before its input settles.
    provider.enqueue(async () => {
      const done = await booted.threads.finishDone({
        threadId: childId,
        summary: "Built the child.",
        api: {
          commit: (change, context) => harness.commit(change, context),
          conversation: (id, context) => harness.conversation(id, context),
        },
      });
      expect(done).toEqual({ ok: true });
      return answer("built");
    });
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    await vi.waitFor(() => expect(thread(booted, childId).doc.lifecycle).toBe("completed"), {
      timeout: 10_000,
    });
    await settle(booted, childId);
    expect(completionPrompts()).toBe(0);
    expect(thread(booted, childId).doc.summary).toBe("Built the child.");
    const doc = await harness.snapshot(Completions, ctx);
    expect(doc?.active[childId]).toBeUndefined();
    expect(doc?.failed?.[childId]).toBeUndefined();
  });

  it("starts the turn once: its own end and a restart do not start it again", async () => {
    const first = await boot();
    const rootId = await createRoot(first);
    const childId = await addBuildBranch(first, rootId);
    await setAutoComplete(first, childId, true);

    // The completion turn answers without write_summary, so it fails and the branch stays active.
    provider.enqueue(answer("built"), answer("no summary"));
    expect((await sendBuild(first, childId, "go")).status).toBe(202);
    await vi.waitFor(
      async () => {
        const doc = await first.server.harness.snapshot(Completions, ctx);
        expect(doc?.failed?.[childId]).toBeDefined();
      },
      { timeout: 10_000 },
    );
    await settle(first, childId);
    expect(completionPrompts()).toBe(1);

    // The user retries; it fails too. Only the launch's mark keeps a restart from a third turn.
    const retryId = nextRequestId();
    provider.enqueue(answer("still no summary"));
    const retried = await callApi(first, "POST", `/threads/${childId}/complete`, {
      requestId: retryId,
    });
    expect(retried.status).toBe(200);
    await vi.waitFor(
      async () => {
        const doc = await first.server.harness.snapshot(Completions, ctx);
        expect(doc?.failed?.[childId]?.requestId).toBe(retryId);
      },
      { timeout: 10_000 },
    );
    await settle(first, childId);
    expect(completionPrompts()).toBe(2);

    await shutdown(first);
    const second = await boot();
    await second.threads.projection().ready();
    await settle(second, childId);
    expect(completionPrompts()).toBe(2);
    const after = await second.server.harness.snapshot(Completions, ctx);
    expect(after?.active[childId]).toBeUndefined();
    expect(after?.failed?.[childId]?.requestId).toBe(retryId);
  });

  it("does nothing for a head, after a failed build, or with the setting off", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);

    // A head: its build succeeds, but heads are not completed.
    provider.enqueue(answer("built the head"));
    expect((await sendBuild(booted, rootId, "go")).status).toBe(202);
    await waitBuildDone(booted, rootId);
    await settle(booted, rootId);

    // A failed build: no answer is queued, so the provider errors.
    const failing = await addBuildBranch(booted, rootId);
    expect((await sendBuild(booted, failing, "go")).status).toBe(202);
    await waitBuildDone(booted, failing);
    await settle(booted, failing);
    expect(booted.threads.projection().runtime(failing).lastRunFailure).not.toBeNull();

    // The setting off on the branch masks the root's.
    const off = await addBuildBranch(booted, rootId);
    await setAutoComplete(booted, off, false);
    provider.enqueue(answer("built"));
    expect((await sendBuild(booted, off, "go")).status).toBe(202);
    await waitBuildDone(booted, off);
    await settle(booted, off);

    expect(completionPrompts()).toBe(0);
    for (const id of [rootId, failing, off]) await expectNoCompletion(booted, id);
  });

  it("does nothing after an aborted build", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted);
    await setAutoComplete(booted, rootId, true);
    const childId = await addBuildBranch(booted, rootId);

    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.enqueue(async () => {
      await gate;
      return answer("too late");
    });
    expect((await sendBuild(booted, childId, "go")).status).toBe(202);
    await vi.waitFor(() => expect(provider.requests.length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    // The abort waits for the run to stop, and the gated step stops only once released.
    const aborting = callApi(booted, "POST", `/threads/${childId}/abort`, {
      requestId: nextRequestId(),
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    expect((await aborting).status).toBe(200);
    await settle(booted, childId);
    expect(completionPrompts()).toBe(0);
    await expectNoCompletion(booted, childId);
  });
});

describe("build launch recovery", () => {
  it("a crash between worktree creation and submit recovers without a second worktree", async () => {
    // First boot without the runs feature: nothing launches. Write the state a crash after
    // launch step 2 leaves: the queue item, the pending build with its location, the worktree.
    const first = await boot({ withRuns: false });
    const threadId = await createChild(first);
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
      // The send that queued the build activated the drafted branch.
      row.lifecycle = "active";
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

function gitOk(...args: string[]): boolean {
  try {
    repo.git(...args);
    return true;
  } catch {
    return false;
  }
}

describe("build results, conflicts and cleanup (FR-24 to FR-26)", () => {
  it("the diff shows a build's uncommitted files from its worktree before it commits", async () => {
    const booted = await boot();
    const threadId = await createChild(booted);
    provider.enqueue(
      callTools(toolCall("write", { path: "feature.txt", content: "built\n" })),
      answer("done, not committed yet"),
    );
    expect((await sendBuild(booted, threadId, "write feature.txt")).status).toBe(202);
    await waitBuildDone(booted, threadId);

    const res = await callApi(booted, "GET", `/threads/${threadId}/diff`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ patch: expect.stringContaining("+++ b/feature.txt") });
  });

  it("in a shared chain worktree, an idle step's diff leaves out the live files", async () => {
    const booted = await boot();
    const threadId = await createChild(booted);
    provider.enqueue(
      callTools(toolCall("write", { path: "feature.txt", content: "built\n" })),
      answer("done"),
    );
    expect((await sendBuild(booted, threadId, "write feature.txt")).status).toBe(202);
    const build = await waitBuildDone(booted, threadId);
    // A second chain step on the same worktree (U6): the uncommitted file may be its work.
    const next = await createChild(booted, "Next step", thread(booted, threadId).doc.rootId);
    await booted.server.harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, next, thread(booted, next).doc);
      row.build = { branch: build.branch, worktree: build.worktree, startSha: build.startSha };
    }, ctx);

    const res = await callApi(booted, "GET", `/threads/${threadId}/diff`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ patch: "" });
  });

  it("AC-6: a build commits on its pi-canopy branch, the thread records it, the base stays", async () => {
    const booted = await boot();
    const threadId = await createChild(booted);
    const baseHead = repo.git("rev-parse", "main").trim();
    const commit =
      "git add login.ts && git -c user.name=Agent -c user.email=agent@example.com commit --no-gpg-sign -q -m 'Add login form'";
    provider.enqueue(
      callTools(toolCall("write", { path: "login.ts", content: "export const login = 1;\n" })),
      callTools(toolCall("bash", { command: commit })),
      answer("committed"),
    );
    expect((await sendBuild(booted, threadId, "add a login form")).status).toBe(202);
    await waitBuildDone(booted, threadId);

    await vi.waitFor(() => expect(thread(booted, threadId).doc.build?.headSha).toBeDefined(), {
      timeout: 10_000,
    });
    const build = thread(booted, threadId).doc.build!;
    expect(build.branch).toMatch(/^pi-canopy\/add-login-[0-9a-z]{6}$/);
    const branchHead = repo.git("rev-parse", `refs/heads/${build.branch}`).trim();
    expect(build.headSha).toBe(branchHead);
    expect(build.commits).toEqual([branchHead]);
    expect(repo.git("log", "-1", "--format=%s", branchHead).trim()).toBe("Add login form");
    expect(repo.git("rev-parse", "main").trim()).toBe(baseHead);
    expect(await exists(join(repo.path, "login.ts"))).toBe(false);
    expect(booted.threads.projection().status(threadId)).toEqual({ kind: "idle" });
  });

  it("a dependency merge conflict on start shows Needs you with the files and a notice", async () => {
    // Two dependencies, so the worktree starts at main and merges each (FR-24). `dep` and `main`
    // both change README.md, so the first merge conflicts.
    repo.git("checkout", "-q", "-b", "dep");
    await repo.write("README.md", "from dep\n");
    const depSha = repo.commit("dep change");
    repo.git("checkout", "-q", "-b", "dep2", "main");
    await repo.write("other.txt", "clean\n");
    const dep2Sha = repo.commit("dep2 change");
    repo.git("checkout", "-q", "main");
    await repo.write("README.md", "from main\n");
    const mainHead = repo.commit("main change");

    const booted = await boot();
    const depId = await createRoot(booted, "Dependency");
    const dep2Id = await createRoot(booted, "Second dependency");
    const threadId = await createRoot(booted, "Stacked");
    await booted.server.harness.commit(async (tx) => {
      const dep = await tx.doc(ThreadDocs, depId, thread(booted, depId).doc);
      dep.mode = "build";
      dep.lifecycle = "completed";
      dep.build = { branch: "dep", worktree: join(dir, "nowhere"), startSha: depSha };
      const dep2 = await tx.doc(ThreadDocs, dep2Id, thread(booted, dep2Id).doc);
      dep2.mode = "build";
      dep2.lifecycle = "completed";
      dep2.build = { branch: "dep2", worktree: join(dir, "nowhere2"), startSha: dep2Sha };
      const row = await tx.doc(ThreadDocs, threadId, thread(booted, threadId).doc);
      row.dependsOn = [depId, dep2Id];
    }, ctx);

    expect((await sendBuild(booted, threadId, "build on dep")).status).toBe(202);
    const projection = booted.threads.projection();
    await vi.waitFor(
      () =>
        expect(projection.status(threadId)).toEqual({ kind: "needs_you", cause: "merge_conflict" }),
      { timeout: 10_000 },
    );
    const conflict = (await booted.server.harness.snapshot(BuildConflicts, ctx))?.threads[threadId];
    expect(conflict).toMatchObject({ dependency: "dep", files: ["README.md"] });
    const conversation = await conversationOf(booted, threadId);
    const list = (await conversation.entries({ order: "ascending" }, 100, undefined, ctx)).items;
    const notice = list.find((entry) => entry.kind === BUILD_NOTICE_KIND);
    expect(notice?.data).toMatchObject({ cause: "merge_conflict", files: ["README.md"] });
    expect(provider.requests).toHaveLength(0);
    expect(thread(booted, threadId).doc.build).toBeUndefined();
    // The FR-24 abort: the worktree is clean at the base, and main did not move.
    expect(repo.git("rev-parse", `refs/heads/${conflict!.branch}`).trim()).toBe(mainHead);
    expect(repo.git("rev-parse", "main").trim()).toBe(mainHead);
    expect(await readFile(join(conflict!.location.path, "README.md"), "utf8")).toBe("from main\n");

    // The conflict survives a restart.
    await shutdown(booted);
    const again = await boot();
    await vi.waitFor(() =>
      expect(again.threads.projection().status(threadId)).toEqual({
        kind: "needs_you",
        cause: "merge_conflict",
      }),
    );
  });

  it("Drop removes the worktree and keeps the branch", async () => {
    const booted = await boot();
    provider.enqueue(answer("root answer"));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: nextRequestId(),
      title: "Root",
      repoPath: repo.path,
      message: "start",
    });
    expect(res.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await (await conversationOf(booted, rootId)).waitForIdle(ctx);
    const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: nextRequestId(),
      title: "Try it",
    });
    expect(fork.status).toBe(201);
    const branchId = CreatedThreadResponseSchema.parse(fork.json).threadId;

    provider.enqueue(answer("built"));
    expect((await sendBuild(booted, branchId, "build it")).status).toBe(202);
    const build = await waitBuildDone(booted, branchId);
    expect(await exists(build.worktree)).toBe(true);
    // The run end is handled (its result recorded) before the drop, so only the drop removes it.
    await vi.waitFor(() => expect(thread(booted, branchId).doc.build?.headSha).toBeDefined());

    const dropped = await callApi(booted, "POST", `/threads/${branchId}/drop`, {
      requestId: nextRequestId(),
      reason: "not needed",
    });
    expect(dropped.status).toBe(200);
    await vi.waitFor(() => expect(worktreeCount()).toBe(1), { timeout: 10_000 });
    expect(await exists(build.worktree)).toBe(false);
    expect(gitOk("rev-parse", "--verify", `refs/heads/${build.branch}`)).toBe(true);
  });

  it("Done removes a clean worktree; after a reopen the next build recreates it", async () => {
    const booted = await boot();
    provider.enqueue(answer("root answer"));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: nextRequestId(),
      title: "Root",
      repoPath: repo.path,
      message: "start",
    });
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
    await (await conversationOf(booted, rootId)).waitForIdle(ctx);
    const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: nextRequestId(),
      title: "Try it",
    });
    expect(fork.status).toBe(201);
    const id = CreatedThreadResponseSchema.parse(fork.json).threadId;
    provider.enqueue(answer("built"));
    expect((await sendBuild(booted, id, "build it")).status).toBe(202);
    const build = await waitBuildDone(booted, id);
    await vi.waitFor(() => expect(thread(booted, id).doc.build?.headSha).toBeDefined());

    // The root's turn on the summary.
    provider.enqueue(answer("noted"));
    const done = { requestId: nextRequestId(), summary: "Built it." };
    expect((await callApi(booted, "POST", `/threads/${id}/complete`, done)).status).toBe(200);
    await vi.waitFor(() => expect(provider.pending()).toBe(0), { timeout: 10_000 });
    await vi.waitFor(() => expect(worktreeCount()).toBe(1), { timeout: 10_000 });
    expect(gitOk("rev-parse", "--verify", `refs/heads/${build.branch}`)).toBe(true);
    expect(thread(booted, id).doc.build?.worktree).toBe(build.worktree);

    const reopen = { requestId: nextRequestId() };
    expect((await callApi(booted, "POST", `/threads/${id}/reopen`, reopen)).status).toBe(200);
    provider.enqueue(
      callTools(toolCall("write", { path: "again.txt", content: "again\n" })),
      answer("rebuilt"),
    );
    expect((await sendBuild(booted, id, "one more")).status).toBe(202);
    await vi.waitFor(
      async () => expect(await exists(join(build.worktree, "again.txt"))).toBe(true),
      {
        timeout: 10_000,
      },
    );
    expect(thread(booted, id).doc.build?.startSha).toBe(build.startSha);
  }, 30_000);
});

describe("GET /threads/:id/diff and Behind dep (§12.4)", () => {
  it("returns the build's committed diff against its start point", async () => {
    const booted = await boot();
    const threadId = await createRoot(booted);
    const commit =
      "git add login.ts && git -c user.name=Agent -c user.email=agent@example.com commit --no-gpg-sign -q -m 'Add login'";
    provider.enqueue(
      callTools(toolCall("write", { path: "login.ts", content: "export const login = 1;\n" })),
      callTools(toolCall("bash", { command: commit })),
      answer("committed"),
    );
    const before = await callApi(booted, "GET", `/threads/${threadId}/diff`);
    expect(before.status).toBe(409);
    expect((await sendBuild(booted, threadId, "add login")).status).toBe(202);
    await waitBuildDone(booted, threadId);

    const res = await callApi(booted, "GET", `/threads/${threadId}/diff`);
    expect(res.status).toBe(200);
    const diff = DiffResponseSchema.parse(res.json);
    const build = thread(booted, threadId).doc.build!;
    expect(diff.branch).toBe(build.branch);
    expect(diff.startSha).toBe(build.startSha);
    expect(diff.headSha).toBe(repo.git("rev-parse", `refs/heads/${build.branch}`).trim());
    expect(diff.patch).toContain("diff --git a/login.ts b/login.ts");
    expect(diff.patch).toContain("+export const login = 1;");
    expect((await callApi(booted, "GET", "/threads/999/diff")).status).toBe(404);
  });

  it("shows Behind dep when a dependency's head moves past the start point", async () => {
    repo.git("checkout", "-q", "-b", "dep");
    await repo.write("dep.txt", "one\n");
    const depStart = repo.commit("dep work");
    repo.git("checkout", "-q", "main");

    const booted = await boot();
    const depId = await createChild(booted, "Dependency");
    const threadId = await createChild(booted, "Stacked", thread(booted, depId).doc.rootId);
    await booted.server.harness.commit(async (tx) => {
      const dep = await tx.doc(ThreadDocs, depId, thread(booted, depId).doc);
      dep.mode = "build";
      dep.lifecycle = "completed";
      dep.build = {
        branch: "dep",
        worktree: join(dir, "nowhere"),
        startSha: depStart,
        headSha: depStart,
        commits: [],
      };
      const row = await tx.doc(ThreadDocs, threadId, thread(booted, threadId).doc);
      row.dependsOn = [depId];
    }, ctx);
    provider.enqueue(answer("built"));
    expect((await sendBuild(booted, threadId, "stack on dep")).status).toBe(202);
    const build = await waitBuildDone(booted, threadId);
    // One dependency: the build starts at its tip (FR-24).
    expect(build.startSha).toBe(depStart);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.status(threadId)).toEqual({ kind: "idle" }));

    repo.git("checkout", "-q", "dep");
    await repo.write("dep.txt", "two\n");
    const moved = repo.commit("more dep work");
    repo.git("checkout", "-q", "main");
    await booted.server.harness.commit(async (tx) => {
      const dep = await tx.doc(ThreadDocs, depId, thread(booted, depId).doc);
      if (dep.build !== undefined) dep.build.headSha = moved;
    }, ctx);

    await vi.waitFor(() => expect(projection.status(threadId)).toEqual({ kind: "behind_dep" }));
    // Nothing updates automatically.
    expect(thread(booted, threadId).doc.build?.startSha).toBe(depStart);
  });
});
