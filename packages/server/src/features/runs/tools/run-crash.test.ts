/**
 * Task #17(b): the server dies while `run` executes. On reopen, `run` (`replay: "unsafe"`) is not
 * rerun: Durable stores an `interrupted` error result and the model answers once
 * (pi-durable `dist/harness/types.d.ts` `ToolRegistration.replay`, M0.7 in spec §11).
 */
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension } from "@earendil-works/pi-durable";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  createScriptedProvider,
  toolResultTexts,
} from "@/lib/durable/testing/scripted-provider";
import type { CommitSha } from "./git-tree";
import { createDiscussTools } from "./discuss-tools";
import { createScratchWorktrees } from "./scratch";
import { waitArgv } from "./testing/run-crash-shared";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
const CHILD = fileURLToPath(new URL("./testing/run-crash-child.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../../../../", import.meta.url));

let dir: string;
let dataDir: string;
let logPath: string;
let repo: TempRepo;
let commit: CommitSha;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-run-crash-");
  dataDir = join(dir, "data");
  await mkdir(dataDir);
  logPath = join(dir, "wait.log");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("a.txt", "a\n");
  commit = repo.commit("initial");
});

afterAll(async () => {
  await removeDir(dir);
});

async function loggedPids(): Promise<number[]> {
  try {
    const text = await readFile(logPath, "utf8");
    return text.split("\n").flatMap((line) => (line === "" ? [] : [Number(line)]));
  } catch {
    return [];
  }
}

function killQuietly(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Start the child, wait until `run`'s command is running, then SIGKILL the child. */
async function crashMidRun(): Promise<void> {
  // `node --import tsx`, not the `tsx` binary: the binary runs the script in a second process,
  // which a SIGKILL of the first would leave running.
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CHILD, dataDir, repo.path, commit, logPath],
    {
      cwd: SERVER_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  let exitedEarly: string | undefined;
  const exited = new Promise<NodeJS.Signals | number | null>((resolve) => {
    child.on("exit", (code, signal) => {
      exitedEarly = `${signal ?? code}`;
      resolve(signal ?? code);
    });
  });
  const deadline = Date.now() + 30_000;
  while ((await loggedPids()).length === 0) {
    if (exitedEarly !== undefined) throw new Error(`child exited (${exitedEarly}): ${stderr}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`run never started: ${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill("SIGKILL");
  expect(await exited).toBe("SIGKILL");
  // The command runs in its own process group, so it outlives the killed harness; stop it.
  for (const pid of await loggedPids()) killQuietly(pid);
}

describe("run interrupted by a crash", () => {
  it("is not rerun on resume; the model gets an interrupted result and answers once", async () => {
    await crashMidRun();
    expect(await loggedPids()).toHaveLength(1);

    const provider = createScriptedProvider();
    provider.enqueue(answer("final"));
    const tools = createDiscussTools({
      resolveTarget: async () => ({
        repoPath: repo.path,
        commit,
        rootId: "root-1",
        threadId: "thread-1",
        allowlist: { commands: [{ name: "wait", argv: waitArgv(logPath), extraArgs: "none" }] },
      }),
      worktrees: createScratchWorktrees({ dataDir }),
    });
    const registry = createRegistry();
    registry.install(defineExtension({ name: "discuss-test", tools }));
    const { harness, storage } = await openSqliteHarness({
      path: join(dataDir, "harness.sqlite"),
      options: { models: provider.models, registry },
      context: ctx,
    });
    try {
      const root = await harness.root(ctx);
      const record = await storage.submissionByRequest(root.id, "crash-1", ctx);
      expect(record?.status).toBe("placed");
      harness.resume();
      const settled = await (await harness.submission(record!.id, ctx))?.wait(ctx);
      expect(settled?.status).toBe("done");

      expect(await loggedPids()).toHaveLength(1);
      expect(provider.requests).toHaveLength(1);
      expect(toolResultTexts(provider.requests[0]!)).toEqual([
        "<harness>\n[error] Tool run was interrupted and may have partially run\n</harness>",
      ]);
      const page = await root.entries({ order: "ascending" }, 100, undefined, ctx);
      const answers = page.items.filter((entry) => {
        const message = entry.model?.[0];
        return message?.role === "assistant" && message.stopReason === "stop";
      });
      expect(answers).toHaveLength(1);
    } finally {
      await harness.close(ctx);
    }
  }, 60_000);
});
