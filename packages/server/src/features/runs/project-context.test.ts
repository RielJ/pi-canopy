import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { renderProjectContext, threadCwd } from "./project-context";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "head",
    title: "Root",
    rootId: "root",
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
    createdAt: 0,
    ...overrides,
  };
}

const repo = { path: "/repo", baseBranch: "main", baseSha: "abc123" };
const build = { worktree: "/worktrees/node", branch: "canopy/node", startSha: "abc123" };

function lookupOf(docs: Record<string, ThreadDoc>) {
  return (id: string) => Promise.resolve(docs[id]);
}

describe("threadCwd", () => {
  it("is the thread's own worktree when it builds", async () => {
    const docs = {
      root: doc({ repo }),
      node: doc({ kind: "fork", parentId: "root", mode: "build", build }),
    };
    expect(await threadCwd("node", lookupOf(docs), () => Promise.resolve(true))).toBe(
      "/worktrees/node",
    );
  });

  it("is the root's repository once a Done build's worktree was removed", async () => {
    const docs = {
      root: doc({ repo }),
      node: doc({ kind: "fork", parentId: "root", mode: "build", build }),
    };
    expect(await threadCwd("node", lookupOf(docs), () => Promise.resolve(false))).toBe("/repo");
  });

  it("is the root's repository for a discuss thread, however deep", async () => {
    const docs = {
      root: doc({ repo }),
      a: doc({ kind: "fork", parentId: "root" }),
      b: doc({ kind: "fork", parentId: "a" }),
    };
    expect(await threadCwd("b", lookupOf(docs))).toBe("/repo");
  });

  it("is undefined for a thread with no repository above it", async () => {
    expect(await threadCwd("root", lookupOf({ root: doc() }))).toBeUndefined();
    expect(await threadCwd("missing", lookupOf({}))).toBeUndefined();
  });
});

describe("renderProjectContext", () => {
  it("renders the files the way pi does", () => {
    expect(
      renderProjectContext([
        { path: "/home/.pi/agent/AGENTS.md", content: "Global rules." },
        { path: "/repo/AGENTS.md", content: "Repo rules." },
      ]),
    ).toBe(
      "Project-specific instructions and guidelines:\n\n" +
        '<project_instructions path="/home/.pi/agent/AGENTS.md">\nGlobal rules.\n</project_instructions>\n\n' +
        '<project_instructions path="/repo/AGENTS.md">\nRepo rules.\n</project_instructions>',
    );
  });

  it("renders nothing without files", () => {
    expect(renderProjectContext([])).toBeUndefined();
  });
});
