/**
 * End to end: a scripted pi turn's port events, fed through `LiveStream` the way
 * `transcript/__tests__/live-stream.test.ts` feeds the fake's, leave the rows `rowsFromEntries`
 * builds from `transcript()`.
 */
import type { AssistantPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { afterAll, expect, it } from "vitest";
import { LiveStream, type LiveStreamMessage } from "@/features/transcript/live-stream";
import { rowsFromEntries } from "@/features/transcript/rows-from-entries";
import { capabilityFlags } from "../../port/capabilities";
import type { HarnessEvent } from "../../port/events";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

afterAll(disposePiFixtures, 60_000);

/** Applies messages as the web store does: rows by key, stream appends onto the row's parts. */
class Replica {
  readonly rows = new Map<string, TranscriptRow>();
  readonly streamed = new Map<string, readonly AssistantPart[]>();
  readonly dropped: LiveStreamMessage[] = [];

  apply(message: LiveStreamMessage): void {
    if (message.type === "thread.rows") {
      for (const key of message.remove) this.rows.delete(key);
      for (const row of message.upsert) this.rows.set(row.key, row);
      for (const key of [...message.remove, ...message.upsert.map((row) => row.key)]) {
        this.streamed.delete(key);
      }
      return;
    }
    if (message.type !== "thread.stream") return;
    const row = this.rows.get(message.key);
    if (row?.kind !== "live" && row?.kind !== "assistant") return void this.dropped.push(message);
    const parts = this.streamed.get(message.key) ?? row.parts;
    const part = parts[message.part];
    if (part === undefined || part.type === "toolCall") return void this.dropped.push(message);
    const next =
      part.type === "text"
        ? { ...part, markdown: part.markdown + message.append }
        : { ...part, text: part.text + message.append };
    this.streamed.set(message.key, parts.with(message.part, next));
  }

  sorted(): TranscriptRow[] {
    return [...this.rows.values()].sort((a, b) => a.seq - b.seq);
  }
}

async function replayToolTurn() {
  const fixture = piContractFixture();
  const { harness } = fixture;
  const usage = { model: "c1", input: 10, output: 5, cacheRead: null, cacheWrite: null };
  fixture.script([
    {
      steps: [
        { kind: "thinking", text: "Let me look at the file." },
        { kind: "text", text: "Reading it now." },
        {
          kind: "toolCall",
          name: "read",
          toolKind: "read",
          paths: ["src/a.ts"],
          args: { path: "src/a.ts" },
          output: "line 1\nline 2",
        },
        { kind: "text", text: "It is empty." },
      ],
      usage,
    },
  ]);
  const started = await harness.start({ cwd: fixture.cwd, systemPrompt: "Be brief.", tools: [] });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  const capabilities = capabilityFlags(harness.capabilities);
  const replica = new Replica();
  const stream = new LiveStream({
    threadId: "t1",
    capabilities,
    nextSeq: 0,
    // Flushed by hand below, before each swap and at the end.
    schedule: () => () => {},
    emit: (message) => replica.apply(message),
  });
  const events: HarnessEvent[] = [];
  const checked: { shown: unknown; saved: unknown }[] = [];
  let ended: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    ended = resolve;
  });
  const subscription = harness.subscribe({
    sessionId,
    listener: (event) => {
      events.push(event);
      if (event.type === "replyEnded") {
        stream.flush();
        const row = replica.rows.get(`live:${event.replyId}`);
        const shown =
          row?.kind === "live" || row?.kind === "assistant"
            ? (replica.streamed.get(row.key) ?? row.parts)
            : undefined;
        checked.push({ shown, saved: event.entry.parts });
      }
      stream.handle(event);
      if (event.type === "turnEnded") ended();
    },
  });
  if (!subscription.ok) throw new Error("subscribe failed");
  const delivered = await harness.deliver({
    sessionId,
    requestId: RequestIdSchema.parse("r1"),
    parts: [{ type: "text", markdown: "what is in a.ts?" }],
    whenBusy: "followUp",
  });
  expect(delivered).toMatchObject({ ok: true, value: { kind: "started" } });
  await done;
  stream.flush();
  const transcript = await harness.transcript({ sessionId });
  if (!transcript.ok) throw new Error("transcript failed");
  const saved = rowsFromEntries({ entries: transcript.value, capabilities });
  return { events, checked, replica, saved, usage };
}

it("a pi turn with a tool call streams its replies, usage and last row as saved", async () => {
  const { events, checked, replica, saved, usage } = await replayToolTurn();
  expect(events.filter((event) => event.type === "replyEnded")).toHaveLength(2);
  expect(events.filter((event) => event.type === "usage")).toEqual([
    expect.objectContaining({ usage }),
  ]);
  // Just before each swap, the screen shows exactly the parts the harness saved.
  for (const { shown, saved: savedParts } of checked) expect(shown).toEqual(savedParts);
  expect(replica.dropped).toEqual([]);
  const rows = replica.sorted();
  expect(rows.some((row) => row.kind === "live")).toBe(false);
  expect(rows.map((row) => row.key)).toEqual(saved.map((row) => row.key));
  expect(rows[0]).toEqual(saved[0]);
  expect(rows.at(-1)).toEqual(saved.at(-1));
  expect(saved.at(-1)).toMatchObject({ kind: "assistant", turnEnd: true, usage });
}, 60_000);

/**
 * Fails until `transcript/live-stream.ts` handles a turn of several replies (CP5a-C finding):
 * `endReply` upserts the previous reply with `turnEnd: true` (it is not the turn's last), and
 * `endCall` drops a `toolCallEnded` that comes after its reply was swapped (pi runs tools after
 * `message_end`), so the first reply's call stays `running` with no result. Drop `.fails` then.
 */
it.fails("a pi turn with a tool call streams to the rows transcript() reads", async () => {
  const { replica, saved } = await replayToolTurn();
  expect(replica.sorted()).toEqual(saved);
}, 60_000);
