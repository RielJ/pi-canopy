/**
 * AC-9 sync (spec §10), on the full server over real sockets: two WebSocket clients on one thread;
 * tab A sends 20 messages over HTTP, and tab B must see each one within 250 ms on localhost.
 *
 * Lag = from just before tab A's `POST /threads/:id/messages` to the first frame on tab B whose raw
 * JSON carries that message's unique text. The answer lag (POST to the frame carrying the final
 * answer) is measured and printed too, but only the message lag is the AC-9 bound.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answer, createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  connectWs,
  createRepo,
  createRoot,
  nextRequestId,
  pairOverHttp,
  type SyncClient,
} from "./acceptance-server";

const SENDS = 20;
const BOUND_MS = 250;

let dir: string;
let booted: AcceptanceServer;
const provider = createScriptedProvider();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-sync-"));
  booted = await bootAcceptanceServer({ dir, provider: provider.provider });
});

afterAll(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function openTab(cookie: string, threadId: string): Promise<SyncClient> {
  const upgrade = await connectWs({ port: booted.port, origin: booted.origin, cookie });
  if (upgrade.kind !== "open") throw new Error(`WS refused: ${upgrade.status}`);
  upgrade.client.send({ type: "subscribe", subscription: { topic: "thread", id: threadId } });
  await upgrade.client.waitFor((frame) => frame.message.type === "thread.value");
  return upgrade.client;
}

function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

describe("AC-9: a send from tab A streams into tab B", () => {
  it(`delivers each of ${SENDS} sends to tab B within ${BOUND_MS} ms`, async () => {
    const cookie = await pairOverHttp(booted);
    const repoPath = await createRepo(join(dir, "repo"));
    provider.enqueue(answer("root answer"));
    const threadId = await createRoot({ booted, cookie, repoPath, message: "start" });
    const tabA = await openTab(cookie, threadId);
    const tabB = await openTab(cookie, threadId);

    // Let the root's first run finish so each send below starts a run of its own.
    await tabB.waitFor((frame) => frame.raw.includes("root answer"), { timeoutMs: 10_000 });

    const messageLags: number[] = [];
    const answerLags: number[] = [];
    try {
      for (let i = 0; i < SENDS; i += 1) {
        const text = `ac9-send-${i}-${Date.now()}`;
        const reply = `ac9-reply-${i}-done`;
        provider.enqueue(answer(reply));
        const start = tabB.frames.length;
        const sentAt = performance.now();
        const res = await api(booted, cookie, "POST", `/threads/${threadId}/messages`, {
          requestId: nextRequestId("ac9"),
          text,
        });
        expect(res.status).toBe(202);
        const seen = await tabB.waitFor((frame) => frame.raw.includes(text), { start });
        messageLags.push(seen.at - sentAt);
        const answered = await tabB.waitFor((frame) => frame.raw.includes(reply), { start });
        answerLags.push(answered.at - sentAt);
      }
      // Tab A, the sender, gets the same stream.
      expect(tabA.frames.some((frame) => frame.raw.includes(`ac9-reply-${SENDS - 1}-done`))).toBe(
        true,
      );
    } finally {
      await tabA.close();
      await tabB.close();
    }

    const message = [...messageLags].sort((a, b) => a - b);
    const reply = [...answerLags].sort((a, b) => a - b);
    const summary = {
      sends: SENDS,
      messageP50Ms: Number(percentile(message, 50).toFixed(1)),
      messageMaxMs: Number((message.at(-1) ?? NaN).toFixed(1)),
      answerP50Ms: Number(percentile(reply, 50).toFixed(1)),
      answerMaxMs: Number((reply.at(-1) ?? NaN).toFixed(1)),
    };
    process.stdout.write(`AC-9 timings ${JSON.stringify(summary)}\n`);
    expect(message).toHaveLength(SENDS);
    expect(summary.messageMaxMs).toBeLessThan(BOUND_MS);
  }, 60_000);
});
