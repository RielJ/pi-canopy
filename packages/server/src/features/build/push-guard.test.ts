import { describe, expect, it } from "vitest";
import { checkBuildCommand } from "./push-guard";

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
