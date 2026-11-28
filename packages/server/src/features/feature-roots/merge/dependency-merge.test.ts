import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixture, tempDir, type Fixture } from "@/features/build/testing/git-fixture";
import { isDependencyConflict, type LockfileInstall, mergePackageJson } from "./dependency-merge";
import { type LandingTarget, mergeTip } from "./landing";

const manifest = (fields: Record<string, unknown>) => `${JSON.stringify(fields, null, 2)}\n`;

describe("mergePackageJson", () => {
  const base = manifest({ name: "app", dependencies: { react: "^19.0.0" } });

  it("merges packages each side added, sorted, with no clash", () => {
    const result = mergePackageJson({
      base,
      ours: manifest({ name: "app", dependencies: { react: "^19.0.0", zod: "^4.0.0" } }),
      theirs: manifest({ name: "app", dependencies: { lodash: "^4.0.0", react: "^19.0.0" } }),
    });
    expect(result).toEqual({
      kind: "merged",
      text: manifest({
        name: "app",
        dependencies: { lodash: "^4.0.0", react: "^19.0.0", zod: "^4.0.0" },
      }),
    });
  });

  it("merges devDependencies too, and keeps a removal from one side", () => {
    const result = mergePackageJson({
      base: manifest({ name: "app", dependencies: { a: "1" }, devDependencies: { b: "1" } }),
      ours: manifest({ name: "app", dependencies: {}, devDependencies: { b: "1", c: "1" } }),
      theirs: manifest({ name: "app", dependencies: { a: "1" }, devDependencies: { b: "2" } }),
    });
    expect(result).toEqual({
      kind: "merged",
      text: manifest({ name: "app", dependencies: {}, devDependencies: { b: "2", c: "1" } }),
    });
  });

  it("clashes when the same package gets two versions", () => {
    const result = mergePackageJson({
      base,
      ours: manifest({ name: "app", dependencies: { react: "^19.0.0", zod: "^4.0.0" } }),
      theirs: manifest({ name: "app", dependencies: { react: "^19.0.0", zod: "^3.0.0" } }),
    });
    expect(result).toEqual({
      kind: "clash",
      reason: "version clash in `dependencies`: zod (^4.0.0 here, ^3.0.0 there)",
    });
  });

  it("clashes when another field changed on both sides", () => {
    const result = mergePackageJson({
      base,
      ours: manifest({ name: "app", version: "2.0.0", dependencies: { react: "^19.0.0" } }),
      theirs: manifest({ name: "app", version: "3.0.0", dependencies: { react: "^19.0.0" } }),
    });
    expect(result).toEqual({ kind: "clash", reason: "`version` changed on both sides" });
  });

  it("keeps ours' indentation and a missing trailing newline", () => {
    const result = mergePackageJson({
      base: undefined,
      ours: '{\n\t"name": "app",\n\t"dependencies": {\n\t\t"a": "1"\n\t}\n}',
      theirs: '{\n  "name": "app",\n  "dependencies": {\n    "b": "1"\n  }\n}\n',
    });
    expect(result).toEqual({
      kind: "merged",
      text: '{\n\t"name": "app",\n\t"dependencies": {\n\t\t"a": "1",\n\t\t"b": "1"\n\t}\n}',
    });
  });

  it("reads invalid JSON as a clash", () => {
    expect(mergePackageJson({ base, ours: "{", theirs: base }).kind).toBe("clash");
  });
});

describe("isDependencyConflict", () => {
  it("is true only for manifests, with or without lockfiles", () => {
    expect(isDependencyConflict(["package.json", "pnpm-lock.yaml"])).toBe(true);
    expect(isDependencyConflict(["packages/web/package.json"])).toBe(true);
    expect(isDependencyConflict(["pnpm-lock.yaml"])).toBe(false);
    expect(isDependencyConflict(["package.json", "src/a.ts"])).toBe(false);
    expect(isDependencyConflict([])).toBe(false);
  });
});

describe("a dependency-only conflict at merge (U4b)", () => {
  const FEATURE = "canopy/feat";
  let root: string;
  let repo: Fixture;
  let target: LandingTarget;
  let installs: string[];

  /** Writes a lockfile listing every dependency of the manifest next to it. */
  const fakeInstall: LockfileInstall = async ({ cwd }) => {
    installs.push(cwd);
    const parsed: unknown = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    const deps =
      typeof parsed === "object" && parsed !== null && "dependencies" in parsed
        ? Object.keys(parsed.dependencies ?? {})
        : [];
    await writeFile(join(cwd, "pnpm-lock.yaml"), `lockfile: ${deps.join(",")}\n`);
    return { ok: true };
  };
  const failingInstall: LockfileInstall = async () => ({ ok: false, message: "no network" });

  beforeEach(async () => {
    root = await tempDir("canopy-deps-");
    repo = await createFixture(join(root, "repo"));
    await repo.write("package.json", manifest({ name: "app", dependencies: { react: "19" } }));
    await repo.write("pnpm-lock.yaml", "lockfile: react\n");
    repo.commit("base");
    repo.git("branch", FEATURE, "main");
    target = { repoPath: repo.path, branch: FEATURE };
    installs = [];
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A node worktree cut from the feature branch that adds `dep` at `version`. */
  async function node(name: string, deps: Record<string, string>): Promise<Fixture> {
    const path = join(root, "worktrees", name);
    repo.git("worktree", "add", "--quiet", "-b", name, path, FEATURE);
    const worktree = await createFixture(path, { existing: true });
    await worktree.write(
      "package.json",
      manifest({ name: "app", dependencies: { react: "19", ...deps } }),
    );
    await worktree.write("pnpm-lock.yaml", `lockfile: react,${Object.keys(deps).join(",")}\n`);
    worktree.commit(`${name} adds ${Object.keys(deps).join(",")}`);
    return worktree;
  }

  /** `worktree`'s commit becomes the tree branch's tip. */
  const land = (worktree: Fixture) =>
    repo.git("update-ref", `refs/heads/${FEATURE}`, worktree.git("rev-parse", "HEAD").trim());

  it("merges two nodes adding different packages with no model call", async () => {
    const a = await node("a", { zod: "4" });
    const b = await node("b", { lodash: "4" });
    land(a);
    const merged = await mergeTip({ worktree: b.path, target, install: fakeInstall });
    expect(merged).toMatchObject({ kind: "merged" });
    expect(installs).toEqual([b.path]);
    expect(b.git("status", "--porcelain").trim()).toBe("");
    expect(JSON.parse(b.git("show", "HEAD:package.json"))).toEqual({
      name: "app",
      dependencies: { lodash: "4", react: "19", zod: "4" },
    });
    expect(b.git("show", "HEAD:pnpm-lock.yaml")).toBe("lockfile: react,lodash,zod\n");
    expect(
      b.git("merge-base", "--is-ancestor", repo.git("rev-parse", FEATURE).trim(), "HEAD"),
    ).toBe("");
  });

  it("leaves the same package at two versions to the node, with the reason", async () => {
    const a = await node("a", { zod: "4" });
    const b = await node("b", { zod: "3" });
    land(a);
    const merged = await mergeTip({ worktree: b.path, target, install: fakeInstall });
    expect(merged).toMatchObject({
      kind: "conflict",
      // Both lockfiles read "react,zod", so only the manifest conflicts.
      files: ["package.json"],
      reason: "package.json: version clash in `dependencies`: zod (3 here, 4 there)",
    });
    expect(installs).toEqual([]);
    expect(b.git("diff", "--name-only", "--diff-filter=U").trim()).toBe("package.json");
    expect(await readFile(join(b.path, "package.json"), "utf8")).toContain("<<<<<<<");
  });

  it("puts the lockfile conflict back when the install fails", async () => {
    const a = await node("a", { zod: "4" });
    const b = await node("b", { lodash: "4" });
    land(a);
    const merged = await mergeTip({ worktree: b.path, target, install: failingInstall });
    expect(merged).toMatchObject({
      kind: "conflict",
      reason: "pnpm install --lockfile-only failed: no network",
    });
    expect(b.git("diff", "--name-only", "--diff-filter=U").trim()).toBe("pnpm-lock.yaml");
    expect(await readFile(join(b.path, "pnpm-lock.yaml"), "utf8")).toContain("<<<<<<<");
  });

  it("leaves a conflict that also touches source files to the node, untouched", async () => {
    const a = await node("a", { zod: "4" });
    const b = await node("b", { lodash: "4" });
    await a.write("src.ts", "a\n");
    a.commit("a src");
    land(a);
    await b.write("src.ts", "b\n");
    b.commit("b src");
    const merged = await mergeTip({ worktree: b.path, target, install: fakeInstall });
    expect(merged).toEqual({
      kind: "conflict",
      tip: repo.git("rev-parse", FEATURE).trim(),
      files: ["package.json", "pnpm-lock.yaml", "src.ts"],
    });
    expect(installs).toEqual([]);
  });
});
