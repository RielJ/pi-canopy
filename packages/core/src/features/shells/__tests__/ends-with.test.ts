import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { describe, expect, it } from "vitest";
import { endsWith } from "../ends-with";

const id = (value: string) => ThreadIdSchema.parse(value);
const NODES = [
  { id: id("head"), parentId: null, worktreePath: "/w/head" },
  { id: id("build"), parentId: id("head"), worktreePath: "/w/build" },
  { id: id("ask"), parentId: id("build"), worktreePath: null },
];
const nodesOf = (threadId: string | null, folder: string) =>
  endsWith({
    shell: { threadId: threadId === null ? null : id(threadId), folder },
    getThread: (wanted) => NODES.find((node) => node.id === wanted),
  });

describe("endsWith", () => {
  it.each([
    ["a node's own worktree", "build", "/w/build", ["build", "head"]],
    ["the worktree of the node above", "ask", "/w/build", ["build", "head"]],
    ["the head's worktree, from a node below", "ask", "/w/head", ["head"]],
    ["the project folder", "ask", "/repo", []],
    ["a shell of no session", null, "/repo", []],
    ["a removed session", "gone", "/w/gone", []],
  ])("%s", (_, threadId, folder, ids) => {
    expect(nodesOf(threadId, folder)).toEqual(ids);
  });
});
