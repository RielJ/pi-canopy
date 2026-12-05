import { isAbsolute, normalize, resolve } from "node:path";
import type { ThreadSkillsView } from "@pi-canopy/shared/tree-metrics/thread-stats";
import type { ThreadSkills } from "@pi-canopy/shared/threads/thread-doc";
import type { SkillCatalog } from "./catalog";
import type { ReadSkillFile } from "./thread-skills";

/**
 * True when the read tool's `path` names the skill's `SKILL.md`: the same absolute path (after
 * `~/` expands), or a relative path the skill's path ends with (a project skill read from a
 * worktree, `.agents/skills/x/SKILL.md`).
 */
export function readsSkill(readPath: string, skillPath: string, homeDir: string): boolean {
  const expanded = readPath.startsWith("~/") ? `${homeDir}/${readPath.slice(2)}` : readPath;
  if (isAbsolute(expanded)) return resolve(expanded) === resolve(skillPath);
  const relative = normalize(expanded);
  if (relative.startsWith("..")) return false;
  return normalize(skillPath).endsWith(`/${relative}`);
}

/**
 * Pure: a thread's skills for the side panel (SP-11). Picks load from `enabled`; a pick not on
 * disk, or one whose file cannot be read, is missing; one on disk but switched off is
 * `switched_off`. `readPaths` are the read tool's paths in the thread's own entries.
 */
export function threadSkillsView(input: {
  readonly skills: ThreadSkills | undefined;
  readonly catalog: {
    readonly enabled: SkillCatalog;
    readonly onDisk: ReadonlySet<string>;
    readonly switchedOff: ReadonlySet<string>;
  };
  readonly readPaths: readonly string[];
  readonly homeDir: string;
  readonly read: ReadSkillFile;
}): ThreadSkillsView {
  const picks = input.skills?.picked ?? [];
  const runFirst = new Set(input.skills?.runFirst ?? []);
  const byName = new Map(input.catalog.enabled.skills.map((skill) => [skill.name, skill]));
  const picked: ThreadSkillsView["picked"] = [];
  const missing: ThreadSkillsView["missing"] = [];
  for (const name of picks) {
    if (input.catalog.switchedOff.has(name)) {
      missing.push({ name, reason: "switched_off" });
      continue;
    }
    const skill = byName.get(name);
    let bytes: number | undefined;
    try {
      bytes = skill === undefined ? undefined : Buffer.byteLength(input.read(skill.path), "utf8");
    } catch {
      bytes = undefined;
    }
    if (bytes === undefined) missing.push({ name, reason: "missing" });
    else picked.push({ name, bytes, runFirst: runFirst.has(name) });
  }
  const pickedNames = new Set(picks);
  const read = input.catalog.enabled.skills
    .filter(
      (skill) =>
        !pickedNames.has(skill.name) &&
        input.readPaths.some((path) => readsSkill(path, skill.path, input.homeDir)),
    )
    .map((skill) => skill.name);
  return { picked, read, missing };
}
