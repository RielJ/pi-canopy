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
