import { rm } from "node:fs/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, describe, expect, it } from "vitest";
import { checkRunArgv } from "./argv-policy";
import { readRepoScripts, scriptAllowlist } from "./repo-scripts";
import { createTempRepo, tempDir } from "./testing/temp-repo";

const PACKAGE_JSON = JSON.stringify({
  scripts: {
    typecheck: "tsc",
    lint: "oxlint",
    "fmt:check": "oxfmt --check",
    test: "vitest run",
    "test:e2e": "playwright test",
    build: "vite build",
    dev: "vite",
    start: "node server.js",
    release: "./release.sh",
    "build:watch": "vite build --watch",
    install: "node postinstall.js",
    fmt: "oxfmt",
  },
});

const JUSTFILE = [
  "set shell := ['bash', '-c']",
  "port := '7420'",
  "",
  "# Static checks.",
  "check: typecheck lint",
  "",
  "ci: check test",
  "test *args:",
  "    pnpm test {{args}}",
  "typecheck:",
  "    pnpm typecheck",
  "fmt-check:",
  "    oxfmt --check",
  "release version:",
  "    ./release.sh {{version}}",
  "_private:",
  "    echo hidden",
  "@dev:",
  "    pnpm dev",
].join("\n");

function names(allowlist: ReturnType<typeof scriptAllowlist>): string[] {
  return allowlist.commands.map((c) => c.argv.join(" "));
}

describe("scriptAllowlist", () => {
  it("allows check-type package scripts through pnpm, with and without `run`", () => {
    const got = names(
      scriptAllowlist({ packageJson: PACKAGE_JSON, lockfiles: ["pnpm-lock.yaml"] }),
    );
    expect(got).toEqual(
      expect.arrayContaining([
        "pnpm typecheck",
        "pnpm run typecheck",
        "pnpm lint",
        "pnpm fmt:check",
        "pnpm test",
        "pnpm test:e2e",
        "pnpm build",
      ]),
    );
    for (const refused of ["dev", "start", "release", "build:watch", "install", "fmt"]) {
      expect(got).not.toContain(`pnpm ${refused}`);
      expect(got).not.toContain(`pnpm run ${refused}`);
    }
  });

  it("uses `npm run` for npm, and `npm test`", () => {
    const got = names(scriptAllowlist({ packageJson: PACKAGE_JSON, lockfiles: [] }));
    expect(got).toContain("npm run typecheck");
    expect(got).toContain("npm test");
    expect(got).not.toContain("npm typecheck");
  });

  it("uses `bun run` only, since `bun test` is bun's own runner", () => {
    const got = names(scriptAllowlist({ packageJson: PACKAGE_JSON, lockfiles: ["bun.lock"] }));
    expect(got).toContain("bun run test");
    expect(got).not.toContain("bun test");
  });

  it("allows check-type just recipes with no extra arguments", () => {
    const allowlist = scriptAllowlist({ justfile: JUSTFILE, lockfiles: [] });
    expect(names(allowlist)).toEqual(
      expect.arrayContaining([
        "just check",
        "just ci",
        "just test",
        "just typecheck",
        "just fmt-check",
      ]),
    );
    expect(names(allowlist)).not.toEqual(expect.arrayContaining(["just release"]));
    expect(names(allowlist).filter((n) => /release|private|dev|port|set/.test(n))).toEqual([]);
    // `just test release` would run the release recipe too.
    expect(checkRunArgv(["just", "test", "release"], allowlist)).toMatchObject({ ok: false });
    expect(checkRunArgv(["just", "ci"], allowlist)).toMatchObject({ ok: true });
  });

  it("lets package scripts take extra arguments, such as one test file", () => {
    const allowlist = scriptAllowlist({ packageJson: PACKAGE_JSON, lockfiles: ["pnpm-lock.yaml"] });
    expect(checkRunArgv(["pnpm", "test", "src/a.test.ts", "-t", "name"], allowlist)).toMatchObject({
      ok: true,
    });
    expect(checkRunArgv(["pnpm", "dev"], allowlist)).toMatchObject({ ok: false });
  });

  it("returns no commands for a missing or malformed package.json", () => {
    expect(scriptAllowlist({ packageJson: "{not json", lockfiles: [] }).commands).toEqual([]);
    expect(scriptAllowlist({ packageJson: '{"scripts": 3}', lockfiles: [] }).commands).toEqual([]);
    expect(scriptAllowlist({ lockfiles: [] }).commands).toEqual([]);
  });
});

describe("readRepoScripts", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  });

  it("reads package.json, the justfile and the lockfile at the given commit, not the disk", async () => {
    dir = await tempDir("repo-scripts-");
    const repo = await createTempRepo(dir);
    await repo.write("package.json", PACKAGE_JSON);
    await repo.write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    await repo.write("justfile", JUSTFILE);
    const commit = repo.commit("scripts");
    // A later, uncommitted edit on disk must not count.
    await repo.write("package.json", JSON.stringify({ scripts: { test: "x", lint: "y" } }));
    await repo.write("justfile", "");

    const allowlist = await readRepoScripts({ repoPath: repo.path, commit }, BACKGROUND_CONTEXT);
    expect(names(allowlist)).toEqual(
      expect.arrayContaining(["pnpm typecheck", "just ci", "just fmt-check"]),
    );
  });

  it("returns no commands for a repo without package.json or justfile", async () => {
    dir = await tempDir("repo-scripts-");
    const repo = await createTempRepo(dir);
    await repo.write("README.md", "hi");
    const commit = repo.commit("readme");
    const allowlist = await readRepoScripts({ repoPath: repo.path, commit }, BACKGROUND_CONTEXT);
    expect(allowlist.commands).toEqual([]);
  });
});
