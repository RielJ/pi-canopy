import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BLOCKED_PUSH_URL, listRemotes, noPushGitEnv } from "./no-push-env";
import { createFixture, FIXTURE_GIT_ENV, tempDir, type Fixture } from "./testing/git-fixture";

let root: string;
let repo: Fixture;
let remote: Fixture;
let env: Record<string, string | undefined>;

/** Run git the way the build bash tool would: the test env plus `noPushGitEnv`. */
function gitUnderBlock(...args: string[]) {
  const result = spawnSync("git", args, { cwd: repo.path, env, encoding: "utf8" });
  return { status: result.status, stderr: result.stderr };
}

const remoteRefs = () => remote.git("for-each-ref", "--format=%(refname) %(objectname)");

beforeEach(async () => {
  root = await tempDir("canopy-nopush-");
  remote = await createFixture(join(root, "remote.git"), { bare: true });
  repo = await createFixture(join(root, "repo"));
  repo.commit("base");
  repo.git("remote", "add", "origin", remote.path);
  repo.git("remote", "add", "mirror", `file://${remote.path}`);
  // A remote whose explicit pushurl bypasses pushInsteadOf; noPushGitEnv must still block it.
  repo.git("remote", "add", "split", "../nowhere.git");
  repo.git("config", "remote.split.pushurl", remote.path);
  repo.git("push", "--quiet", "--set-upstream", "origin", "main");
  repo.commit("local work");
  const remotes = await listRemotes({ repoPath: repo.path });
  if (remotes.kind !== "ok") throw new Error(remotes.message);
  if (remotes.remotes.join(",") !== "mirror,origin,split")
    throw new Error(`unexpected remotes: ${remotes.remotes.join(",")}`);
  env = { ...FIXTURE_GIT_ENV, ...noPushGitEnv({ remotes: remotes.remotes }) };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("noPushGitEnv", () => {
  it.each([
    ["the upstream", []],
    ["a named remote", ["origin", "main"]],
    ["a file:// remote", ["mirror", "main"]],
    ["a remote with its own pushurl", ["split", "main"]],
    ["a path URL", ["<remote path>", "main"]],
    ["a new branch with --force", ["--force", "origin", "HEAD:refs/heads/other"]],
    ["--mirror", ["--mirror", "origin"]],
    ["--all", ["--all", "origin"]],
  ])("makes a real git push to %s fail", (_label, args) => {
    const before = remoteRefs();
    const target = args.map((arg) => (arg === "<remote path>" ? remote.path : arg));
    const result = gitUnderBlock("push", ...target);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/pi-canopy-push-blocked/);
    expect(remoteRefs()).toBe(before);
  });

  it("blocks a direct file:// URL and an https URL", () => {
    const before = remoteRefs();
    expect(gitUnderBlock("push", `file://${remote.path}`, "main").status).not.toBe(0);
    const https = gitUnderBlock("push", "https://example.invalid/x.git", "main");
    expect(https.status).not.toBe(0);
    expect(https.stderr).toContain(BLOCKED_PUSH_URL.replace(/\/$/, ""));
    expect(remoteRefs()).toBe(before);
  });

  it("does not block fetch", () => {
    expect(gitUnderBlock("fetch", "--quiet", "origin").status).toBe(0);
  });

  it("does not change the repository's config", () => {
    gitUnderBlock("push", "origin", "main");
    expect(repo.git("config", "--local", "--get-all", "remote.split.pushurl").trim()).toBe(
      remote.path,
    );
    expect(repo.git("config", "--local", "--list").toLowerCase()).not.toContain("insteadof");
  });

  it("does not stop git send-pack or a cleared GIT_CONFIG_COUNT (the guard rejects both)", () => {
    // Documented gaps, so a change in git's behaviour shows up here.
    const sent = gitUnderBlock("send-pack", remote.path, "main");
    expect(sent.status).toBe(0);
    repo.commit("more work");
    env = { ...env, GIT_CONFIG_COUNT: "0" };
    expect(gitUnderBlock("push", "origin", "main").status).toBe(0);
  });
});
