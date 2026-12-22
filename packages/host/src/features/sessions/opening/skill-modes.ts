/** Settings' skill modes on the skills pi found for a session (`skillsOverride`). */
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { SkillModes } from "@/features/protocol/messages";

/**
 * The skills a session has: without the ones that are `off`, and with the `manual` ones left out
 * of the system prompt. `auto` keeps the skill's own `disable-model-invocation`.
 */
export function applySkillModes(
  skills: readonly Skill[],
  { modes, otherwise }: SkillModes,
): Skill[] {
  const byName = new Map(Object.entries(modes));
  return skills.flatMap((skill) => {
    const mode = byName.get(skill.name) ?? otherwise;
    if (mode === "off") return [];
    return [mode === "manual" ? { ...skill, disableModelInvocation: true } : skill];
  });
}
