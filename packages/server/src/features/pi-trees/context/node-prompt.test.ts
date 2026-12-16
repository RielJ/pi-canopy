import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { beforeEach, describe, expect, it } from "vitest";
import {
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import { JournalDocs, treeDoc } from "@/features/journal/node-messages/node-message-docs";
import { childKey, type PiChild, PiChildDocs } from "../children/children";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { MAX_ROSTER, readNodePrompt, renderNodePrompt } from "./node-prompt";

const node = (id: string, parentId: string | undefined, role: ThreadRole, title = id) => ({
  id,
  treeId: "h",
  parentId,
  projectId: "p1",
  title,
  role,
});

const child = (parentId: string, order: number, dependsOn: string[] = []): PiChild => ({
  parentId,
  title: "x",
  brief: `brief ${order}`,
  dependsOn,
  state: "started",
  order,
});

const report = (id: string, nodeId: string, at: number, text: string) => ({
  id: `report:${id}`,
  rootId: "h",
  nodeId,
  at,
  type: "send" as const,
  to: { kind: "parent" as const },
  text,
  delivered: true as const,
});

describe("readNodePrompt", () => {
  let store: MemoryTreeStore;

  beforeEach(async () => {
    store = memoryTreeStore();
    store.addNode(node("h", undefined, "feature_head", "Add login"));
    store.addNode(node("a", "h", "feature_build", "Schema"));
    store.addNode(node("b", "h", "feature_build", "Routes"));
    store.addNode(node("s", "h", "sub_head", "UI"));
    store.addNode(node("s1", "s", "plain_discuss", "Copy"));
    await store.transact(async (tx) => {
      await tx.put(PiChildDocs, childKey("h", "a"), child("h", 0));
      await tx.put(PiChildDocs, childKey("h", "b"), {
        ...child("h", 1, ["a"]),
        ownsGranted: ["src/routes"],
      });
      await tx.put(PiChildDocs, childKey("h", "s"), child("h", 2));
      await tx.put(PiChildDocs, childKey("h", "s1"), child("s", 3));
      await tx.put(JournalDocs, treeDoc("h", "report:1"), report("1", "a", 10, "old"));
      await tx.put(JournalDocs, treeDoc("h", "report:2"), report("2", "a", 20, "tables made"));
      await tx.put(PiGitDocs, gitKey("h", "h"), {
        repoPath: "/repo",
        branch: "feat/login",
        mergeInto: "main",
      });
      await tx.put(PiGitDocs, gitKey("h", "b"), {
        repoPath: "/repo",
        branch: "feat/login-b",
        worktree: { path: "/wt/b", base: "feat/login", startSha: "abc1234" },
      });
    });
  });

  it("tells the HEAD it leads, lists every node below it, and names the merge target", async () => {
    const text = await readNodePrompt(store, { nodeId: "h", cwd: "/repo" });
    expect(text).toBe(
      [
        "",
        "",
        '[canopy] You are node "Add login" (h), the HEAD of this tree. You lead it and report to the user. Tree: "Add login".',
        "Nodes below you:",
        '- "Schema" (a), under "Add login"',
        '- "Routes" (b), under "Add login"',
        '- "UI" (s), under "Add login"',
        '- "Copy" (s1), under "UI"',
        "Workspace: /repo, on branch feat/login. The user merges it into main.",
        "Split work into child nodes with propose_children; each starts once the nodes it depends on are done, and reports back to you. list_nodes shows their states. When the tree's work is done, tell the user with report. Ask a node with ask; answer a node's question with reply. Ask the user with ask_user.",
      ].join("\n"),
    );
  });

  it("gives a build child its brief, owns, worktree and its dependency's latest report", async () => {
    const text = await readNodePrompt(store, { nodeId: "b", cwd: "/wt/b" });
    expect(text?.split("\n").slice(2, 7)).toStrictEqual([
      '[canopy] You are node "Routes" (b), a build node below "Add login" (h). Tree: "Add login".',
      "Brief: brief 1",
      "You own: src/routes.",
      'Depends on: "Schema" (a); each is done.',
      'Report from "Schema": tables made',
    ]);
    expect(text).toContain("Workspace: the worktree /wt/b, on branch feat/login-b");
    expect(text).toContain("your commits land on feat/login.");
  });

  it("tells a discuss node it changes no files, and a sub-head only lists its own subtree", async () => {
    const discuss = await readNodePrompt(store, { nodeId: "s1", cwd: "/repo" });
    expect(discuss).toContain('a discuss node below "UI" (s). You read and answer');
    expect(discuss).toContain("Workspace: /repo. Your tools only read here");
    const sub = await readNodePrompt(store, { nodeId: "s", cwd: "/repo" });
    expect(sub).toContain('Nodes below you:\n- "Copy" (s1), under "UI"\nWorkspace');
  });

  it("is byte-stable across reads while the tree holds still", async () => {
    const first = await readNodePrompt(store, { nodeId: "b", cwd: "/wt/b" });
    await store.transact((tx) =>
      tx.put(PiChildDocs, childKey("h", "a"), { ...child("h", 0), state: "done" }),
    );
    expect(await readNodePrompt(store, { nodeId: "b", cwd: "/wt/b" })).toBe(first);
  });

  it("gives nothing for an unknown node", async () => {
    expect(await readNodePrompt(store, { nodeId: "zz", cwd: undefined })).toBeUndefined();
  });
});

describe("renderNodePrompt", () => {
  it("caps the roster and counts the rest", () => {
    const below = Array.from({ length: MAX_ROSTER + 3 }, (_, index) => ({
      id: `n${index}`,
      title: `t${index}`,
      parentTitle: "H",
    }));
    const text = renderNodePrompt({
      node: { id: "h", title: "H", role: "plain_root" },
      treeTitle: "H",
      cwd: undefined,
      dependencies: [],
      below,
    });
    expect(text).toContain(`- "t${MAX_ROSTER - 1}"`);
    expect(text).not.toContain(`- "t${MAX_ROSTER}"`);
    expect(text).toContain("- and 3 more; list_nodes shows them all.");
  });
});
