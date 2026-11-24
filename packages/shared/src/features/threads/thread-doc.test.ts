import { describe, expect, it } from "vitest";
import { ThreadDocSchema, type ThreadDoc } from "./thread-doc";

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
});
