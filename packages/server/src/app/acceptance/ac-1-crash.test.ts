/**
 * AC-1 crash recovery (spec §10), end to end: the full server on a real port, paired over HTTP,
 * a discuss run started with `POST /roots`, the process SIGKILLed mid-stream. A new server on the
 * same data dir and port must finish the run; the paired cookie still works, `GET /threads` shows
 * the thread Needs you (its turn finished) with two messages, and a fresh WebSocket subscriber
 * gets a transcript with one user message and exactly one final answer.
 *
 * `features/runs/crash.test.ts` proves the same through the runs feature alone.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ListThreadsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { api, bootAcceptanceServer, connectWs, createRepo, freePort } from "./acceptance-server";

const CHILD = fileURLToPath(new URL("./crash-child.ts", import.meta.url));
const SERVER_DIR = fileURLToPath(new URL("../../../", import.meta.url));

/** The parts of Durable's `ConversationView` this test reads. */
const ViewSchema = z.object({
  entries: z.array(
    z.object({
      kind: z.string(),
      model: z
        .array(
          z.object({
            role: z.string(),
            stopReason: z.string().optional(),
            content: z.unknown().optional(),
          }),
        )
        .optional(),
    }),
  ),
});

let dir: string;
let repoPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-crash-"));
  repoPath = await createRepo(join(dir, "repo"));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Start the child, wait until its model reply is streaming, SIGKILL it. */
async function crashMidStream(port: number): Promise<{ threadId: string; cookie: string }> {
  // `node --import tsx`, not the `tsx` binary, so the SIGKILL hits the process running the harness.
  const child = spawn(process.execPath, ["--import", "tsx", CHILD, dir, String(port), repoPath], {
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
  for (;;) {
    const threadId = /^STREAMING (\S+)$/m.exec(stdout)?.[1];
    const cookie = /^COOKIE (\S+)$/m.exec(stdout)?.[1];
    if (threadId !== undefined && cookie !== undefined) {
      // Let a few tokens stream before the kill.
      await new Promise((resolve) => setTimeout(resolve, 500));
      child.kill("SIGKILL");
      const how = await exited;
      if (how !== "SIGKILL") throw new Error(`child ended with ${String(how)}, not SIGKILL`);
      return { threadId, cookie };
    }
    if (exitedEarly !== undefined) throw new Error(`child exited (${exitedEarly}): ${stderr}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`stream never started: ${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("AC-1 crash recovery, full server", () => {
  it("a discuss run killed mid-stream completes after restart with exactly one answer", async () => {
    const port = await freePort();
    const { threadId, cookie } = await crashMidStream(port);

    const provider = createScriptedProvider();
    provider.enqueue(answer("final answer"));
    const booted = await bootAcceptanceServer({ dir, provider: provider.provider, port });
    try {
      // Durable resumes the interrupted request on open; the paired session survived the crash.
      await vi.waitFor(
        async () => {
          const res = await api(booted, cookie, "GET", "/threads");
          expect(res.status).toBe(200);
          const thread = ListThreadsResponseSchema.parse(res.json).threads.find(
            (t) => t.id === threadId,
          );
          expect(thread).toMatchObject({
            status: { kind: "needs_you", cause: "turn_finished" },
            messageCount: 2,
          });
        },
        { timeout: 20_000, interval: 100 },
      );
      expect(provider.requests).toHaveLength(1);

      const upgrade = await connectWs({ port, origin: booted.origin, cookie });
      if (upgrade.kind !== "open") throw new Error(`WS refused: ${upgrade.status}`);
      try {
        upgrade.client.send({ type: "subscribe", subscription: { topic: "thread", id: threadId } });
        const frame = await upgrade.client.waitFor((f) => f.message.type === "thread.value");
        if (frame.message.type !== "thread.value") throw new Error("unreachable");
        const view = ViewSchema.parse(frame.message.value);
        const messages = view.entries.flatMap((entry) => {
          const message = entry.model?.[0];
          return message === undefined ? [] : [message];
        });
        expect(view.entries.filter((entry) => entry.kind === "pi.user")).toHaveLength(1);
        const assistants = messages.filter((message) => message.role === "assistant");
        expect(assistants).toEqual([
          {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "final answer" }],
          },
        ]);
      } finally {
        await upgrade.client.close();
      }
    } finally {
      await booted.server.close();
    }
  }, 60_000);
});
