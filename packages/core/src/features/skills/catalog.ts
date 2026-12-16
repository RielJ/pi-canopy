/**
 * Skill modes and Settings views over a detection (loop factory FR-S2, FR-S7).
 *
 * Modes live only in canopy config. The injected `switches(projectId)` returns the effective map for
 * one project (its project modes over the global ones); a name with no mode is `manual`
 * (`DEFAULT_SKILL_MODE`), a package's skill included (install FR-16: it never joins the catalog
 * until the user picks Auto).
 */
import { DEFAULT_SKILL_MODE, type SkillMode } from "@pi-canopy/shared/settings/project-settings";
import type { DuplicateSkill, SkillView } from "@pi-canopy/shared/installs/skills-extensions";
import type { DetectedSkill, Detection } from "@/features/harness/pi/installs/detect-skills";
import type { SeenSkill } from "./last-seen";

/** Effective skill modes for one project, keyed by skill name. */
export type SkillSwitches = { readonly skills: Readonly<Record<string, SkillMode>> };

export const NO_SWITCHES: SkillSwitches = { skills: {} };

/**
 * A detected skill with its mode applied. `enabled` is `mode !== "off"`: the skill can load (a
 * pick or a `/skill:` ref); only an `auto` skill is listed in the skills section.
 */
export type CatalogSkill = DetectedSkill & { readonly mode: SkillMode; readonly enabled: boolean };

/** Every detected skill of a project with its mode applied, in detection order. */
export type SkillCatalog = {
  readonly skills: readonly CatalogSkill[];
  readonly duplicates: readonly DuplicateSkill[];
};

export function modeOf(switches: SkillSwitches, name: string): SkillMode {
  return switches.skills[name] ?? DEFAULT_SKILL_MODE;
}

export function applySwitches(detection: Detection, switches: SkillSwitches): SkillCatalog {
  return {
    skills: detection.skills.map((skill) => {
      const mode = modeOf(switches, skill.name);
      return { ...skill, mode, enabled: mode !== "off" };
    }),
    duplicates: detection.duplicates,
  };
}

/** The skills the agent picks for itself (`auto`), in catalog order: the skills section lists these. */
export function autoSkills(skills: readonly CatalogSkill[]): readonly CatalogSkill[] {
  return skills.filter((skill) => skill.mode === "auto");
}

/** The skills that can load (`manual` or `auto`), in catalog order. */
export function enabledSkills(catalog: SkillCatalog): readonly CatalogSkill[] {
  return catalog.skills.filter((skill) => skill.enabled);
}

/**
 * A catalog split for loading a thread's picks (F18: the switch wins): `enabled` is the catalog
 * a pick may load from, `onDisk` every detected name, `switchedOff` the detected names switched off.
 */
export function loadable(catalog: SkillCatalog): {
  readonly enabled: SkillCatalog;
  readonly onDisk: ReadonlySet<string>;
  readonly switchedOff: ReadonlySet<string>;
} {
  return {
    enabled: { skills: enabledSkills(catalog), duplicates: catalog.duplicates },
    onDisk: new Set(catalog.skills.map((skill) => skill.name)),
    switchedOff: new Set(catalog.skills.filter((s) => !s.enabled).map((s) => s.name)),
  };
}

/**
 * Settings rows: every detected skill, then the missing ones (FR-S7). A skill is missing when a
 * mode still names it and it was detected earlier (`lastSeen`) but is gone now; its row keeps
 * the last known path, description and scope.
 */
export function skillViews({
  catalog,
  switches,
  lastSeen,
}: {
  catalog: SkillCatalog;
  switches: SkillSwitches;
  lastSeen: ReadonlyMap<string, SeenSkill>;
}): SkillView[] {
  const present = catalog.skills.map((skill): SkillView => {
    const view: SkillView = {
      name: skill.name,
      description: skill.description,
      path: skill.path,
      scope: skill.scope,
      mode: skill.mode,
      missing: false,
      installedBy: skill.installedBy,
    };
    return skill.fromPackage === undefined ? view : { ...view, fromPackage: skill.fromPackage };
  });
  const names = new Set(catalog.skills.map((skill) => skill.name));
  const missing = Object.keys(switches.skills).flatMap((name): SkillView[] => {
    const seen = lastSeen.get(name);
    if (names.has(name) || seen === undefined) return [];
    return [
      {
        name,
        description: seen.description,
        path: seen.path,
        scope: seen.scope,
        mode: modeOf(switches, name),
        missing: true,
        installedBy: "local",
      },
    ];
  });
  return [...present, ...missing];
}
