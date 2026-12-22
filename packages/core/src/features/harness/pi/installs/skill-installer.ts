/**
 * The skill installer (install spec FR-8, FR-11, FR-12, FR-17, FR-18, FR-21, FR-22, FR-30), on
 * the `skills` library.
 *
 * Preview: pin the source's commit with `git ls-remote`, clone it with `resolveSource`, and copy
 * every skill into `<stagingRoot>/<previewId>/.agents/skills/<name>/` with `installSkills`
 * (`agents: ["universal"]`, `mode: "copy"`, no lockfile, no telemetry, symlinks and duplicate
 * names refused). Install: copy each picked skill next to its target as a dot-folder, rewrite the
 * `SKILL.md` name for a rename, write the canopy record, then rename it into place. A failure
 * deletes every folder this install created, so the target is as it was (FR-30).
 *
 * Switches are not touched here; the routes switch a new skill off (FR-15).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type {
  AvailableUpdate,
  InstalledItem,
  InstallRef,
  SkillClash,
  SkillPreview,
  SkillPreviewItem,
  UpdatePreview,
} from "@pi-canopy/shared/installs/install";
import { createTwoFilesPatch } from "diff";
import { installSkills, resolveSource, type SkillSource } from "skills";
import { detectSkills, skillDirs } from "./detect/detect-skills";
import {
  InstallError,
  type InstallOutcome,
  type ResolvedTarget,
  type SkillInstaller,
  type Staged,
} from "./installer";
import { readSkillRecord, type SkillRecord, writeSkillRecord } from "./records";
import { type GitHubSource, parseInstallSource } from "./sources";
import { installTargetOf } from "./targets";

const run = promisify(execFile);

/** Agent Skills names: lowercase letters, digits and single hyphens, at most 64 characters. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COMMIT = /^[0-9a-f]{40}$/;
const GIT_TIMEOUT_MS = 60_000;
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", DISABLE_TELEMETRY: "1" };

export type SkillInstallerOptions = {
  /** Default `os.homedir()`. */
  readonly homeDir?: string | undefined;
  /** Previews are staged in `<stagingRoot>/<previewId>/`. */
  readonly stagingRoot: string;
  readonly now?: () => number;
  /** The clone URL of a GitHub source. Tests point it at a local `file://` repo. */
  readonly gitUrl?: (source: GitHubSource) => string;
};

/** What a staged preview keeps besides its public shape. */
type StagedSkills = {
  readonly source: string;
  readonly commit: string;
  readonly scope: ResolvedTarget["scope"];
  /** Source skill name → its staged folder. */
  readonly folders: ReadonlyMap<string, string>;
};

/** What a staged update keeps besides its public shape. */
type StagedUpdate = {
  /** The installed folder name, which may be a rename of `sourceName`. */
  readonly name: string;
  readonly sourceName: string;
  readonly source: string;
  readonly commit: string;
  /** The staged folder at `commit`. */
  readonly folder: string;
};

const defaultGitUrl = (source: GitHubSource): string =>
  `https://github.com/${source.owner}/${source.repo}.git`;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(message: string, output: readonly string[] = [message]): InstallError {
  return new InstallError({ code: "install_failed", message, outputTail: output });
}

function asInstallError(error: unknown, message: string): InstallError {
  if (error instanceof InstallError) return error;
  return failed(message, messageOf(error).split("\n"));
}

/** FR-12: the commit `ref` (default `HEAD`) points at now, from `git ls-remote`. */
export async function remoteCommit({ url, ref }: { url: string; ref?: string }): Promise<string> {
  if (ref !== undefined && COMMIT.test(ref)) return ref;
  let stdout: string;
  try {
    ({ stdout } = await run("git", ["ls-remote", "--", url, ref ?? "HEAD"], {
      env: GIT_ENV,
      timeout: GIT_TIMEOUT_MS,
    }));
  } catch (error) {
    throw asInstallError(error, `Could not reach ${url}`);
  }
  const lines = stdout
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(
      (parts): parts is [string, string] => parts.length === 2 && COMMIT.test(parts[0] ?? ""),
    );
  // An annotated tag lists the tag object and, with `^{}`, the commit it points at.
  const commit = (lines.find(([, name]) => name.endsWith("^{}")) ?? lines[0])?.[0];
  if (commit === undefined) {
    throw new InstallError({
      code: "bad_request",
      message: `No branch or tag ${ref ?? "HEAD"} in ${url}`,
    });
  }
  return commit;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function listFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort((a, b) => a.localeCompare(b));
}

/** Replace the frontmatter `name:` of a `SKILL.md` (FR-17 rename). */
export function renameSkillMd(text: string, name: string): string {
  const frontmatter = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(text);
  if (frontmatter === null || !/^name:/m.test(frontmatter[2] ?? "")) {
    throw failed("SKILL.md has no name in its frontmatter");
  }
  const [whole, open = "", body = "", close = ""] = frontmatter;
  return `${open}${body.replace(/^name:.*$/m, `name: ${name}`)}${close}${text.slice(whole.length)}`;
}

/** Names already used in the target's scope, and in the other scope (FR-17). */
async function namesInUse(
  target: ResolvedTarget,
  homeDir: string,
): Promise<{ target: Set<string>; other: Set<string> }> {
  const detection = detectSkills(skillDirs({ homeDir, projectPath: target.projectPath }));
  const byScope = (scope: ResolvedTarget["scope"]) =>
    new Set(detection.skills.filter((skill) => skill.scope === scope).map((skill) => skill.name));
  const inTarget = byScope(target.scope);
  const folders = await readdir(target.skillsDir).catch(() => []);
  for (const folder of folders) if (!folder.startsWith(".")) inTarget.add(folder);
  // A global target has no single project, so no other-scope clash is known.
  return { target: inTarget, other: target.scope === "project" ? byScope("global") : new Set() };
}

function clashOf(name: string, used: { target: Set<string>; other: Set<string> }): SkillClash {
  if (used.target.has(name)) return "target";
  return used.other.has(name) ? "otherScope" : "none";
}

/** Which of the source's skills a `tree/<ref>/<path>` or `owner/repo/skill` source names. */
function selected(source: GitHubSource, resolved: SkillSource): string[] {
  const names = resolved.skills
    .filter((skill) => {
      if (source.skill !== undefined) return skill.name === source.skill;
      if (source.subpath === undefined) return true;
      const path = skill.path ?? "";
      return path === source.subpath || path.startsWith(`${source.subpath}/`);
    })
    .map((skill) => skill.name);
  if (names.length === 0) {
    const what = source.skill === undefined ? "no skills" : `no skill named ${source.skill}`;
    throw new InstallError({ code: "bad_request", message: `The source has ${what}` });
  }
  return names;
}

export function createSkillInstaller(options: SkillInstallerOptions): SkillInstaller {
  const homeDir = options.homeDir ?? homedir();
  const now = options.now ?? Date.now;
  const gitUrl = options.gitUrl ?? defaultGitUrl;
  const stagedById = new Map<string, StagedSkills>();
  const updatesById = new Map<string, StagedUpdate>();
  // FR-21: the library honours this as well as `telemetry: false`.
  process.env.DISABLE_TELEMETRY = "1";

  function parseGitHub(raw: string): GitHubSource {
    const source = parseInstallSource(raw);
    if (source.kind !== "github") {
      throw new InstallError({
        code: "bad_request",
        message: "npm: sources are packages; install them as a package",
      });
    }
    return source;
  }

  /**
   * Clone `source` at the commit its ref points at now and copy its skills into `stageDir`: the
   * one named `only`, else those the source selects.
   */
  async function stage({
    source,
    stageDir,
    only,
  }: {
    source: GitHubSource;
    stageDir: string;
    only?: string;
  }): Promise<{ commit: string; folders: Map<string, string>; descriptions: Map<string, string> }> {
    const url = gitUrl(source);
    const commit = await remoteCommit({ url, ref: source.ref });
    let resolved: SkillSource | undefined;
    try {
      resolved = await resolveSource(url, { ref: commit, cwd: stageDir });
      const names = only === undefined ? selected(source, resolved) : [only];
      if (only !== undefined && !resolved.skills.some((skill) => skill.name === only)) {
        throw new InstallError({
          code: "bad_request",
          message: `The source no longer has a skill named ${only}`,
        });
      }
      const result = await installSkills(resolved, {
        cwd: stageDir,
        scope: "project",
        agents: ["universal"],
        mode: "copy",
        lockfile: false,
        telemetry: false,
        symlinks: "reject",
        duplicates: "error",
        skills: names,
      });
      if (result.failed.length > 0) {
        throw failed(
          "Could not stage the skills",
          result.failed.map((failure) => `${failure.skill}: ${failure.message}`),
        );
      }
      const folders = new Map(result.installed.map((item) => [item.skill, item.path]));
      const descriptions = new Map(resolved.skills.map((skill) => [skill.name, skill.description]));
      return { commit, folders, descriptions };
    } catch (error) {
      throw asInstallError(error, `Could not fetch ${url}`);
    } finally {
      await resolved?.dispose();
    }
  }

  async function previewItem({
    name,
    folder,
    description,
    target,
    used,
  }: {
    name: string;
    folder: string;
    description: string;
    target: ResolvedTarget;
    used: { target: Set<string>; other: Set<string> };
  }): Promise<SkillPreviewItem> {
    return {
      name,
      description,
      skillMd: await readFile(join(folder, "SKILL.md"), "utf8"),
      files: await listFiles(folder),
      targetPath: join(target.skillsDir, name),
      clash: clashOf(name, used),
    };
  }

  async function preview({
    source: raw,
    target,
    previewId,
    expiresAt,
  }: {
    source: string;
    target: ResolvedTarget;
    previewId: string;
    expiresAt: number;
  }): Promise<Staged<SkillPreview>> {
    const source = parseGitHub(raw);
    const stageDir = join(options.stagingRoot, previewId);
    await mkdir(stageDir, { recursive: true });
    const dispose = async () => {
      stagedById.delete(previewId);
      await rm(stageDir, { recursive: true, force: true });
    };
    try {
      const staged = await stage({ source, stageDir });
      const used = await namesInUse(target, homeDir);
      const items = await Promise.all(
        [...staged.folders].map(([name, folder]) =>
          previewItem({
            name,
            folder,
            description: staged.descriptions.get(name) ?? "",
            target,
            used,
          }),
        ),
      );
      const [first, ...rest] = items;
      if (first === undefined) throw failed("No skill was staged");
      stagedById.set(previewId, {
        source: raw.trim(),
        commit: staged.commit,
        scope: target.scope,
        folders: staged.folders,
      });
      const preview: SkillPreview = {
        harness: "pi",
        kind: "skill",
        previewId,
        source: raw.trim(),
        commit: staged.commit,
        target: installTargetOf(target),
        items: [first, ...rest],
        expiresAt,
      };
      return { preview, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  /** Copy one staged skill into the target as `final`; returns the installed folder. */
  /**
   * Copy a staged skill to a dot-folder in the target's skills folder, renamed to `final`, with
   * its canopy record. The caller renames it into place, or deletes it on failure.
   */
  async function copyToTarget({
    folder,
    sourceName,
    final,
    source,
    commit,
    target,
  }: {
    folder: string;
    sourceName: string;
    final: string;
    source: string;
    commit: string;
    target: ResolvedTarget;
  }): Promise<string> {
    const temp = join(target.skillsDir, `.canopy-tmp-${randomUUID()}`);
    await cp(folder, temp, { recursive: true, errorOnExist: true, verbatimSymlinks: true });
    if (final !== sourceName) {
      const skillMd = join(temp, "SKILL.md");
      await writeFile(skillMd, renameSkillMd(await readFile(skillMd, "utf8"), final), "utf8");
    }
    await writeSkillRecord(temp, {
      version: 1,
      source,
      skill: sourceName,
      commit,
      scope: target.scope,
      installedAt: now(),
    });
    return temp;
  }

  async function placeSkill({
    folder,
    sourceName,
    final,
    staged,
    target,
  }: {
    folder: string;
    sourceName: string;
    final: string;
    staged: StagedSkills;
    target: ResolvedTarget;
  }): Promise<string> {
    const destination = join(target.skillsDir, final);
    let temp: string | undefined;
    try {
      temp = await copyToTarget({
        folder,
        sourceName,
        final,
        source: staged.source,
        commit: staged.commit,
        target,
      });
      if (await exists(destination)) {
        throw new InstallError({ code: "conflict", message: `${destination} already exists` });
      }
      await rename(temp, destination);
      return destination;
    } catch (error) {
      if (temp !== undefined) await rm(temp, { recursive: true, force: true });
      throw asInstallError(error, `Could not install ${final}`);
    }
  }

  /** An installed skill's folder and canopy record. FR-24: no record → `conflict`. */
  async function installedSkill(
    ref: InstallRef,
    target: ResolvedTarget,
  ): Promise<{ name: string; folder: string; record: SkillRecord }> {
    if (ref.kind !== "skill") throw new Error("skill installer: got a package ref");
    const name = ref.name;
    if (!SKILL_NAME.test(name)) {
      throw new InstallError({ code: "bad_request", message: `${name} is not a skill name` });
    }
    const folder = join(target.skillsDir, name);
    if (!(await exists(folder))) {
      throw new InstallError({ code: "not_found", message: `No skill ${name} in this scope` });
    }
    const record = await readSkillRecord(folder);
    if (record === undefined) {
      throw new InstallError({
        code: "conflict",
        message: `${name} was not installed by canopy; change it by hand`,
      });
    }
    return { name, folder, record };
  }

  /** FR-25: canopy-installed skills in the target whose source ref now points elsewhere. */
  async function checkUpdates(target: ResolvedTarget): ReturnType<SkillInstaller["checkUpdates"]> {
    const folders = (await readdir(target.skillsDir).catch(() => [])).filter(
      (folder) => !folder.startsWith("."),
    );
    const updates: AvailableUpdate[] = [];
    const failures: { ref: InstallRef; message: string }[] = [];
    await Promise.all(
      folders.map(async (name) => {
        const record = await readSkillRecord(join(target.skillsDir, name));
        if (record === undefined) return;
        const ref: InstallRef = { kind: "skill", name };
        try {
          const source = parseGitHub(record.source);
          const latest = await remoteCommit({ url: gitUrl(source), ref: source.ref });
          if (latest !== record.commit) updates.push({ ref, current: record.commit, latest });
        } catch (error) {
          failures.push({ ref, message: messageOf(error) });
        }
      }),
    );
    const byName = (a: { ref: InstallRef }, b: { ref: InstallRef }) =>
      JSON.stringify(a.ref).localeCompare(JSON.stringify(b.ref));
    return { updates: updates.sort(byName), failed: failures.sort(byName) };
  }

  /** FR-26: stage the skill's latest commit and diff its `SKILL.md` against the installed one. */
  async function previewUpdate({
    ref,
    target,
    previewId,
    expiresAt,
  }: {
    ref: InstallRef;
    target: ResolvedTarget;
    previewId: string;
    expiresAt: number;
  }): Promise<Staged<UpdatePreview>> {
    const { name, folder, record } = await installedSkill(ref, target);
    const source = parseGitHub(record.source);
    const stageDir = join(options.stagingRoot, previewId);
    await mkdir(stageDir, { recursive: true });
    const dispose = async () => {
      updatesById.delete(previewId);
      await rm(stageDir, { recursive: true, force: true });
    };
    try {
      const staged = await stage({ source, stageDir, only: record.skill });
      const stagedFolder = staged.folders.get(record.skill);
      if (stagedFolder === undefined) throw failed(`${record.skill} was not staged`);
      const before = await readFile(join(folder, "SKILL.md"), "utf8").catch(() => "");
      const fetched = await readFile(join(stagedFolder, "SKILL.md"), "utf8");
      const after = name === record.skill ? fetched : renameSkillMd(fetched, name);
      const diff = createTwoFilesPatch(
        `a/${name}/SKILL.md`,
        `b/${name}/SKILL.md`,
        before,
        after,
        record.commit,
        staged.commit,
      );
      updatesById.set(previewId, {
        name,
        sourceName: record.skill,
        source: record.source,
        commit: staged.commit,
        folder: stagedFolder,
      });
      const preview: UpdatePreview = {
        previewId,
        ref: { kind: "skill", name },
        target: installTargetOf(target),
        from: record.commit,
        to: staged.commit,
        diff,
        expiresAt,
      };
      return { preview, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }

  /**
   * Swap the installed folder for the staged one: the old folder moves aside, the new one moves
   * in, the old one is deleted. A failure puts the old folder back (FR-30). The switch is kept.
   */
  async function applyUpdate({
    staged: handle,
    target,
  }: {
    staged: Staged<UpdatePreview>;
    target: ResolvedTarget;
  }): Promise<InstallOutcome> {
    const update = updatesById.get(handle.preview.previewId);
    if (update === undefined) {
      throw new InstallError({ code: "not_found", message: "No such preview; preview again" });
    }
    const { folder } = await installedSkill({ kind: "skill", name: update.name }, target);
    const aside = join(target.skillsDir, `.canopy-old-${randomUUID()}`);
    let temp: string | undefined;
    let movedAside = false;
    try {
      temp = await copyToTarget({
        folder: update.folder,
        sourceName: update.sourceName,
        final: update.name,
        source: update.source,
        commit: update.commit,
        target,
      });
      await rename(folder, aside);
      movedAside = true;
      await rename(temp, folder);
      temp = undefined;
    } catch (error) {
      if (temp !== undefined) await rm(temp, { recursive: true, force: true });
      if (movedAside) await rename(aside, folder);
      throw asInstallError(error, `Could not update ${update.name}`);
    }
    await rm(aside, { recursive: true, force: true });
    return {
      installed: [{ kind: "skill", name: update.name, scope: target.scope, path: folder }],
      toolsNeedRestart: false,
    };
  }

  return {
    preview,

    async install({ staged: handle, target, picks }) {
      const staged = stagedById.get(handle.preview.previewId);
      if (staged === undefined) {
        throw new InstallError({ code: "not_found", message: "No such preview; preview again" });
      }
      const used = await namesInUse(target, homeDir);
      const finals = new Set<string>();
      const plan = picks.map((pick) => {
        const folder = staged.folders.get(pick.name);
        if (folder === undefined) {
          throw new InstallError({
            code: "bad_request",
            message: `No skill ${pick.name} in this preview`,
          });
        }
        const final = pick.rename ?? pick.name;
        if (pick.rename !== undefined && (!SKILL_NAME.test(final) || final.length > 64)) {
          throw new InstallError({
            code: "bad_request",
            message: `${final}: use lowercase letters, digits and hyphens (at most 64)`,
          });
        }
        if (final.startsWith(".") || final.includes("/") || final.includes("\\")) {
          throw new InstallError({ code: "bad_request", message: `${final} is not a folder name` });
        }
        if (finals.has(final)) {
          throw new InstallError({ code: "bad_request", message: `Two picks are named ${final}` });
        }
        finals.add(final);
        if (clashOf(final, used) === "target") {
          throw new InstallError({
            code: "conflict",
            message: `A skill named ${final} is already installed here; rename it`,
          });
        }
        return { folder, sourceName: pick.name, final };
      });
      await mkdir(target.skillsDir, { recursive: true });
      const placed: string[] = [];
      try {
        for (const step of plan) placed.push(await placeSkill({ ...step, staged, target }));
      } catch (error) {
        // FR-30: nothing this install wrote stays.
        await Promise.all(placed.map((path) => rm(path, { recursive: true, force: true })));
        throw error;
      }
      const installed: InstalledItem[] = plan.map((step, index) => ({
        kind: "skill",
        name: step.final,
        scope: target.scope,
        path: placed[index] ?? join(target.skillsDir, step.final),
      }));
      return { installed, toolsNeedRestart: false };
    },

    checkUpdates,
    previewUpdate,
    applyUpdate,

    /** FR-27: delete the folder. The routes clear its switch and last-seen row. */
    async uninstall({ ref, target }) {
      const { folder } = await installedSkill(ref, target);
      try {
        await rm(folder, { recursive: true, force: true });
      } catch (error) {
        throw asInstallError(error, `Could not delete ${folder}`);
      }
      return { toolsNeedRestart: false };
    },
  };
}
