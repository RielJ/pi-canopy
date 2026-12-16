import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InstallError, type ResolvedTarget } from "../installer";
import { readSkillRecord } from "../records";
import { createSkillInstaller, remoteCommit, renameSkillMd } from "../skill-installer";
import { resolveGlobalTarget, resolveProjectTarget } from "../targets";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const skillMd = (name: string) =>
  `---\nname: ${name}\ndescription: The ${name} skill\n---\n# ${name}\n`;

let root: string;
let repo: string;
let homeDir: string;
let projectPath: string;
let stagingRoot: string;

async function commitRepo(): Promise<string> {
  git(repo, "add", "-A");
  git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "c");
  return git(repo, "rev-parse", "HEAD");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canopy-skill-installer-"));
  repo = join(root, "repo");
  homeDir = join(root, "home");
  projectPath = join(root, "project");
  stagingRoot = join(root, "staging");
  await Promise.all(
    [repo, homeDir, projectPath, stagingRoot].map((d) => mkdir(d, { recursive: true })),
  );
  git(repo, "init", "-q", "-b", "main");
  for (const name of ["alpha", "beta"]) {
    await mkdir(join(repo, "skills", name), { recursive: true });
    await writeFile(join(repo, "skills", name, "SKILL.md"), skillMd(name));
  }
  await writeFile(join(repo, "skills", "alpha", "notes.txt"), "extra\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function installer() {
  return createSkillInstaller({
    homeDir,
    stagingRoot,
    now: () => 1_000,
    gitUrl: () => pathToFileURL(repo).href,
  });
}

const project = (): ResolvedTarget => resolveProjectTarget({ projectId: "p1", projectPath });

describe("remoteCommit", () => {
  it("pins HEAD to its commit, and returns a full sha unchanged", async () => {
    const head = await commitRepo();
    const url = pathToFileURL(repo).href;
    await expect(remoteCommit({ url })).resolves.toBe(head);
    await expect(remoteCommit({ url, ref: "main" })).resolves.toBe(head);
    await expect(remoteCommit({ url, ref: head })).resolves.toBe(head);
  });

  it("rejects an unknown ref as a bad request", async () => {
    await commitRepo();
    await expect(
      remoteCommit({ url: pathToFileURL(repo).href, ref: "nope" }),
    ).rejects.toMatchObject({
      code: "bad_request",
    });
  });

  it("reports an unreachable repo as install_failed with output", async () => {
    const error = await remoteCommit({ url: pathToFileURL(join(root, "missing")).href }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(InstallError);
    expect(error).toMatchObject({ code: "install_failed" });
  });
});

describe("renameSkillMd", () => {
  it("rewrites only the frontmatter name", () => {
    expect(renameSkillMd(skillMd("alpha"), "alpha-2")).toBe(
      "---\nname: alpha-2\ndescription: The alpha skill\n---\n# alpha\n",
    );
  });

  it("fails on a SKILL.md with no name", () => {
    expect(() => renameSkillMd("# no frontmatter\n", "x")).toThrow(InstallError);
  });
});

describe("skill installer", () => {
  it("previews every skill at the pinned commit with files and target paths", async () => {
    const head = await commitRepo();
    const staged = await installer().preview({
      source: "owner/repo",
      target: project(),
      previewId: "pv1",
      expiresAt: 5,
    });
    const { preview } = staged;
    expect(preview).toMatchObject({
      kind: "skill",
      commit: head,
      source: "owner/repo",
      expiresAt: 5,
    });
    expect(preview.target).toEqual({ scope: "project", projectId: "p1" });
    const alpha = preview.items.find((item) => item.name === "alpha");
    expect(alpha).toMatchObject({
      description: "The alpha skill",
      skillMd: skillMd("alpha"),
      targetPath: join(projectPath, ".pi", "skills", "alpha"),
      clash: "none",
    });
    expect(alpha?.files).toEqual(["notes.txt", "SKILL.md"].sort((a, b) => a.localeCompare(b)));
    expect(preview.items.map((item) => item.name).sort()).toEqual(["alpha", "beta"]);
    expect(existsSync(join(stagingRoot, "pv1"))).toBe(true);
    await staged.dispose();
    expect(existsSync(join(stagingRoot, "pv1"))).toBe(false);
  });

  it("previews one skill for an owner/repo/skill source", async () => {
    await commitRepo();
    const { preview } = await installer().preview({
      source: "owner/repo/beta",
      target: project(),
      previewId: "pv1",
      expiresAt: 5,
    });
    expect(preview.items.map((item) => item.name)).toEqual(["beta"]);
  });

  it("rejects an npm: source and a missing skill as bad requests", async () => {
    await commitRepo();
    const i = installer();
    const args = { target: project(), previewId: "pv1", expiresAt: 5 };
    await expect(i.preview({ ...args, source: "npm:pi-foo" })).rejects.toMatchObject({
      code: "bad_request",
    });
    await expect(i.preview({ ...args, source: "owner/repo/zeta" })).rejects.toMatchObject({
      code: "bad_request",
    });
    expect(await readdir(stagingRoot)).toEqual([]);
  });

  it("refuses a source with a symlink and leaves no staging folder", async () => {
    await symlink("/etc/hosts", join(repo, "skills", "alpha", "hosts"));
    await commitRepo();
    await expect(
      installer().preview({
        source: "owner/repo",
        target: project(),
        previewId: "pv1",
        expiresAt: 5,
      }),
    ).rejects.toBeInstanceOf(InstallError);
    expect(await readdir(stagingRoot)).toEqual([]);
  });

  it("marks clashes in the target and in the other scope", async () => {
    await commitRepo();
    await mkdir(join(projectPath, ".pi", "skills", "alpha"), { recursive: true });
    await writeFile(join(projectPath, ".pi", "skills", "alpha", "SKILL.md"), skillMd("alpha"));
    await mkdir(join(homeDir, ".pi", "agent", "skills", "beta"), { recursive: true });
    await writeFile(join(homeDir, ".pi", "agent", "skills", "beta", "SKILL.md"), skillMd("beta"));
    const { preview } = await installer().preview({
      source: "owner/repo",
      target: project(),
      previewId: "pv1",
      expiresAt: 5,
    });
    const clash = Object.fromEntries(preview.items.map((item) => [item.name, item.clash]));
    expect(clash).toEqual({ alpha: "target", beta: "otherScope" });
  });

  it("installs picks with a rename and writes the canopy record", async () => {
    const head = await commitRepo();
    const i = installer();
    const target = project();
    const staged = await i.preview({
      source: "owner/repo",
      target,
      previewId: "pv1",
      expiresAt: 5,
    });
    const outcome = await i.install({
      staged,
      target,
      scriptsAllowed: false,
      picks: [{ name: "alpha" }, { name: "beta", rename: "beta-two" }],
    });
    const skillsDir = join(projectPath, ".pi", "skills");
    expect(outcome).toEqual({
      toolsNeedRestart: false,
      installed: [
        { kind: "skill", name: "alpha", scope: "project", path: join(skillsDir, "alpha") },
        { kind: "skill", name: "beta-two", scope: "project", path: join(skillsDir, "beta-two") },
      ],
    });
    expect(await readFile(join(skillsDir, "alpha", "notes.txt"), "utf8")).toBe("extra\n");
    expect(await readFile(join(skillsDir, "beta-two", "SKILL.md"), "utf8")).toContain(
      "name: beta-two",
    );
    await expect(readSkillRecord(join(skillsDir, "beta-two"))).resolves.toEqual({
      version: 1,
      source: "owner/repo",
      skill: "beta",
      commit: head,
      scope: "project",
      installedAt: 1_000,
    });
    expect((await readdir(skillsDir)).sort()).toEqual(["alpha", "beta-two"]);
  });

  it("installs into the global skills folder", async () => {
    await commitRepo();
    const i = installer();
    const target = resolveGlobalTarget(homeDir);
    const staged = await i.preview({
      source: "owner/repo/alpha",
      target,
      previewId: "pv1",
      expiresAt: 5,
    });
    await i.install({ staged, target, scriptsAllowed: false, picks: [{ name: "alpha" }] });
    expect(existsSync(join(homeDir, ".pi", "agent", "skills", "alpha", "SKILL.md"))).toBe(true);
  });

  it("refuses a name used in the target, a bad rename, and duplicate picks", async () => {
    await commitRepo();
    const i = installer();
    const target = project();
    const staged = await i.preview({
      source: "owner/repo",
      target,
      previewId: "pv1",
      expiresAt: 5,
    });
    await mkdir(join(projectPath, ".pi", "skills", "alpha"), { recursive: true });
    await expect(
      i.install({ staged, target, scriptsAllowed: false, picks: [{ name: "alpha" }] }),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      i.install({
        staged,
        target,
        scriptsAllowed: false,
        picks: [{ name: "beta", rename: "Bad Name" }],
      }),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      i.install({
        staged,
        target,
        scriptsAllowed: false,
        picks: [{ name: "beta", rename: "../x" }],
      }),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      i.install({
        staged,
        target,
        scriptsAllowed: false,
        picks: [
          { name: "alpha", rename: "same" },
          { name: "beta", rename: "same" },
        ],
      }),
    ).rejects.toMatchObject({ code: "bad_request" });
    await expect(
      i.install({ staged, target, scriptsAllowed: false, picks: [{ name: "zeta" }] }),
    ).rejects.toMatchObject({
      code: "bad_request",
    });
    expect(await readdir(join(projectPath, ".pi", "skills"))).toEqual(["alpha"]);
  });

  it("removes every folder it wrote when a later pick fails (FR-30)", async () => {
    await commitRepo();
    const i = installer();
    const target = project();
    const staged = await i.preview({
      source: "owner/repo",
      target,
      previewId: "pv1",
      expiresAt: 5,
    });
    // Break the second pick's staged copy so the copy step fails after the first is placed.
    await rm(join(stagingRoot, "pv1", ".agents", "skills", "beta"), {
      recursive: true,
      force: true,
    });
    const error = await i
      .install({
        staged,
        target,
        scriptsAllowed: false,
        picks: [{ name: "alpha" }, { name: "beta" }],
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "install_failed" });
    expect(await readdir(join(projectPath, ".pi", "skills"))).toEqual([]);
  });

  it("answers not_found for a disposed preview", async () => {
    await commitRepo();
    const i = installer();
    const target = project();
    const staged = await i.preview({
      source: "owner/repo",
      target,
      previewId: "pv1",
      expiresAt: 5,
    });
    await staged.dispose();
    await expect(
      i.install({ staged, target, scriptsAllowed: false, picks: [{ name: "alpha" }] }),
    ).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
