import { withoutSkillRefs } from "@/features/skills/skill-refs";

/** The most characters of the text's first line a placeholder title keeps. */
export const FIRST_LINE_TITLE_MAX = 80;

/**
 * A thread's placeholder title: the message's first line without `/skill:` references, which
 * steer the agent and are not part of the name. The model replaces it with a short title later.
 */
export function firstLineTitle(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
  const first = withoutSkillRefs(line) || line;
  return Array.from(first.trim()).slice(0, FIRST_LINE_TITLE_MAX).join("").trimEnd();
}
