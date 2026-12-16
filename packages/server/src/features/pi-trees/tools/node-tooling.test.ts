import { LIST_NODES_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { PROPOSE_CHILDREN_TOOL_NAME } from "@pi-canopy/shared/threads/propose-children";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryNodeEngine } from "@/features/engine/ports/testing/memory-ports";
import { ToolRouter } from "@/features/engine/tools/tool-router";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteToolCallLog } from "../tool-call-log";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { type NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { piNodeTooling } from "./node-tooling";
import { REQUEST_TOOL_NAME, SUBAGENT_TOOLS } from "./request-tool";
import { createPiToolList } from "./tool-list";

let store: Store;
let rows: TreeRows;
let trees: ReturnType<typeof sqliteTreeStore>;
let tooling: ReturnType<typeof piNodeTooling>;
let head: NodeRow;
let leaf: NodeRow;
let approvals: string[];
let pushed: string[];

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  trees = sqliteTreeStore({ store, rows, now: () => 1 });
  const list = createPiToolList({ tasks: () => [] });
  approvals = [];
  pushed = [];
  const router = new ToolRouter({
    store: trees,
    engine: memoryNodeEngine(),
    log: sqliteToolCallLog({ store, trees, now: () => 1 }),
    toolsFor: (node) => list.canopyTools(node.role),
    approve: async ({ request }) => {
      approvals.push(request.detail ?? "");
      return { approved: true };
    },
  });
  tooling = piNodeTooling({
    list,
    router: () => router,
    docs: trees,
    now: () => 1,
    pushPolicy: async (nodeId) => {
      pushed.push(nodeId);
    },
  });
  const created = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Head", cwd: "/repo" },
  });
  head = created.root;
  const [child] = rows.addNodes(created.tree.id, [
    { parentId: head.id, role: "feature_build", title: "Leaf", cwd: "/repo/wt" },
  ]);
  if (child === undefined) throw new Error("leaf not added");
  leaf = child;
});

afterEach(() => store.close());

const toolCall = (name: string, toolCallId: string, args: unknown) => ({
  sessionKey: "k",
  toolCallId,
  name,
  args,
});
const text = (result: { content: readonly { type: string; text?: string }[] }) =>
  result.content.map((part) => part.text ?? "").join("");
const resultCount = () =>
  z.object({ n: z.int() }).parse(store.db.prepare("SELECT count(*) AS n FROM tool_results").get())
    .n;

describe("pi node tooling", () => {
  it("offers a node its role's tools and hides subagents below the HEAD", async () => {
    const names = (row: NodeRow) => tooling.tools(row).map((tool) => tool.name);
    expect(names(head)).toEqual(expect.arrayContaining([PROPOSE_CHILDREN_TOOL_NAME, "report"]));
    expect(names(leaf)).not.toContain(PROPOSE_CHILDREN_TOOL_NAME);
    expect(names(leaf)).toContain("report");
    expect(await tooling.policy(head)).toMatchObject({ root: "/repo", hiddenTools: [] });
    expect(await tooling.policy(leaf)).toMatchObject({
      root: "/repo/wt",
      hiddenTools: [...SUBAGENT_TOOLS],
    });
    expect((await tooling.policy(leaf))?.git).toBeUndefined();

    // A build node with its own worktree is held to its branch.
    await trees.transact((tx) =>
      tx.put(PiGitDocs, gitKey(head.id, leaf.id), {
        repoPath: "/repo",
        branch: "pi-canopy/leaf-abc123",
        worktree: { path: "/repo/wt", base: "canopy/feat-x", startSha: "a".repeat(40) },
      }),
    );
    expect((await tooling.policy(leaf))?.git).toEqual({
      baseBranch: "canopy/feat-x",
      nodeBranch: "pi-canopy/leaf-abc123",
    });
  });

  it("runs a node's canopy.tool call through the router and logs it", async () => {
    const tool = tooling.handler(head).tool;
    if (tool === undefined) throw new Error("no tool handler");
    const signal = new AbortController().signal;

    const listed = await tool(toolCall(LIST_NODES_TOOL_NAME, "c1", {}), signal);
    expect(listed.isError).toBe(false);
    expect(text(listed)).toContain("Leaf");
    expect(resultCount()).toBe(1);

    const refused = await tooling
      .handler(leaf)
      .tool?.(toolCall(PROPOSE_CHILDREN_TOOL_NAME, "c2", { children: [] }), signal);
    expect(refused?.isError).toBe(true);
    expect(text(refused ?? { content: [] })).toContain("not available to a feature_build node");
  });

  it("turns the subagent tools on for a node once the user approves its request_tool", async () => {
    const names = (row: NodeRow) => tooling.tools(row).map((tool) => tool.name);
    expect(names(head)).not.toContain(REQUEST_TOOL_NAME);
    expect(names(leaf)).toContain(REQUEST_TOOL_NAME);
    const tool = tooling.handler(leaf).tool;
    if (tool === undefined) throw new Error("no tool handler");
    const signal = new AbortController().signal;
    const args = { tool: "subagent", reason: "needs a long isolated search" };

    const granted = await tool(toolCall(REQUEST_TOOL_NAME, "r1", args), signal);
    expect(granted.isError).toBe(false);
    expect(approvals).toEqual(["subagent: needs a long isolated search"]);
    expect(pushed).toEqual([leaf.id]);
    expect((await tooling.policy(leaf))?.hiddenTools).toEqual([]);

    // Asking again changes nothing and asks no one.
    const again = await tool(toolCall(REQUEST_TOOL_NAME, "r2", args), signal);
    expect(text(again)).toContain("already available");
    expect(approvals).toHaveLength(1);
  });
});
