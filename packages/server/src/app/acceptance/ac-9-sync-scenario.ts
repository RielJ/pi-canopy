/**
 * The AC-9 sync scenario (spec §10), shared by the correctness test (`ac-9-sync.test.ts`) and the
 * timing budget (`ac-9-sync.bench.test.ts`, run by `just bench`). Full server over real sockets:
 * two WebSocket clients on one thread; tab A sends {@link AC9_SENDS} messages over HTTP and tab B
 * must see each one.
 *
 * Lag = from just before tab A's `POST /threads/:id/messages` to the first frame on tab B whose raw
 * JSON carries that message's unique text. The answer lag (POST to the frame carrying the final
 * answer) is measured too, but only the message lag is the AC-9 bound.
 */
import { join } from "node:path";
import { answer, type ScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  type AcceptanceServer,
  api,
  connectWs,
  createRepo,
  createRoot,
  nextRequestId,
  pairOverHttp,
  type SyncClient,
} from "./acceptance-server";

export const AC9_SENDS = 20;
/** AC-9: tab B sees each send within this many ms on localhost. */
export const AC9_BOUND_MS = 250;

export type Ac9Result = {
  /** Every send's message lag, sorted ascending. */
  readonly messageLags: readonly number[];
  /** Every send's answer lag, sorted ascending. */
  readonly answerLags: readonly number[];
  /** Tab A, the sender, saw the last reply too. */
  readonly senderSawLastReply: boolean;
  readonly sendStatuses: readonly number[];
};

async function openTab(
  booted: AcceptanceServer,
  cookie: string,
  threadId: string,
): Promise<SyncClient> {
  const upgrade = await connectWs({ port: booted.port, origin: booted.origin, cookie });
  if (upgrade.kind !== "open") throw new Error(`WS refused: ${upgrade.status}`);
  upgrade.client.send({ type: "subscribe", subscription: { topic: "thread", id: threadId } });
  await upgrade.client.waitFor((frame) => frame.message.type === "thread.value");
  return upgrade.client;
}

export function percentile(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? NaN;
}

export async function runAc9Scenario({
  booted,
  provider,
  dir,
}: {
  booted: AcceptanceServer;
  provider: ScriptedProvider;
  dir: string;
}): Promise<Ac9Result> {
  const cookie = await pairOverHttp(booted);
  const repoPath = await createRepo(join(dir, "repo"));
  provider.enqueue(answer("root answer"));
  const threadId = await createRoot({ booted, cookie, repoPath, message: "start" });
  const tabA = await openTab(booted, cookie, threadId);
  const tabB = await openTab(booted, cookie, threadId);

  // Let the root's first run finish so each send below starts a run of its own.
  await tabB.waitFor((frame) => frame.raw.includes("root answer"), { timeoutMs: 10_000 });

  const messageLags: number[] = [];
  const answerLags: number[] = [];
  const sendStatuses: number[] = [];
  try {
    for (let i = 0; i < AC9_SENDS; i += 1) {
      const text = `ac9-send-${i}-${Date.now()}`;
      const reply = `ac9-reply-${i}-done`;
      provider.enqueue(answer(reply));
      const start = tabB.frames.length;
      const sentAt = performance.now();
      const res = await api(booted, cookie, "POST", `/threads/${threadId}/messages`, {
        requestId: nextRequestId("ac9"),
        text,
      });
      sendStatuses.push(res.status);
      const seen = await tabB.waitFor((frame) => frame.raw.includes(text), { start });
      messageLags.push(seen.at - sentAt);
      const answered = await tabB.waitFor((frame) => frame.raw.includes(reply), { start });
      answerLags.push(answered.at - sentAt);
    }
    return {
      messageLags: messageLags.sort((a, b) => a - b),
      answerLags: answerLags.sort((a, b) => a - b),
      senderSawLastReply: tabA.frames.some((frame) =>
        frame.raw.includes(`ac9-reply-${AC9_SENDS - 1}-done`),
      ),
      sendStatuses,
    };
  } finally {
    await tabA.close();
    await tabB.close();
  }
}
