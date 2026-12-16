import { describe, expect, it } from "vitest";
import {
  reopenCount,
  reopenStop,
  ThreadDocSchema,
  type ThreadDoc,
  type Verdict,
  type VerdictTag,
} from "../thread-doc";
import { isHeadLed } from "../thread-role";
import {
  threadAutoStart,
  threadDismissedTags,
  threadSuggestedTags,
  threadTags,
} from "../thread-fields";

const head = {
  kind: "head",
  title: "Root",
  rootId: "c1",
  parentId: null,
  forkGroupId: null,
  anchorEntryId: null,
  brief: null,
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  dependsOn: [],
  summary: null,
  dropReason: null,
  createdAt: 1,
  repo: { path: "/tmp/repo", baseBranch: "main", baseSha: "abc123" },
} satisfies ThreadDoc;

describe("ThreadDocSchema", () => {
  it("parses a head thread", () => {
    expect(ThreadDocSchema.parse(head)).toEqual(head);
  });

  it("rejects an unknown kind", () => {
    expect(ThreadDocSchema.safeParse({ ...head, kind: "branch" }).success).toBe(false);
  });

  it("parses a row from before W11 and reads the M5 fields as defaults", () => {
    const parsed = ThreadDocSchema.parse(head);
    expect(threadTags(parsed)).toEqual([]);
    expect(threadSuggestedTags(parsed)).toEqual([]);
    expect(threadDismissedTags(parsed)).toEqual([]);
    expect(threadAutoStart(parsed)).toBe(false);
  });

  it("reads a root without lead as plain and lead: head as head-led (FR-C1)", () => {
    expect(isHeadLed(ThreadDocSchema.parse(head))).toBe(false);
    const led = ThreadDocSchema.parse({ ...head, lead: "head" });
    expect(isHeadLed(led)).toBe(true);
    expect(ThreadDocSchema.safeParse({ ...head, lead: "driver" }).success).toBe(false);
  });

  it("parses tags, suggestions, autoStart and planId", () => {
    const row = {
      ...head,
      tags: ["api", "auth-flow"],
      suggestedTags: ["ui"],
      dismissedTags: ["misc"],
      autoStart: true,
      planId: "plan-1",
    } satisfies ThreadDoc;
    expect(ThreadDocSchema.parse(row)).toEqual(row);
  });

  it("rejects invalid stored tags", () => {
    expect(ThreadDocSchema.safeParse({ ...head, tags: ["Not Normal"] }).success).toBe(false);
    expect(ThreadDocSchema.safeParse({ ...head, tags: ["a", "a"] }).success).toBe(false);
    expect(ThreadDocSchema.safeParse({ ...head, suggestedTags: ["-x"] }).success).toBe(false);
    expect(ThreadDocSchema.safeParse({ ...head, autoStart: "yes" }).success).toBe(false);
  });
});

describe("reopenStop and reopenCount (thread-structure FR-R1, FR-R2, FR-G6)", () => {
  const verdicts = (...tags: VerdictTag[]): Verdict[] =>
    tags.map((tag, n) => ({ tag, feedback: "fix", at: n, requestId: `v${n}` }));

  it("lets the parent reopen twice with different tags", () => {
    expect(reopenStop(undefined)).toBeNull();
    expect(reopenStop(verdicts("tests", "scope"))).toBeNull();
    expect(reopenCount(verdicts("tests", "scope"))).toBe(2);
  });

  it("stops at the third verdict, and on a repeated tag first", () => {
    expect(reopenStop(verdicts("tests", "scope", "build"))).toBe("reopen_cap");
    expect(reopenStop(verdicts("tests", "tests"))).toBe("looping");
    expect(reopenCount(verdicts("tests", "scope", "build"))).toBe(2);
    expect(reopenCount(verdicts("tests", "tests"))).toBe(1);
    expect(reopenCount(undefined)).toBe(0);
  });
});
