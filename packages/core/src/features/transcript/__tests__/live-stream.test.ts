import type { AssistantPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { describe, expect, it } from "vitest";
import type { HarnessEvent } from "@/features/harness/port/events";
import {
  EntryKeySchema,
  ReplyIdSchema,
  RequestIdSchema,
  SessionIdSchema,
  TurnIdSchema,
} from "@/features/harness/port/ids";
import {
  COALESCE_MS,
  LiveStream,
  TOOL_TAIL_MAX_LINES,
  type LiveStreamMessage,
} from "../live-stream";
import { rowsFromEntries } from "../rows-from-entries";
import { capabilitiesWith } from "./capabilities";
import { fakeSession } from "./fake-session";

/**
 * Applies the messages the way `web/.../sync/thread-store.ts` does: upserts by key and clears the
 * overlay of touched keys; a stream message appends to the overlay copy, and is dropped (here:
 * recorded) when its row or part is missing.
 */
class Replica {
  readonly rows = new Map<string, TranscriptRow>();
  readonly streamed = new Map<string, readonly AssistantPart[]>();
  readonly toolOutput = new Map<string, { text: string; droppedLines: number }>();
  /** Stream messages the store would drop. Must stay empty. */
  readonly dropped: LiveStreamMessage[] = [];

  apply(message: LiveStreamMessage): void {
    switch (message.type) {
      case "thread.rows":
        for (const key of message.remove) this.rows.delete(key);
        for (const row of message.upsert) this.rows.set(row.key, row);
        for (const key of [...message.remove, ...message.upsert.map((row) => row.key)]) {
          this.streamed.delete(key);
        }
        return;
      case "thread.stream": {
        const row = this.rows.get(message.key);
        if (row?.kind !== "live" && row?.kind !== "assistant")
          return void this.dropped.push(message);
        const parts = this.streamed.get(message.key) ?? row.parts;
        const part = parts[message.part];
        if (part === undefined || part.type === "toolCall") return void this.dropped.push(message);
        const next =
          part.type === "text"
            ? { ...part, markdown: part.markdown + message.append }
            : { ...part, text: part.text + message.append };
        this.streamed.set(message.key, parts.with(message.part, next));
        return;
      }
      case "thread.toolOutput": {
        const before = message.replace ? "" : (this.toolOutput.get(message.callId)?.text ?? "");
        this.toolOutput.set(message.callId, {
          text: before + message.append,
          droppedLines: message.droppedLines,
        });
        return;
      }
      default: {
        const _exhaustive: never = message;
        return _exhaustive;
      }
    }
  }

  sorted(): TranscriptRow[] {
    return [...this.rows.values()].sort((a, b) => a.seq - b.seq);
  }

  /** Parts the screen shows for `key`: the streamed copy when there is one. */
  shown(key: string): readonly AssistantPart[] | undefined {
    const row = this.rows.get(key);
    if (row?.kind !== "live" && row?.kind !== "assistant") return undefined;
    return this.streamed.get(key) ?? row.parts;
  }
}

/** A timer the test fires by hand. */
function manualTimer() {
  let pending: { callback: () => void; ms: number } | null = null;
  return {
    schedule: (callback: () => void, ms: number) => {
      pending = { callback, ms };
      return () => {
        pending = null;
      };
    },
    get armed() {
      return pending !== null;
    },
    fire() {
      const due = pending;
      pending = null;
      due?.callback();
    },
    get armedMs() {
      return pending?.ms;
    },
  };
}

function harness(options?: { retry?: boolean; clock?: () => number }) {
  const timer = manualTimer();
  const messages: LiveStreamMessage[] = [];
  const replica = new Replica();
  const capabilities = capabilitiesWith(options?.retry === false ? ["retry"] : []);
  const stream = new LiveStream({
    threadId: "t1",
    capabilities,
    nextSeq: 0,
    schedule: timer.schedule,
    ...(options?.clock === undefined ? {} : { clock: options.clock }),
    emit: (message) => {
      messages.push(message);
      replica.apply(message);
    },
  });
  return { timer, messages, replica, stream };
}

const sessionId = SessionIdSchema.parse("s1");
const turnId = TurnIdSchema.parse("turn1");
const replyId = ReplyIdSchema.parse("reply1");
const base = { sessionId, turnId } as const;

describe("LiveStream: coalescing and the protocol", () => {
  it("upserts a part with its first text, then streams later deltas coalesced", () => {
    const { stream, messages, replica, timer } = harness();
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "Hel" });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "lo, " });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "world" });
    // The first delta went out in the row; the others wait for the timer (a, c).
    expect(messages.map((message) => message.type)).toEqual(["thread.rows", "thread.rows"]);
    expect(timer.armedMs).toBe(COALESCE_MS);
    timer.fire();
    expect(messages.at(-1)).toEqual({
      type: "thread.stream",
      id: "t1",
      key: "live:reply1",
      part: 0,
      append: "lo, world",
    });
    expect(replica.shown("live:reply1")).toEqual([{ type: "text", markdown: "Hello, world" }]);
    expect(replica.dropped).toEqual([]);
  });

  it("flushes gathered deltas before it upserts the row (c) and the upsert carries all text (b)", () => {
    const { stream, messages, replica } = harness();
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "a" });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "b" });
    const before = messages.length;
    stream.handle({
      type: "thinkingDelta",
      ...base,
      replyId,
      part: 1,
      delta: "hm",
      redacted: false,
    });
    const sent = messages.slice(before);
    expect(sent.map((message) => message.type)).toEqual(["thread.stream", "thread.rows"]);
    const [, rows] = sent;
    expect(rows?.type === "thread.rows" && rows.upsert[0]).toMatchObject({
      kind: "live",
      parts: [
        { type: "text", markdown: "ab" },
        { type: "thinking", text: "hm" },
      ],
    });
    expect(replica.streamed.size).toBe(0);
  });

  it("keeps two text blocks in a row as two parts", () => {
    const { stream, replica, timer } = harness();
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "one" });
    stream.handle({ type: "textDelta", ...base, replyId, part: 1, delta: "two" });
    stream.handle({ type: "textDelta", ...base, replyId, part: 1, delta: "!" });
    timer.fire();
    expect(replica.shown("live:reply1")).toEqual([
      { type: "text", markdown: "one" },
      { type: "text", markdown: "two!" },
    ]);
  });

  it("drops a delta for a part that skips an index instead of streaming into a missing part", () => {
    const { stream, replica, messages } = harness();
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 3, delta: "lost" });
    stream.flush();
    expect(messages.every((message) => message.type === "thread.rows")).toBe(true);
    expect(replica.dropped).toEqual([]);
  });

  it("swaps the live row for the saved row in one message, then marks the turn end", () => {
    const { stream, messages, replica } = harness();
    const entry = {
      kind: "assistant",
      key: EntryKeySchema.parse("e1"),
      at: 7,
      parts: [{ type: "text", markdown: "done" }],
    } as const;
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "done" });
    stream.handle({ type: "replyEnded", ...base, replyId, entry });
    const swap = messages.at(-1);
    expect(swap).toMatchObject({
      type: "thread.rows",
      remove: ["live:reply1"],
      upsert: [{ kind: "assistant", key: "e1", turnEnd: false }],
    });
    stream.handle({ type: "turnEnded", ...base, outcome: { kind: "completed" } });
    expect(replica.sorted()).toMatchObject([
      { kind: "assistant", key: "e1", turnEnd: true, usage: null },
    ]);
  });

  it("shows a retry on the live row, or on a placeholder when no reply is open", () => {
    const { stream, replica } = harness();
    stream.handle({ type: "retrying", ...base, attempt: 1, error: "overloaded" });
    expect(replica.sorted()).toMatchObject([
      { kind: "live", key: "live:turn1", retry: { attempt: 1, error: "overloaded" } },
    ]);
    stream.handle({ type: "replyStarted", ...base, replyId });
    expect([...replica.rows.keys()]).toEqual(["live:reply1"]);
    expect(replica.rows.get("live:reply1")).not.toHaveProperty("retry");
    stream.handle({ type: "retrying", ...base, attempt: 2, error: "overloaded" });
    expect(replica.rows.get("live:reply1")).toMatchObject({ retry: { attempt: 2 } });
  });

  it("gives the turn's last reply the turn's wall time when it has a clock (F50)", () => {
    let now = 1_000;
    const { stream, replica } = harness({ clock: () => now });
    const requestId = RequestIdSchema.parse("r1");
    stream.handle({ type: "turnStarted", ...base, requestId });
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "Hi" });
    now = 3_500;
    stream.handle({
      type: "replyEnded",
      ...base,
      replyId,
      entry: {
        kind: "assistant",
        key: EntryKeySchema.parse("a1"),
        parts: [{ type: "text", markdown: "Hi" }],
      },
    });
    expect(replica.rows.get("a1")).not.toHaveProperty("durationMs");
    stream.handle({ type: "turnEnded", ...base, outcome: { kind: "completed" } });
    expect(replica.rows.get("a1")).toMatchObject({ turnEnd: true, durationMs: 2_500 });
  });

  it("upserts a failure row for a failed turn, retryable from the capability, and clears it on the next turn", () => {
    for (const retry of [true, false]) {
      const { stream, replica } = harness({ retry });
      stream.handle({ type: "replyStarted", ...base, replyId });
      stream.handle({ type: "turnEnded", ...base, outcome: { kind: "failed", message: "boom" } });
      expect(replica.sorted()).toMatchObject([
        {
          kind: "failure",
          key: "failure:turn1",
          text: "The turn failed: boom",
          retryable: retry,
        },
      ]);
      stream.handle({
        type: "turnStarted",
        sessionId,
        turnId: TurnIdSchema.parse("turn2"),
        requestId: RequestIdSchema.parse("r2"),
      });
      expect(replica.rows.size).toBe(0);
    }
  });
});

describe("LiveStream: tool output", () => {
  const call = {
    type: "toolCall",
    id: "c1",
    name: "bash",
    kind: "shell",
    paths: [],
    argsSummary: "pnpm test",
    args: {},
    status: "running",
  } as const satisfies AssistantPart;

  function running() {
    const h = harness();
    h.stream.handle({ type: "replyStarted", ...base, replyId });
    h.stream.handle({ type: "toolCallStarted", ...base, replyId, part: 0, call });
    return h;
  }
  const out = (delta: string): HarnessEvent => ({
    type: "toolCallUpdated",
    ...base,
    callId: "c1",
    outputDelta: delta,
  });

  it("appends a continuation, coalesced", () => {
    const { stream, replica, timer, messages } = running();
    stream.handle(out("a\nb"));
    stream.handle(out("\nc"));
    timer.fire();
    stream.handle(out("\nd"));
    timer.fire();
    const outputs = messages.filter((message) => message.type === "thread.toolOutput");
    expect(outputs).toMatchObject([
      { append: "a\nb\nc", replace: false, droppedLines: 0 },
      { append: "\nd", replace: false, droppedLines: 0 },
    ]);
    expect(replica.toolOutput.get("c1")).toEqual({ text: "a\nb\nc\nd", droppedLines: 0 });
  });

  it("replaces when the tail slides, and counts the lines cut from the front", () => {
    const { stream, replica, timer, messages } = running();
    const lines = Array.from({ length: TOOL_TAIL_MAX_LINES }, (_, index) => `l${index}`);
    stream.handle(out(lines.join("\n")));
    timer.fire();
    stream.handle(out("\nextra"));
    timer.fire();
    const outputs = messages.filter((message) => message.type === "thread.toolOutput");
    expect(outputs[1]).toMatchObject({ replace: true, droppedLines: 1 });
    const shown = replica.toolOutput.get("c1");
    expect(shown?.droppedLines).toBe(1);
    expect(shown?.text.split("\n")).toEqual([...lines.slice(1), "extra"]);
  });

  it("sends tool output before the row upsert that ends the call", () => {
    const { stream, messages } = running();
    stream.handle(out("x"));
    const before = messages.length;
    stream.handle({
      type: "toolCallEnded",
      ...base,
      call: { ...call, status: "done", result: { text: "x", images: [] } },
    });
    expect(messages.slice(before).map((message) => message.type)).toEqual([
      "thread.toolOutput",
      "thread.rows",
    ]);
  });
});

describe("LiveStream: a turn of several replies, in pi's event order", () => {
  const usage = { model: "m", input: 10, output: 5, cacheRead: null, cacheWrite: null };
  const runningCall = {
    type: "toolCall",
    id: "c1",
    name: "read",
    kind: "read",
    paths: ["src/a.ts"],
    argsSummary: "src/a.ts",
    args: { path: "src/a.ts" },
    status: "running",
  } as const satisfies AssistantPart;
  const doneCall = {
    ...runningCall,
    status: "done",
    result: { text: "line 1", images: [] },
  } as const satisfies AssistantPart;
  const reply2 = ReplyIdSchema.parse("reply2");
  const userEntry = {
    kind: "user",
    key: EntryKeySchema.parse("u1"),
    parts: [{ type: "text", markdown: "go" }],
  } as const;
  const firstKey = EntryKeySchema.parse("a1");
  const secondKey = EntryKeySchema.parse("a2");
  const firstSaved = (call: AssistantPart) =>
    ({
      kind: "assistant",
      key: firstKey,
      parts: [{ type: "text", markdown: "Reading." }, call],
    }) as const;
  const secondSaved = {
    kind: "assistant",
    key: secondKey,
    parts: [{ type: "text", markdown: "Done." }],
  } as const;

  /** Reply 1 with a call, saved while the call still runs; then the tool runs, then reply 2. */
  function firstReplyThenTool(h: ReturnType<typeof harness>): void {
    const { stream } = h;
    stream.handle({ type: "turnStarted", ...base, requestId: RequestIdSchema.parse("r1") });
    stream.handle({
      type: "userMessage",
      ...base,
      requestId: RequestIdSchema.parse("r1"),
      parts: userEntry.parts,
      entry: userEntry,
    });
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "textDelta", ...base, replyId, part: 0, delta: "Reading." });
    stream.handle({ type: "toolCallStarted", ...base, replyId, part: 1, call: runningCall });
    stream.handle({ type: "replyEnded", ...base, replyId, entry: firstSaved(runningCall) });
  }

  function finishTurn(h: ReturnType<typeof harness>): void {
    const { stream } = h;
    stream.handle({ type: "replyStarted", ...base, replyId: reply2 });
    stream.handle({ type: "textDelta", ...base, replyId: reply2, part: 0, delta: "Done." });
    stream.handle({ type: "replyEnded", ...base, replyId: reply2, entry: secondSaved });
    stream.handle({ type: "usage", ...base, usage });
    stream.handle({ type: "turnEnded", ...base, outcome: { kind: "completed" } });
    stream.flush();
  }

  const finalEntries = [
    userEntry,
    firstSaved(doneCall),
    secondSaved,
    { kind: "usage", key: EntryKeySchema.parse("us1"), usage },
  ] as const;

  it("ends the turn on the last reply only, with the first reply's call finished", () => {
    const h = harness();
    firstReplyThenTool(h);
    h.stream.handle({ type: "toolCallUpdated", ...base, callId: "c1", outputDelta: "line 1" });
    h.stream.handle({ type: "toolCallEnded", ...base, call: doneCall });
    finishTurn(h);
    expect(h.replica.dropped).toEqual([]);
    expect(h.replica.sorted()).toEqual(
      rowsFromEntries({ entries: finalEntries, capabilities: capabilitiesWith([]) }),
    );
  });

  it("never sends a reply as the turn's end before the turn's last reply is saved", () => {
    const h = harness();
    firstReplyThenTool(h);
    h.stream.handle({ type: "toolCallEnded", ...base, call: doneCall });
    h.stream.handle({ type: "replyStarted", ...base, replyId: reply2 });
    h.stream.handle({ type: "replyEnded", ...base, replyId: reply2, entry: secondSaved });
    const first = h.messages
      .flatMap((message) => (message.type === "thread.rows" ? message.upsert : []))
      .filter((row) => row.kind === "assistant" && row.key === firstKey);
    expect(first.length).toBeGreaterThan(0);
    for (const row of first) expect(row).toMatchObject({ turnEnd: false });
  });

  it("keeps a swapped reply's call output flowing, and the call in its row after the swap", () => {
    const h = harness();
    firstReplyThenTool(h);
    h.stream.handle({ type: "toolCallUpdated", ...base, callId: "c1", outputDelta: "line" });
    h.stream.handle({ type: "toolCallUpdated", ...base, callId: "c1", outputDelta: " 1" });
    h.stream.flush();
    expect(h.replica.toolOutput.get("c1")).toEqual({ text: "line 1", droppedLines: 0 });
    h.stream.handle({ type: "toolCallEnded", ...base, call: doneCall });
    expect(h.replica.rows.get(firstKey)).toMatchObject({
      kind: "assistant",
      turnEnd: false,
      parts: [{ type: "text", markdown: "Reading." }, doneCall],
    });
  });

  it("a call that ends after the turn's last reply and usage still lands in its row", () => {
    const h = harness();
    firstReplyThenTool(h);
    finishTurn(h);
    h.stream.handle({ type: "toolCallEnded", ...base, call: doneCall });
    expect(h.replica.sorted()).toEqual(
      rowsFromEntries({ entries: finalEntries, capabilities: capabilitiesWith([]) }),
    );
  });
});

type ToolCallPart = Extract<AssistantPart, { type: "toolCall" }>;

describe("LiveStream: a subscriber that joins while a call runs", () => {
  const call = {
    type: "toolCall",
    id: "c1",
    name: "read",
    kind: "read",
    paths: ["src/a.ts"],
    argsSummary: "src/a.ts",
    args: { path: "src/a.ts" },
  } satisfies Omit<ToolCallPart, "status">;
  const done: ToolCallPart = { ...call, status: "done", result: { text: "x", images: [] } };
  const user = {
    kind: "user",
    key: EntryKeySchema.parse("u1"),
    parts: [{ type: "text", markdown: "go" }],
  } as const;
  const reply = { kind: "assistant", key: EntryKeySchema.parse("a1") } as const;

  function joined(status: "running" | "unanswered") {
    const replica = new Replica();
    const capabilities = capabilitiesWith([]);
    const saved = [user, { ...reply, parts: [{ ...call, status }] }];
    const rows = rowsFromEntries({ entries: saved, capabilities });
    replica.apply({ type: "thread.rows", id: "t1", upsert: rows, remove: [] });
    const stream = new LiveStream({
      threadId: "t1",
      capabilities,
      nextSeq: saved.length,
      saved,
      emit: (message) => replica.apply(message),
    });
    return { replica, stream, capabilities };
  }

  // `unanswered`: the call ended between the read of the file and the check of what runs.
  it.each(["running", "unanswered"] as const)(
    "puts the result into the saved reply that read %s",
    (status) => {
      const { replica, stream } = joined(status);
      stream.handle({ type: "toolCallEnded", ...base, call: done });
      expect(replica.shown("a1")).toEqual([done]);
      expect(replica.sorted()).toHaveLength(2);
    },
  );

  it("ends as the saved transcript does", () => {
    const { replica, stream, capabilities } = joined("running");
    const last = {
      kind: "assistant",
      key: EntryKeySchema.parse("a2"),
      parts: [{ type: "text", markdown: "Done." }],
    } as const;
    expect(replica.rows.get("a1")).toMatchObject({ turnEnd: false });
    stream.handle({ type: "toolCallEnded", ...base, call: done });
    stream.handle({ type: "replyStarted", ...base, replyId });
    stream.handle({ type: "replyEnded", ...base, replyId, entry: last });
    stream.handle({ type: "turnEnded", ...base, outcome: { kind: "completed" } });
    expect(replica.sorted()).toEqual(
      rowsFromEntries({ entries: [user, { ...reply, parts: [done] }, last], capabilities }),
    );
  });
});

describe("LiveStream: replay of a fake harness turn", () => {
  const usage = { model: "fake", input: 10, output: 5, cacheRead: null, cacheWrite: null };
  const read = {
    kind: "toolCall",
    name: "read",
    toolKind: "read",
    paths: ["src/a.ts"],
    args: { path: "src/a.ts" },
    output: "line 1\nline 2",
  } as const;

  /** Feeds the stream the session's events, each text delta cut into small pieces. */
  async function replay(args: {
    readonly script: Parameters<Awaited<ReturnType<typeof fakeSession>>["harness"]["script"]>[0];
    readonly drive: (session: Awaited<ReturnType<typeof fakeSession>>) => Promise<void>;
  }) {
    const session = await fakeSession();
    session.harness.script(args.script);
    const { stream, replica, timer } = harness();
    /** What the screen showed just before each swap, with what the harness saved. */
    const checked: { shown: unknown; saved: unknown }[] = [];
    const feed = (event: HarnessEvent): void => {
      if (event.type === "replyEnded") {
        // Just before the swap, the screen shows exactly the text the harness saved.
        stream.flush();
        checked.push({ shown: replica.shown(`live:${event.replyId}`), saved: event.entry.parts });
      }
      if (event.type === "textDelta" || event.type === "thinkingDelta") {
        for (let at = 0; at < event.delta.length; at += 3) {
          stream.handle({ ...event, delta: event.delta.slice(at, at + 3) });
        }
        return;
      }
      stream.handle(event);
      if (timer.armed && event.type === "toolCallUpdated") timer.fire();
    };
    session.log.events.length = 0;
    const subscription = session.harness.subscribe({
      sessionId: session.sessionId,
      listener: feed,
    });
    if (!subscription.ok) throw new Error("subscribe failed");
    await args.drive(session);
    stream.flush();
    const saved = rowsFromEntries({
      entries: await session.transcript(),
      capabilities: session.capabilities,
    });
    return { replica, saved, checked };
  }

  it("matches the saved transcript after a multi-reply turn with a tool call and usage", async () => {
    const { replica, saved, checked } = await replay({
      script: [
        {
          steps: [
            { kind: "thinking", text: "Let me look at the file." },
            { kind: "text", text: "Reading it now." },
            read,
            { kind: "text", text: "It is empty." },
          ],
          usage,
        },
      ],
      drive: (session) => session.runTurn("what is in a.ts?", "r1"),
    });
    expect(checked.length).toBe(1);
    for (const { shown, saved: savedParts } of checked) expect(shown).toEqual(savedParts);
    expect(replica.dropped).toEqual([]);
    expect(replica.sorted()).toEqual(saved);
    expect(saved.at(-1)).toMatchObject({ kind: "assistant", turnEnd: true, usage });
    // No live row is left behind (d).
    expect(replica.sorted().some((row) => row.kind === "live")).toBe(false);
  });

  it("matches the saved transcript when a steer splits the turn and no usage is reported", async () => {
    const { replica, saved, checked } = await replay({
      script: [
        {
          steps: [
            { kind: "text", text: "First answer." },
            { kind: "hold" },
            { kind: "text", text: "Second." },
          ],
          usage: null,
        },
      ],
      drive: async (session) => {
        const started = await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: RequestIdSchema.parse("r1"),
          parts: [{ type: "text", markdown: "go" }],
          whenBusy: "followUp",
        });
        if (!started.ok) throw new Error("deliver failed");
        await session.log.waitFor("textDelta");
        await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: RequestIdSchema.parse("r2"),
          parts: [{ type: "text", markdown: "also this" }],
          whenBusy: "steer",
        });
        session.harness.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded");
      },
    });
    expect(checked.length).toBe(2);
    for (const { shown, saved: savedParts } of checked) expect(shown).toEqual(savedParts);
    expect(replica.dropped).toEqual([]);
    expect(replica.sorted()).toEqual(saved);
    expect(saved.map((row) => row.kind)).toEqual(["user", "assistant", "user", "assistant"]);
  });
});
