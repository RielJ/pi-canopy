import { describe, expect, it } from "vitest";
import { TranscriptRowSchema, type TranscriptRow } from "../transcript-rows";

const base = { seq: 1 };

const samples: Record<TranscriptRow["kind"], unknown> = {
  user: {
    ...base,
    key: "u:1",
    kind: "user",
    at: 1,
    parts: [{ type: "text", markdown: "hi" }],
    forkable: true,
  },
  assistant: {
    ...base,
    key: "a:1",
    kind: "assistant",
    at: 2,
    parts: [
      { type: "text", markdown: "ok" },
      {
        type: "toolCall",
        id: "c1",
        name: "bash",
        kind: "shell",
        paths: [],
        argsSummary: "pnpm test",
        args: { command: "pnpm test", flags: [1, null, true] },
        status: "done",
      },
    ],
    end: "done",
    turnEnd: true,
    usage: null,
    forkable: false,
  },
  notice: { ...base, key: "n:1", kind: "notice", notice: "compaction", text: "Compacted" },
  gap: { ...base, key: "g:1", kind: "gap", before: "a:1", after: "a:9" },
  earlier: { ...base, key: "e:1", kind: "earlier", before: "u:1" },
  live: { ...base, key: "l:1", kind: "live", parts: [{ type: "text", markdown: "typ" }] },
  queued: { ...base, key: "q:1", kind: "queued", mode: "steer", text: "wait", imageCount: 0 },
  failure: { ...base, key: "f:1", kind: "failure", text: "boom", retryable: true },
  milestone: { ...base, key: "m:1", kind: "milestone", rootId: "r1", title: "T", text: "done" },
  synthesis: {
    ...base,
    key: "s:1",
    kind: "synthesis",
    text: "merged",
    branches: [{ threadId: "t2", title: "b", outcome: "done", summary: "s" }],
  },
  pulled: {
    ...base,
    key: "p:1",
    kind: "pulled",
    via: "pull",
    fromThreadId: "t3",
    title: "x",
    summary: "y",
  },
  changedFiles: {
    ...base,
    key: "cf:1",
    kind: "changedFiles",
    at: 3,
    files: [{ path: "src/auth.ts", landedBy: { threadId: "t4", number: 4 } }, { path: "a.ts" }],
  },
  reviewBatch: {
    ...base,
    key: "rb:1",
    kind: "reviewBatch",
    at: 4,
    comments: [
      { path: "src/a.ts", side: "new", line: 3, quote: "x()", text: "Why?" },
      {
        path: "src/b.ts",
        side: "old",
        line: 7,
        endLine: 9,
        quote: "y",
        text: "Keep",
        changedInTurn: 2,
      },
    ],
  },
};

describe("TranscriptRowSchema", () => {
  it.each(Object.entries(samples))("parses a %s row and keeps its kind", (kind, sample) => {
    const parsed = TranscriptRowSchema.parse(sample);
    expect(parsed.kind).toBe(kind);
  });

  it("covers all 13 kinds", () => {
    expect(Object.keys(samples)).toHaveLength(13);
  });

  it("rejects a changedFiles row with no files", () => {
    const empty = { ...(samples.changedFiles as object), files: [] };
    expect(TranscriptRowSchema.safeParse(empty).success).toBe(false);
  });

  it("rejects a reviewBatch comment whose range ends before it starts or has a bad side", () => {
    const comment = { path: "a.ts", side: "new", line: 5, quote: "", text: "t" };
    const row = (c: object) => ({ ...(samples.reviewBatch as object), comments: [c] });
    expect(TranscriptRowSchema.safeParse(row({ ...comment, endLine: 4 })).success).toBe(false);
    expect(TranscriptRowSchema.safeParse(row({ ...comment, side: "left" })).success).toBe(false);
    expect(TranscriptRowSchema.safeParse(row({ ...comment, endLine: 5 })).success).toBe(true);
  });

  it("rejects an unknown kind", () => {
    expect(TranscriptRowSchema.safeParse({ ...base, key: "x", kind: "entry" }).success).toBe(false);
  });

  it("validates a row against its own kind, not another's", () => {
    const failureShapedAsUser = { ...(samples.failure as object), kind: "user" };
    expect(TranscriptRowSchema.safeParse(failureShapedAsUser).success).toBe(false);
  });

  it("rejects a row without a key or seq", () => {
    const { key: _key, ...noKey } = samples.user as Record<string, unknown>;
    const { seq: _seq, ...noSeq } = samples.user as Record<string, unknown>;
    expect(TranscriptRowSchema.safeParse(noKey).success).toBe(false);
    expect(TranscriptRowSchema.safeParse(noSeq).success).toBe(false);
  });

  function assistantWithCall(call: Record<string, unknown>): unknown {
    const row = structuredClone(samples.assistant) as { parts: unknown[] };
    row.parts[1] = { ...(row.parts[1] as object), ...call };
    return row;
  }

  it.each(["read", "search", "shell", "edit", "write", "ask", "other"])(
    "accepts tool kind %s",
    (kind) => {
      expect(TranscriptRowSchema.safeParse(assistantWithCall({ kind })).success).toBe(true);
    },
  );

  it("rejects a tool call without a kind or paths, or with an unknown kind", () => {
    const row = structuredClone(samples.assistant) as { parts: Record<string, unknown>[] };
    const { kind: _kind, ...noKind } = row.parts[1] ?? {};
    const { paths: _paths, ...noPaths } = row.parts[1] ?? {};
    expect(TranscriptRowSchema.safeParse({ ...row, parts: [noKind] }).success).toBe(false);
    expect(TranscriptRowSchema.safeParse({ ...row, parts: [noPaths] }).success).toBe(false);
    expect(TranscriptRowSchema.safeParse(assistantWithCall({ kind: "bash" })).success).toBe(false);
  });

  it("keeps paths, patch and backgroundRunId on a tool call", () => {
    const parsed = TranscriptRowSchema.parse(
      assistantWithCall({
        kind: "edit",
        paths: ["src/app.ts"],
        patch: "--- a/src/app.ts\n+++ b/src/app.ts\n",
        backgroundRunId: "run-1",
      }),
    );
    const call = parsed.kind === "assistant" ? parsed.parts[1] : undefined;
    expect(call).toMatchObject({
      paths: ["src/app.ts"],
      patch: "--- a/src/app.ts\n+++ b/src/app.ts\n",
      backgroundRunId: "run-1",
    });
  });

  it("rejects non-JSON tool args", () => {
    const bad = structuredClone(samples.assistant) as { parts: { args?: unknown }[] };
    const call = bad.parts[1];
    if (call) call.args = { fn: () => 1 };
    expect(TranscriptRowSchema.safeParse(bad).success).toBe(false);
  });
});
