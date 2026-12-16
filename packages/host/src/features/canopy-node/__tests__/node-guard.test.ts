import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodePolicy } from "@/features/protocol/messages";
import { checkToolCall, toolArguments } from "../node-guard";

const base = mkdtempSync(join(tmpdir(), "canopy-guard-"));
const root = join(base, "worktree");
const outside = join(base, "elsewhere");
const docs = join(base, "docs");
mkdirSync(join(root, ".git"), { recursive: true });
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(base, "worktree..sibling"), { recursive: true });
mkdirSync(outside, { recursive: true });
mkdirSync(docs, { recursive: true });
symlinkSync(outside, join(root, "escape"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const policy = (extra: Partial<NodePolicy> = {}): NodePolicy =>
  NodePolicy.parse({ root, writes: true, ...extra });

const check = (toolName: string, input: unknown, extra: Partial<NodePolicy> = {}) =>
  checkToolCall({ policy: policy(extra), cwd: root, toolName, input });

describe("toolArguments", () => {
  it("finds paths and commands at any depth, by key", () => {
    expect(
      toolArguments({
        files: [{ path: "a.ts", edits: [{ oldText: "path", newText: "x" }] }, { path: "b.ts" }],
        paths: ["c", "d"],
        command: "ls",
        pattern: "*.ts",
      }),
    ).toEqual({ paths: ["a.ts", "b.ts", "c", "d"], commands: ["ls"] });
  });
});

describe("checkToolCall", () => {
  it("refuses a hidden tool whatever its arguments", async () => {
    expect(await check("subagent", { task: "x" }, { hiddenTools: ["subagent"] })).toEqual({
      kind: "blocked",
      reason: "subagent is not available to this node",
    });
    expect(await check("subagent", { task: "x" })).toEqual({ kind: "allowed" });
  });

  it("allows a write inside the worktree", async () => {
    expect(await check("write", { path: "src/a.ts", content: "x" })).toEqual({ kind: "allowed" });
  });

  it("asks for edit_many when any file is outside the worktree", async () => {
    const decision = await check("edit_many", {
      files: [
        { path: "src/a.ts", edits: [] },
        { path: join(outside, "b.ts"), edits: [] },
      ],
    });
    expect(decision.kind).toBe("ask");
  });

  it("asks for service started in a folder outside the worktree", async () => {
    expect((await check("service", { action: "start", command: "x", cwd: outside })).kind).toBe(
      "ask",
    );
  });

  it("follows a symlink that leads out of the worktree", async () => {
    expect((await check("write", { path: "escape/new/file.ts", content: "" })).kind).toBe("ask");
  });

  it("treats a sibling whose name starts with the worktree's as outside", async () => {
    expect((await check("write", { path: "../worktree..sibling/x", content: "" })).kind).toBe(
      "ask",
    );
  });

  it("refuses the worktree's .git", async () => {
    expect((await check("edit", { path: ".git/config" })).kind).toBe("blocked");
  });

  it("refuses every write for a node that only reads", async () => {
    expect((await check("write", { path: "src/a.ts" }, { writes: false })).kind).toBe("blocked");
  });

  it("lets read tools read granted folders and asks elsewhere", async () => {
    const readable = { readable: [docs] };
    expect((await check("read_ranges", { files: [{ path: docs }] }, readable)).kind).toBe(
      "allowed",
    );
    expect((await check("read", { path: join(outside, "x") }, readable)).kind).toBe("ask");
  });

  it("resolves @ and file:// paths the way pi does", async () => {
    expect((await check("write", { path: `@${outside}/x` })).kind).toBe("ask");
    expect((await check("write", { path: `file://${outside}/x` })).kind).toBe("ask");
  });

  it("applies the first command rule that matches", async () => {
    const commands = [
      { pattern: "^git push", action: "block" as const, reason: "no pushes from a node" },
      { pattern: "rm -rf", action: "ask" as const, reason: "deletes files" },
    ];
    expect(await check("bash", { command: "git push origin" }, { commands })).toEqual({
      kind: "blocked",
      reason: "no pushes from a node",
    });
    expect((await check("bash", { command: "rm -rf build" }, { commands })).kind).toBe("ask");
    expect((await check("bash", { command: "ls" }, { commands })).kind).toBe("allowed");
  });

  it("runs commands through the git guard when the policy sets git", async () => {
    const git = { baseBranch: "main", nodeBranch: "canopy/t1-api" };
    const pushed = await check("bash", { command: "cd x && env git push origin" }, { git });
    expect(pushed.kind).toBe("blocked");
    expect((await check("bash", { command: "git switch main" }, { git })).kind).toBe("blocked");
    expect((await check("bash", { command: "git remote add x y" }, { git })).kind).toBe("ask");
    expect((await check("bash", { command: "git commit -m x" }, { git })).kind).toBe("allowed");
    // Without git rules a push is the policy's business only.
    expect((await check("bash", { command: "git push" })).kind).toBe("allowed");
  });

  it("keeps a git ask when a path in the same call is fine, and lets a blocked path win", async () => {
    const git = { nodeBranch: "canopy/t1-api" };
    const input = { command: "git remote add x y", cwd: join(root, "src") };
    expect((await check("bash", input, { git })).kind).toBe("ask");
    const intoGit = { command: "git remote add x y", cwd: join(root, ".git") };
    expect((await check("bash", intoGit, { git })).kind).toBe("blocked");
  });

  it("rejects a policy whose command pattern is not a regex", () => {
    expect(
      NodePolicy.safeParse({
        root,
        writes: true,
        commands: [{ pattern: "(", action: "block", reason: "x" }],
      }).success,
    ).toBe(false);
  });
});
