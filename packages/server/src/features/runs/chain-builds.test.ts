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
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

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
    const ids = [
      await createRoot(booted, "Chain one"),
      await createRoot(booted, "Chain two"),
      await createRoot(booted, "Chain three"),
    ];
    const [first, second, third] = ids;
    if (first === undefined || second === undefined || third === undefined) throw new Error("ids");
    for (const [index, id] of ids.entries()) {
      await patch(booted, id, (row) => {
        row.chain = { firstId: first, index, length: 3 };
      });
    }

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
});
