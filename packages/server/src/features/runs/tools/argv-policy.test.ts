import { describe, expect, it } from "vitest";
import { checkRunArgv, type RunAllowlist, withSavedCommands } from "./argv-policy";

const allowlist: RunAllowlist = {
  commands: [
    { name: "test", argv: ["npm", "test", "--"], extraArgs: "append" },
    { name: "typecheck", argv: ["npm", "run", "typecheck"], extraArgs: "none" },
  ],
};

function reason(argv: string[]): string {
  const decision = checkRunArgv(argv, allowlist);
  if (decision.ok) throw new Error(`expected ${JSON.stringify(argv)} to be rejected`);
  return decision.reason;
}

describe("checkRunArgv", () => {
  it.each([
    [["git", "log", "-5", "--oneline"]],
    [["git", "show", "HEAD~1:src/a.ts"]],
    [["git", "diff", "--stat", "HEAD~1"]],
    [["git", "status", "--short"]],
    [["git", "blame", "-L", "1,5", "src/a.ts"]],
    [["git", "ls-files"]],
    [["git", "rev-parse", "HEAD"]],
    [["git", "grep", "-n", "-e", "/abs/pattern"]],
    [["git", "grep", "--regexp", "--output"]],
    [["rg", "-e", "/abs/pattern", "src"]],
    [["git", "blame", "-e", "src/a.ts"]],
    [["git", "log", "--follow", "--", "src/a.ts"]],
    [["rg", "-n", "hello", "src"]],
    [["rg", "--files"]],
    [["npm", "test", "--"]],
    [["npm", "test", "--", "src/a.test.ts"]],
    [["npm", "run", "typecheck"]],
    [["git", "worktree", "list"]],
    [["git", "worktree", "list", "--porcelain"]],
    [["git", "branch"]],
    [["git", "branch", "-avv"]],
    [["git", "branch", "--show-current"]],
    [["git", "branch", "--list", "pi-canopy/*"]],
    [["git", "branch", "--contains", "abc123"]],
    [["git", "branch", "--merged", "main", "--format=%(refname:short)"]],
  ])("allows %j", (argv) => {
    expect(checkRunArgv(argv, allowlist)).toMatchObject({ ok: true, argv });
  });

  it.each([
    [["rm", "-rf", "x"], "is not on the allowlist"],
    [["bash", "-c", "ls"], "is not on the allowlist"],
    [["/usr/bin/git", "log"], "is not on the allowlist"],
    [["npx", "vitest"], "is not on the allowlist"],
    [["git", "push"], "git push is not allowed"],
    [["git", "commit", "-m", "x"], "git commit is not allowed"],
    [["git", "checkout", "main"], "git checkout is not allowed"],
    [["git", "config", "core.pager", "sh"], "git config is not allowed"],
    [["git", "-c", "core.sshCommand=touch /tmp/pwned", "log"], "options before the subcommand"],
    [["git", "-C", "/", "log"], "options before the subcommand"],
    [["git", "--git-dir=/tmp/x", "log"], "options before the subcommand"],
    [["git", "--exec-path=/tmp", "log"], "options before the subcommand"],
    [["git", "log", "--output=/tmp/out"], "--output"],
    [["git", "diff", "--output", "x.patch"], "--output"],
    [["git", "log", "--out=/tmp/out"], "--output"],
    [["git", "show", "--ext-diff"], "--ext-diff"],
    [["git", "diff", "--no-index", "/etc/passwd", "x"], "--no-index"],
    [["git", "grep", "-O", "x"], "-O"],
    [["git", "grep", "--open-files-in-pager=sh", "x"], "--open-files-in-pager"],
    [["git", "grep", "-f", "patterns.txt"], "-f"],
    [["git", "blame", "--contents", "/etc/passwd", "a"], "--contents"],
    // `-e` is a boolean (--show-email) for blame: the next token is an option, not a pattern.
    [["git", "blame", "-e", "--contents=/etc/passwd", "a"], "--contents"],
    [["git", "blame", "-e", "--output=/tmp/victim", "a"], "--output"],
    [["git", "log", "-e", "--output=/tmp/out"], "--output"],
    [["git", "show", "--regexp", "--ext-diff"], "--ext-diff"],
    [["npm", "test", "--", "-e", "/etc/passwd"], "absolute path"],
    [["git", "ls-files", "-X", "/etc/passwd"], "-X"],
    [["git", "log", "--", "/etc/passwd"], "absolute path"],
    [["git", "show", "../other-repo/file"], "leaves the worktree"],
    [["rg", "--pre", "sh", "x"], "--pre"],
    [["rg", "--pre=sh", "x"], "--pre"],
    [["rg", "-L", "x"], "-L"],
    [["rg", "-nL", "x"], "-L"],
    [["rg", "--follow", "x"], "--follow"],
    [["rg", "x", "~other/file"], "absolute path"],
    [["git", "grep", "x", "--", "~/notes"], "absolute path"],
    [["npm", "test", "--", "~/notes"], "absolute path"],
    [["npm", "run", "typecheck", "--", "--watch"], "is not on the allowlist"],
    [["npm", "test", "--", "../../etc/passwd"], "leaves the worktree"],
    [["npm", "install"], "is not on the allowlist"],
    // Only the listing forms of `git branch` and `git worktree` run without approval.
    [["git", "branch", "new-branch"], "git branch <name> creates a branch"],
    [["git", "branch", "-d", "x"], "-d"],
    [["git", "branch", "-D", "x"], "-D"],
    [["git", "branch", "--del", "x"], "--del"],
    [["git", "branch", "-m", "a", "b"], "-m"],
    [["git", "branch", "-vd", "x"], "-d"],
    [["git", "branch", "--list", "x", "--delete"], "--delete"],
    [["git", "branch", "--set-upstream-to=origin/x"], "--set-upstream-to"],
    [["git", "branch", "--list", "../x"], "leaves the worktree"],
    [["git", "worktree", "add", "x"], "only git worktree list"],
    [["git", "worktree", "remove", "x"], "only git worktree list"],
    [["git", "worktree", "prune"], "only git worktree list"],
    [["git", "worktree", "list", "extra"], "only git worktree list"],
    [[], "empty"],
  ])("rejects %j", (argv, message) => {
    expect(reason(argv)).toContain(message);
  });

  it("marks only an empty argv and a NUL byte as never runnable; the rest may be approved", () => {
    expect(checkRunArgv([], allowlist)).toMatchObject({ ok: false, hard: true });
    expect(checkRunArgv(["rg", "a\0b"], allowlist)).toMatchObject({ ok: false, hard: true });
    expect(checkRunArgv(["npm", "install"], allowlist)).not.toHaveProperty("hard");
    expect(checkRunArgv(["git", "push"], allowlist)).not.toHaveProperty("hard");
  });

  it("returns rg's outside paths with their exec index and where server options go", () => {
    expect(checkRunArgv(["rg", "-n", "x", "/etc", "~"], allowlist)).toMatchObject({
      ok: true,
      pathArgs: ["x"],
      outside: {
        args: [
          { index: 3, raw: "/etc" },
          { index: 4, raw: "~" },
        ],
        optionsAt: 5,
      },
    });
    expect(checkRunArgv(["rg", "-e", "--", "--", "~/x"], allowlist)).toMatchObject({
      outside: { args: [{ index: 4, raw: "~/x" }], optionsAt: 3 },
    });
  });

  it("treats shell metacharacters as literal arguments to the allowed program", () => {
    // No shell: git receives ";", "rm", "-rf", "x" as arguments. `-rf` is a git-log option clash,
    // not a second command; `run` proves end to end that nothing is removed.
    const decision = checkRunArgv(["git", "log", ";", "rm", "-rf", "x"], allowlist);
    expect(decision).toMatchObject({ ok: true, argv: ["git", "log", ";", "rm", "-rf", "x"] });
  });
});

describe("withSavedCommands", () => {
  const saved = withSavedCommands(allowlist, [["pnpm", "--filter", "frontend", "test:unit"]]);

  it("runs a saved argv and the same argv with a file after it", () => {
    expect(checkRunArgv(["pnpm", "--filter", "frontend", "test:unit"], saved).ok).toBe(true);
    expect(
      checkRunArgv(["pnpm", "--filter", "frontend", "test:unit", "src/a.test.ts"], saved).ok,
    ).toBe(true);
  });

  it("asks again for an added option, another script, or a path that leaves the worktree", () => {
    const ranWithoutAsking = [
      ["pnpm", "--filter", "frontend", "test:unit", "--watch"],
      ["pnpm", "--filter", "frontend", "test:unit", "--", "x"],
      ["pnpm", "--filter", "frontend", "lint"],
      ["pnpm", "--filter", "frontend", "test:unit", "../../etc/passwd"],
    ].filter((argv) => checkRunArgv(argv, saved).ok);
    expect(ranWithoutAsking).toEqual([]);
  });

  it("keeps the repo's own commands", () => {
    expect(checkRunArgv(["npm", "run", "typecheck"], saved).ok).toBe(true);
  });
});
