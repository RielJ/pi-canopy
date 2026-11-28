/**
 * Tree workflow U6 on the real build path: a 3-node chain builds in one worktree on one branch,
 * each node starting where the one before it stopped, and the worktree stays until the last node
 * is Done. Real server and Harness on temp SQLite, the scripted faux provider, a temp git repo.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuildQueue } from "@/features/build/queue";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "../testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "../tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-chain-");
  await mkdir(join(dir, "data"), { recursive: true });
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(join(dir, "config", "config.json"), JSON.stringify({ maxConcurrentBuilds: 3 }));
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function rid(): string {
  requestCount += 1;
  return `chain-req-${requestCount}`;
}

async function createRoot(booted: RunsServer, title: string): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title,
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

function docOf(booted: RunsServer, threadId: string): ThreadDoc {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  return thread.doc;
}

async function patch(booted: RunsServer, threadId: string, edit: (row: ThreadDoc) => void) {
  await booted.server.harness.commit(async (tx) => {
    edit(await tx.doc(ThreadDocs, threadId, docOf(booted, threadId)));
  }, ctx);
}

async function build(booted: RunsServer, threadId: string, text: string): Promise<void> {
  const sent = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: rid(),
    text,
    mode: "build",
  });
  expect(sent.status).toBe(202);
}

async function userTexts(booted: RunsServer, threadId: string): Promise<string[]> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) => {
      if (message.role !== "user") return [];
      if (typeof message.content === "string") return [message.content];
      return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    });
}

/** Three roots marked as one chain, first to last. */
async function chainOfThree(booted: RunsServer): Promise<[string, string, string]> {
  const first = await createRoot(booted, "Chain one");
  const ids: [string, string, string] = [
    first,
    await createRoot(booted, "Chain two"),
    await createRoot(booted, "Chain three"),
  ];
  for (const [index, id] of ids.entries()) {
    await patch(booted, id, (row) => {
      row.chain = { firstId: first, index, length: 3 };
    });
  }
  return ids;
}

/** Commits a file in `worktree` as a node's work would. */
function commitIn(worktree: string, file: string): string {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8" }).trim();
  execFileSync("sh", ["-c", `echo work > ${JSON.stringify(join(worktree, file))}`]);
  git("add", file);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", file);
  return git("rev-parse", "HEAD");
}

describe("chain agents on the build path (U6)", { timeout: 30_000 }, () => {
  it("builds a 3-node chain in one worktree, in order, and keeps it until the last is Done", async () => {
    const booted = await bootRunsServer({ dir, provider: provider.provider });
    open.push(booted);
    const [first, second, third] = await chainOfThree(booted);

    provider.enqueue(answer("one done"));
    await build(booted, first, "build one");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(docOf(booted, first).build).toBeDefined());
    const shared = docOf(booted, first).build;
    if (shared === undefined) throw new Error("no worktree");
    const oneHead = commitIn(shared.worktree, "one.txt");

    // Node 2 is sent while node 1 is not Done: it waits in the queue.
    provider.enqueue(answer("two done"));
    await build(booted, second, "build two");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(provider.requests).toHaveLength(1);
    const queue = await booted.server.harness.snapshot(BuildQueue, ctx);
    expect(queue?.items.map((item) => item.threadId)).toEqual([second]);

    await patch(booted, first, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await vi.waitFor(() => expect(docOf(booted, second).build).toBeDefined());
    // Same worktree and branch; node 2's diff starts at node 1's last commit.
    expect(docOf(booted, second).build).toMatchObject({
      worktree: shared.worktree,
      branch: shared.branch,
      startSha: oneHead,
    });
    // Node 1 is Done, but the chain still needs the worktree.
    expect(existsSync(shared.worktree)).toBe(true);
    commitIn(shared.worktree, "two.txt");

    provider.enqueue(answer("three done"));
    await patch(booted, second, (row) => {
      row.lifecycle = "completed";
    });
    await build(booted, third, "build three");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3), { timeout: 10_000 });
    await vi.waitFor(() => expect(docOf(booted, third).build?.worktree).toBe(shared.worktree));
    expect(existsSync(shared.worktree)).toBe(true);

    // The last node is Done: the worktree goes, the branch stays.
    await vi.waitFor(
      () => expect(booted.threads.projection().status(third)?.kind).not.toBe("building"),
      { timeout: 10_000 },
    );
    await patch(booted, third, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(existsSync(shared.worktree)).toBe(false), { timeout: 10_000 });
    expect(repo.git("branch", "--list", shared.branch)).toContain(shared.branch);
  });

  it("keeps a message sent early to node 3 until node 3 starts, without blocking node 2", async () => {
    const booted = await bootRunsServer({ dir, provider: provider.provider });
    open.push(booted);
    const [first, second, third] = await chainOfThree(booted);
    provider.enqueue(answer("one done"));
    provider.enqueue(answer("two done"));
    provider.enqueue(answer("three done"));
    await build(booted, first, "for one");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), { timeout: 10_000 });

    // Sent while node 1 is not Done; node 3's message is queued ahead of node 2's.
    await build(booted, third, "for three");
    await build(booted, second, "for two");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(provider.requests).toHaveLength(1);
    const queue = await booted.server.harness.snapshot(BuildQueue, ctx);
    expect(queue?.items.map((item) => item.threadId)).toEqual([third, second]);
    expect(booted.threads.projection().runtime(third).queuedMessage?.text).toBe("for three");

    // Node 1 Done: node 2 starts past node 3, which still waits for node 2.
    await patch(booted, first, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await userTexts(booted, second)).toContain("for two"));
    expect(await userTexts(booted, third)).not.toContain("for three");
    expect(booted.threads.projection().runtime(third).queuedMessage?.text).toBe("for three");

    await patch(booted, second, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await userTexts(booted, third)).toContain("for three"));
    expect(await userTexts(booted, second)).not.toContain("for three");
    expect(await userTexts(booted, first)).toEqual(["for one"]);
  });
  it("keeps the chain worktree through a restart while a later node is still active", async () => {
    const booted = await bootRunsServer({ dir, provider: provider.provider });
    open.push(booted);
    const [first, second, third] = await chainOfThree(booted);
    provider.enqueue(answer("one done"));
    await build(booted, first, "build one");
    await vi.waitFor(() => expect(docOf(booted, first).build).toBeDefined(), { timeout: 10_000 });
    const shared = docOf(booted, first).build;
    if (shared === undefined) throw new Error("no worktree");
    await vi.waitFor(
      () => expect(booted.threads.projection().status(first)?.kind).not.toBe("building"),
      { timeout: 10_000 },
    );
    provider.enqueue(answer("two done"));
    await patch(booted, first, (row) => {
      row.lifecycle = "completed";
    });
    await build(booted, second, "build two");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await vi.waitFor(
      () => expect(booted.threads.projection().status(second)?.kind).not.toBe("building"),
      { timeout: 10_000 },
    );
    provider.enqueue(answer("three stopped"));
    await patch(booted, second, (row) => {
      row.lifecycle = "completed";
    });
    await build(booted, third, "build three");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(3), { timeout: 10_000 });
    await vi.waitFor(
      () => expect(booted.threads.projection().status(third)?.kind).not.toBe("building"),
      { timeout: 10_000 },
    );
    expect(docOf(booted, third).lifecycle).toBe("active");
    expect(existsSync(shared.worktree)).toBe(true);

    // Tree 841 at 03:30: node 3 is active and idle, nodes 1 and 2 are Done, the server restarts.
    await booted.server.close();
    open.splice(open.indexOf(booted), 1);
    provider.enqueue(answer("nudged"));
    const rebooted = await bootRunsServer({ dir, provider: provider.provider });
    open.push(rebooted);
    await rebooted.threads.projection().ready();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(existsSync(shared.worktree)).toBe(true);
  });
});
