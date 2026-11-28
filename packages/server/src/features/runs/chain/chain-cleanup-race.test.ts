/**
 * A chain's shared worktree must survive a cleanup that a reopened node's launch overtakes.
 *
 * Tree 841 lost its chain worktree twice this way: a member finished, cleanup passed its guards
 * while every member read Done, and `git worktree remove` was still running when a wake reopened
 * a member and launched it. The launch found the worktree, the run started, and the removal then
 * finished under it. Real server and Harness on temp SQLite, a temp git repo; only
 * `removeWorktree` is held at a gate so the overlap is deterministic.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeWorktree } from "@/features/build/worktrees";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "../testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "../tools/testing/temp-repo";

/**
 * Counts and holds worktree removals. Passed to the server, not `vi.mock`ed: the server tests
 * share workers across files (`isolate: false`), so a mock misses a module an earlier file loaded.
 */
const removal: { gate: Promise<void> | undefined; started: number; finished: number } = {
  gate: undefined,
  started: 0,
  finished: 0,
};

const gatedRemoveWorktree: typeof removeWorktree = async (input) => {
  removal.started += 1;
  try {
    if (removal.gate !== undefined) await removal.gate;
    return await removeWorktree(input);
  } finally {
    removal.finished += 1;
  }
};

const ctx = BACKGROUND_CONTEXT;

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-chain-race-");
  await mkdir(join(dir, "data"), { recursive: true });
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(join(dir, "config", "config.json"), JSON.stringify({ maxConcurrentBuilds: 3 }));
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
  removal.gate = undefined;
  removal.started = 0;
  removal.finished = 0;
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function rid(): string {
  requestCount += 1;
  return `chain-race-req-${requestCount}`;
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

function commitIn(worktree: string, file: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", worktree, ...args], { encoding: "utf8" }).trim();
  execFileSync("sh", ["-c", `echo work > ${JSON.stringify(join(worktree, file))}`]);
  git("add", file);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", file);
}

async function idle(booted: RunsServer, threadId: string): Promise<void> {
  await vi.waitFor(
    () => expect(booted.threads.projection().status(threadId)?.kind).not.toBe("building"),
    { timeout: 10_000 },
  );
}

describe("a chain worktree and a cleanup in flight", { timeout: 30_000 }, () => {
  it("still has its worktree when a reopened member starts during the removal", async () => {
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      runs: { removeWorktree: gatedRemoveWorktree },
    });
    open.push(booted);
    const first = await createRoot(booted, "Chain one");
    const second = await createRoot(booted, "Chain two");
    for (const [index, id] of [first, second].entries()) {
      await patch(booted, id, (row) => {
        row.chain = { firstId: first, index, length: 2 };
      });
    }

    provider.enqueue(answer("one done"));
    await build(booted, first, "build one");
    await vi.waitFor(() => expect(docOf(booted, first).build).toBeDefined(), { timeout: 10_000 });
    const shared = docOf(booted, first).build;
    if (shared === undefined) throw new Error("no worktree");
    commitIn(shared.worktree, "one.txt");
    await idle(booted, first);
    await patch(booted, first, (row) => {
      row.lifecycle = "completed";
    });

    provider.enqueue(answer("two done"));
    await build(booted, second, "build two");
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), { timeout: 10_000 });
    await idle(booted, second);

    // Both members Done: cleanup passes its guards and its removal is held at the gate.
    let release = () => {};
    removal.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await patch(booted, second, (row) => {
      row.lifecycle = "completed";
    });
    await vi.waitFor(() => expect(removal.started).toBeGreaterThan(0), { timeout: 10_000 });

    // A wake reopens node two and its build launches while the removal is still running.
    provider.enqueue(answer("two again"));
    await patch(booted, second, (row) => {
      row.lifecycle = "active";
    });
    await build(booted, second, "build two again");
    await new Promise((resolve) => setTimeout(resolve, 400));
    release();

    await vi.waitFor(() => expect(provider.requests).toHaveLength(3), { timeout: 10_000 });
    await vi.waitFor(() => expect(removal.finished).toBe(removal.started), { timeout: 10_000 });
    expect(existsSync(shared.worktree)).toBe(true);
    expect(docOf(booted, second).build?.worktree).toBe(shared.worktree);
  });
});
