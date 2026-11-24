/**
 * Switches and Settings views over a detection (loop factory FR-S2, FR-S7).
 *
 * Switches live only in canopy config. The injected `switches(projectId)` returns the effective map
 * for one project (its project switches over the global ones); a name with no switch is on
 * (`DEFAULT_SKILL_ENABLED`), except a skill bundled in a pi package, which is off (install FR-16).
 */
import { DEFAULT_SKILL_ENABLED } from "@pi-canopy/shared/projects/settings";
import type { DuplicateSkill, SkillView } from "@pi-canopy/shared/skills/skill-view";
import type { DetectedSkill, Detection } from "./detect";
import type { SeenSkill } from "./last-seen";

/** Effective on/off switches for one project, keyed by skill name. */
export type SkillSwitches = { readonly skills: Readonly<Record<string, boolean>> };

export const NO_SWITCHES: SkillSwitches = { skills: {} };

export type CatalogSkill = DetectedSkill & { readonly enabled: boolean };

/** Every detected skill of a project with its switch applied, in detection order. */
export type SkillCatalog = {
  readonly skills: readonly CatalogSkill[];
  readonly duplicates: readonly DuplicateSkill[];
};

export function isEnabled(switches: SkillSwitches, name: string): boolean {
  return switches.skills[name] ?? DEFAULT_SKILL_ENABLED;
}

/** A package's skill is off until the user turns it on (install FR-16). */
function isSkillOn(switches: SkillSwitches, skill: DetectedSkill): boolean {
  return skill.fromPackage === undefined
    ? isEnabled(switches, skill.name)
    : (switches.skills[skill.name] ?? false);
}

export function applySwitches(detection: Detection, switches: SkillSwitches): SkillCatalog {
  return {
    skills: detection.skills.map((skill) => ({
      ...skill,
      enabled: isSkillOn(switches, skill),
    })),
    duplicates: detection.duplicates,
  };
}

/** The enabled skills only, in catalog order. */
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
 * switch still names it and it was detected earlier (`lastSeen`) but is gone now; its row keeps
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
      enabled: skill.enabled,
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
        enabled: isEnabled(switches, name),
        missing: true,
        installedBy: "local",
      },
    ];
  });
  return [...present, ...missing];
}
