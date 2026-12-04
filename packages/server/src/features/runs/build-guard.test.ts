import { describe, expect, it } from "vitest";
import { checkBuildToolCall, offBranchWarning } from "./build-guard";

const target = { worktree: "/tmp/wt", baseBranch: "main" };

describe("checkBuildToolCall heavy test commands", () => {
  it("blocks a heavy test command with a pointer to run_check", async () => {
    const decision = await checkBuildToolCall({
      name: "bash",
      args: { command: "pnpm -s exec vitest run src/a.test.ts" },
      target,
    });
    expect(decision.kind).toBe("blocked");
    expect(decision.kind === "blocked" ? decision.reason : "").toContain("run_check");
    expect(decision.kind === "blocked" ? decision.reason : "").toContain("shared pi-check");
  });

  it("still reports a push as a push", async () => {
    const decision = await checkBuildToolCall({
      name: "bash",
      args: { command: "pnpm test && git push" },
      target,
    });
    expect(decision.kind === "blocked" ? decision.reason : "").toContain("Pushing");
  });

  it("allows other commands and honours a custom list", async () => {
    expect(
      await checkBuildToolCall({ name: "bash", args: { command: "pnpm run typecheck" }, target }),
    ).toEqual({ kind: "allowed" });
    const custom = await checkBuildToolCall({
      name: "bash",
      args: { command: "just ci" },
      target,
      heavyCommands: [["just", "ci"]],
    });
    expect(custom.kind).toBe("blocked");
  });
});

describe("checkBuildToolCall protected paths (tree-roles FR-S1, FR-S2, AC-10)", () => {
  const data = "/tmp/canopy-data";
  const inData = { worktree: `${data}/worktrees/r1/node`, baseBranch: "main" };
  const protectedPaths = ["/tmp/canopy-config", data, "/tmp/agent/auth.json"];
  const decide = (name: string, args: Record<string, unknown>) =>
    checkBuildToolCall({ name, args, target: inData, protectedPaths });

  it("refuses read, write and edit of auth.json and the data dir", async () => {
    expect((await decide("read", { path: "/tmp/agent/auth.json" })).kind).toBe("blocked");
    expect((await decide("write", { path: `${data}/harness.sqlite` })).kind).toBe("blocked");
    expect((await decide("edit", { path: "/tmp/canopy-config/models.json" })).kind).toBe("blocked");
  });

  it("refuses a bash command that names a protected path", async () => {
    const cat = await decide("bash", { command: "cat /tmp/agent/auth.json" });
    expect(cat.kind).toBe("blocked");
    expect(cat.kind === "blocked" ? cat.reason : "").toContain("protected path");
    expect((await decide("bash", { command: `ls '${data}/worktrees'` })).kind).toBe("blocked");
  });

  it("allows the node's own worktree, though it lives in the data dir", async () => {
    expect(await decide("read", { path: "src/a.ts" })).toEqual({ kind: "allowed" });
    expect(await decide("write", { path: `${inData.worktree}/src/a.ts` })).toEqual({
      kind: "allowed",
    });
    expect(await decide("bash", { command: `ls ${inData.worktree}/src && pnpm lint` })).toEqual({
      kind: "allowed",
    });
  });
});

describe("offBranchWarning", () => {
  const input = { worktree: "/tmp/wt", nodeBranch: "canopy/parser" };

  it("is silent while HEAD is on the node's branch", async () => {
    expect(
      await offBranchWarning(input, async () => ({ kind: "ok", stdout: "canopy/parser" })),
    ).toBeUndefined();
  });

  it("names the branch the worktree moved to", async () => {
    const warning = await offBranchWarning(input, async () => ({ kind: "ok", stdout: "main" }));
    expect(warning).toContain("now on branch main");
    expect(warning).toContain("git switch canopy/parser");
  });

  it("reports a detached HEAD", async () => {
    const warning = await offBranchWarning(input, async () => ({ kind: "failed" }));
    expect(warning).toContain("a detached HEAD");
  });
});
