/**
 * AC-1 crash recovery (spec §10): start a discuss run, kill the server mid-stream, reopen; the run
 * completes and the transcript has exactly one final answer.
 *
 * A model request is replay-safe: on `Harness.open` + `resume()` Durable reissues the interrupted
 * request instead of keeping the partial stream (pi-durable `dist/harness/types.d.ts`
 * `Harness.resume`; M0.7 in spec §11 proves the same for a tool call).
 */
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
const CHILD = fileURLToPath(new URL("./testing/crash-child.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../../../", import.meta.url));

let dir: string;
let repo: TempRepo;

beforeAll(async () => {
  dir = await tempDir("pi-canopy-runs-crash-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
});

afterAll(async () => {
  await removeDir(dir);
});

/** Start the child, wait until its model reply is streaming, SIGKILL it; returns the thread id. */
async function crashMidStream(): Promise<string> {
  // `node --import tsx`, not the `tsx` binary, so the SIGKILL hits the process running the harness.
  const child = spawn(process.execPath, ["--import", "tsx", CHILD, dir, repo.path], {
    cwd: SERVER_DIR,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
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
  let threadId: string | undefined;
  while (threadId === undefined) {
    threadId = /^STREAMING (\S+)$/m.exec(stdout)?.[1];
    if (threadId !== undefined) break;
    if (exitedEarly !== undefined) throw new Error(`child exited (${exitedEarly}): ${stderr}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`stream never started: ${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // Let a few tokens stream before the kill.
  await new Promise((resolve) => setTimeout(resolve, 500));
  child.kill("SIGKILL");
  expect(await exited).toBe("SIGKILL");
  return threadId;
}

describe("AC-1 crash recovery", () => {
  it("a discuss run killed mid-stream completes after reopen with exactly one answer", async () => {
    const threadId = await crashMidStream();

    const provider = createScriptedProvider();
    provider.enqueue(answer("final answer"));
    const booted: RunsServer = await bootRunsServer({ dir, provider: provider.provider });
    try {
      const thread = booted.threads.projection().thread(threadId);
      expect(thread).toBeDefined();
      const conversation = await booted.server.harness.conversation(thread!.conversationId, ctx);
      await vi.waitFor(
        async () => {
          await conversation!.waitForIdle(ctx);
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 20_000 },
      );
      await conversation!.waitForIdle(ctx);
      expect(booted.threads.projection().status(threadId)).toEqual({ kind: "idle" });

      const list = (await conversation!.entries({ order: "ascending" }, 500, undefined, ctx)).items;
      const users = list.filter((entry) => entry.kind === "pi.user");
      expect(users).toHaveLength(1);
      const assistants = list.flatMap((entry) => {
        const message = entry.model?.[0];
        return message?.role === "assistant" ? [message] : [];
      });
      expect(assistants).toHaveLength(1);
      expect(assistants[0]?.stopReason).toBe("stop");
      expect(assistants[0]?.content).toEqual([{ type: "text", text: "final answer" }]);
    } finally {
      await booted.server.close();
    }
  }, 60_000);
});
