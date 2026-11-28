import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import { describe, expect, it } from "vitest";
import { parseCheapReply, searchRecords, searchTerms } from "./cheap-answer";

const base = { rootId: "1", nodeId: "2", at: 1 };

const decision: JournalEntry = {
  ...base,
  id: "d1",
  type: "decision",
  decision: "Sessions expire after 30 minutes of idle time",
  reason: "matches the auth service token lifetime",
};
const commit: JournalEntry = {
  ...base,
  id: "c1",
  at: 2,
  type: "commit",
  sha: "abcdef1",
  files: ["src/auth/session.ts"],
  summary: "add session store",
};
const question: JournalEntry = {
  ...base,
  id: "q1",
  type: "question",
  askId: "a",
  kind: "code",
  to: { kind: "parent" },
  text: "how long do sessions last before expiry",
};

describe("searchTerms", () => {
  it("keeps paths and drops stop words and short words", () => {
    expect(searchTerms("How does src/auth/session.ts expire the session?")).toEqual({
      words: ["src", "auth", "session", "expire"],
      paths: ["src/auth/session.ts"],
    });
  });
});

describe("searchRecords", () => {
  it("finds a record with two of the question's words", () => {
    expect(searchRecords([decision, commit], "When do sessions expire?").map((e) => e.id)).toEqual([
      "d1",
    ]);
  });

  it("ranks a record naming a path from the question first", () => {
    expect(searchRecords([decision, commit], "What is in session.ts?").map((e) => e.id)).toEqual([
      "c1",
      "d1",
    ]);
  });

  it("finds nothing for a question no record touches", () => {
    expect(searchRecords([decision, commit], "Which color is the login button?")).toEqual([]);
  });

  it("reads only records, never questions or answers", () => {
    expect(searchRecords([question], "how long do sessions last before expiry")).toEqual([]);
  });
});

describe("parseCheapReply", () => {
  const records = [{ id: "d1", text: "…" }];

  it("accepts an answer quoting a known record", () => {
    expect(parseCheapReply('{"answer":"30 minutes idle.","source":"d1"}', records)).toEqual({
      kind: "answer",
      text: "30 minutes idle.",
      source: "d1",
    });
  });

  it("treats a null answer, an unknown source or no JSON as unknown", () => {
    expect(parseCheapReply('{"answer":null}', records)).toEqual({ kind: "unknown" });
    expect(parseCheapReply('{"answer":"x","source":"zz"}', records)).toEqual({ kind: "unknown" });
    expect(parseCheapReply('{"answer":"x"}', records)).toEqual({ kind: "unknown" });
    expect(parseCheapReply("I cannot tell.", records)).toEqual({ kind: "unknown" });
  });
});
