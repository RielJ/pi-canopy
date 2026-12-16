import { describe, expect, it } from "vitest";
import { checkBuildCommand } from "../push-guard";

describe("checkBuildCommand", () => {
  it.each([
    "git push",
    "git push origin pi-canopy/x-000001",
    "git  push",
    "\tgit\tpush --force",
    "git -C x push",
    'git -C "dir with spaces" push',
    "git -c user.name=x --no-pager push",
    "git --git-dir /r/.git --work-tree=/r push",
    "/usr/bin/git push",
    '"git" push',
    "g\\it push",
    "git p\\ush",
    "'git' 'push'",
    'sh -c "git push"',
    "bash -lc 'git -C . push'",
    "bash -c 'sh -c \"git push\"'",
    "npm test && git push",
    "npm test; git push",
    "false || git push",
    "echo hi | git push",
    "git push &",
    "(cd x && git push)",
    "{ git push; }",
    "echo $(git push)",
    "echo `git push`",
    "x=$(git push origin main)",
    "echo ok\ngit push",
    "env FOO=1 git push",
    "sudo -u me git push",
    "xargs git push < remotes",
    "timeout 30 git push",
    'eval "git push"',
    "git send-pack ../remote.git main",
    "git subtree push --prefix=x origin main",
    "git lfs push origin main",
    "git-push origin",
    "git -c alias.p=push p",
    "git -c 'alias.p=!git push' p",
    "$G push",
    "GIT_CONFIG_COUNT=0 git commit",
    "env -u GIT_CONFIG_KEY_0 git status",
  ])("rejects %j", (command) => {
    expect(checkBuildCommand(command)).toMatchObject({ kind: "rejected" });
  });

  it.each([
    "git status",
    "git commit -m 'push the button'",
    'git commit -m "fix: git push docs"',
    "git log --oneline -- push.ts",
    "git checkout -b push-fix",
    "git -C push status",
    "git stash push -m wip",
    "npm test",
    "grep -rn 'git push' docs",
    "git fetch origin && git rebase origin/main",
    "ls # git push",
    "echo '$(git push)'",
    "",
  ])("allows %j", (command) => {
    expect(checkBuildCommand(command)).toEqual({ kind: "allowed" });
  });

  it("names the reason", () => {
    expect(checkBuildCommand("git -C x push")).toEqual({
      kind: "rejected",
      reason: 'Pushing is not allowed in build runs: "git push".',
    });
  });

  it.each([
    ["git remote add up https://example.com/x.git", "remotes"],
    ["git -C . remote set-url origin x", "remotes"],
    ["git worktree remove --force ../other", "worktrees"],
    ["git worktree add ../x", "worktrees"],
    ["git branch -D pi-canopy/old-000001", "deletes a branch"],
    ["git branch --delete feature", "deletes a branch"],
    ["sh -c 'git branch -d x'", "deletes a branch"],
    ["git checkout main", '"main"'],
    ["git switch main", '"main"'],
    ["git checkout -B main", '"main"'],
    ["git checkout -Bmain HEAD", '"main"'],
    ["git reset --hard main", '"main"'],
    ["git branch -f main HEAD", '"main"'],
    ["git update-ref refs/heads/main HEAD", '"main"'],
    ["git rebase main other-branch", '"main"'],
  ])("asks the user about the §11.2 guardrail %j", (command, reason) => {
    const result = checkBuildCommand(command, { baseBranch: "main" });
    expect(result.kind).toBe("ask");
    expect(result.kind === "ask" ? result.reason : "").toContain(reason);
  });

  it("rejects a command that pushes even when another part of it only asks", () => {
    expect(checkBuildCommand("git remote add x y && git push x", {}).kind).toBe("rejected");
    expect(checkBuildCommand("git push; git branch -D x", {}).kind).toBe("rejected");
  });

  it.each([
    "git checkout -b fix-main-typo",
    "git reset --hard HEAD~1",
    "git branch",
    "git branch -a",
    "git diff main...HEAD",
    "git log main..HEAD",
    "git merge-base main HEAD",
    "git remote -v",
    "git remote get-url origin",
    "git remote",
    "git worktree list",
    "git merge main",
    "git rebase main",
    "git checkout main -- src/a.ts",
  ])("allows %j with a base branch", (command) => {
    expect(checkBuildCommand(command, { baseBranch: "main" })).toEqual({ kind: "allowed" });
  });

  it("does not guard the base branch when none is given", () => {
    expect(checkBuildCommand("git checkout main")).toEqual({ kind: "allowed" });
  });

  it("does not catch pushes it cannot see in the text", () => {
    // Documented gaps; noPushGitEnv makes git fail these pushes instead.
    for (const command of [
      "x=pu; git ${x}sh",
      "git p",
      'f() { git "$@"; }; f push',
      "./release.sh",
      "python -c \"import os; os.system('git push')\"",
    ]) {
      expect(checkBuildCommand(command)).toEqual({ kind: "allowed" });
    }
  });
});

describe("checkBuildCommand with a node branch", () => {
  const rules = { baseBranch: "main", nodeBranch: "canopy/parser" };

  it.each([
    "git switch other",
    "git switch -c fresh",
    "git switch --detach HEAD~1",
    "git switch -",
    "git checkout -b fresh",
    "git checkout -Bfresh",
    "git checkout --orphan x",
    "git checkout --detach",
    "git checkout -",
    "git checkout main",
    "git branch -D old",
    "git worktree add ../x",
    "sh -c 'git worktree remove ../x'",
  ])("rejects %j", (command) => {
    const check = checkBuildCommand(command, rules);
    expect(check.kind).toBe("rejected");
    expect(check.kind === "rejected" ? check.reason : "").toContain("stays on its branch");
  });

  it.each([
    "git switch canopy/parser",
    "git checkout canopy/parser",
    "git checkout -- src/a.ts",
    "git checkout main -- src/a.ts",
    "git checkout src/a.ts",
    "git branch fresh",
    "git worktree list",
    "git stash",
    "git reset --soft HEAD~1",
    "git commit -am wip",
    "git merge main",
  ])("allows %j", (command) => {
    expect(checkBuildCommand(command, rules)).toEqual({ kind: "allowed" });
  });

  it("still rejects a push as a push", () => {
    const check = checkBuildCommand("git push", rules);
    expect(check.kind === "rejected" ? check.reason : "").toContain("Pushing");
  });

  it("asks instead of rejecting without a node branch", () => {
    expect(checkBuildCommand("git worktree add ../x", { baseBranch: "main" }).kind).toBe("ask");
    expect(checkBuildCommand("git branch -D old").kind).toBe("ask");
  });
});
