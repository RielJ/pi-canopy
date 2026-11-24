/**
 * Renderers for the skills a thread picked (loop factory FR-S4, FR-S5, FR-S7). Wave 2 wires them:
 * `thread_skills` as a section, the run-first prefix into the first user turn.
 *
 * A skill is inlined the way pi's `/skill:name` expands it (`_expandSkillCommand`,
 * `@earendil-works/pi-coding-agent` 1.6.0 `dist/core/agent-session.js:1820-1834`): the
 * `SKILL.md` body without frontmatter, in a `<skill name location>` block that `parseSkillBlock`
 * reads back.
 *
 * A pick whose skill is gone from the catalog, or whose file cannot be read, is reported in
 * `missing` and left out (FR-S7: the caller writes the system entry). The switch does not apply
 * here: a pick was chosen from the enabled set when the thread was made and stays picked.
 */
import { readFileSync } from "node:fs";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import type { ThreadSkills } from "@pi-canopy/shared/threads/thread-doc";
import type { CatalogSkill, SkillCatalog } from "./catalog";

export const THREAD_SKILLS_SECTION_KEY = "thread_skills";
/** FR-S4: inlined skill text per thread, UTF-8 bytes. */
export const THREAD_SKILLS_BUDGET_BYTES = 24 * 1024;

/** Reads a skill file; tests inject one. */
export type ReadSkillFile = (path: string) => string;

const readUtf8: ReadSkillFile = (path) => readFileSync(path, "utf8");

export type ThreadSkillsRender = {
  /** `undefined` when nothing is inlined or listed. */
  readonly text: string | undefined;
  /** Picks left out because the skill or its file is gone, in pick order. */
  readonly missing: readonly string[];
};

/** pi's `/skill:name` block for one skill. */
export function skillBlock(skill: Pick<CatalogSkill, "name" | "path" | "baseDir">, body: string) {
  return `<skill name="${skill.name}" location="${skill.path}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
}

type Resolved = { readonly skill: CatalogSkill; readonly block: string };

function resolve(
  names: readonly string[],
  catalog: SkillCatalog,
  read: ReadSkillFile,
): { resolved: Resolved[]; missing: string[] } {
  const byName = new Map(catalog.skills.map((skill) => [skill.name, skill]));
  const resolved: Resolved[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const skill = byName.get(name);
    let content: string | undefined;
    try {
      content = skill === undefined ? undefined : read(skill.path);
    } catch {
      content = undefined;
    }
    if (skill === undefined || content === undefined) {
      missing.push(name);
      continue;
    }
    resolved.push({ skill, block: skillBlock(skill, stripFrontmatter(content).trim()) });
  }
  return { resolved, missing };
}

/**
 * FR-S4: the `thread_skills` section text. Picks that are not `runFirst` are inlined in pick order
 * while the blocks fit in {@link THREAD_SKILLS_BUDGET_BYTES}; from the first that does not fit,
 * each is listed as `REQUIRED: read <path> before you start`.
 */
export function renderThreadSkills(
  picked: ThreadSkills,
  catalog: SkillCatalog,
  read: ReadSkillFile = readUtf8,
): ThreadSkillsRender {
  const runFirst = new Set(picked.runFirst);
  const names = picked.picked.filter((name) => !runFirst.has(name));
  const { resolved, missing } = resolve(names, catalog, read);
  const inlined: string[] = [];
  const required: string[] = [];
  let used = 0;
  for (const { skill, block } of resolved) {
    const size = Buffer.byteLength(inlined.length === 0 ? block : `\n\n${block}`, "utf8");
    if (required.length === 0 && used + size <= THREAD_SKILLS_BUDGET_BYTES) {
      inlined.push(block);
      used += size;
    } else {
      required.push(`REQUIRED: read ${skill.path} before you start`);
    }
  }
  const parts = [...(inlined.length === 0 ? [] : [inlined.join("\n\n")]), ...required];
  return { text: parts.length === 0 ? undefined : parts.join("\n\n"), missing };
}

/**
 * FR-S5: the blocks of the `runFirst` skills, in order, for the start of the thread's first user
 * turn. Join with {@link withRunFirst}.
 */
export function runFirstPrefix(
  runFirst: readonly string[],
  catalog: SkillCatalog,
  read: ReadSkillFile = readUtf8,
): ThreadSkillsRender {
  const { resolved, missing } = resolve(runFirst, catalog, read);
  const text = resolved.map(({ block }) => block).join("\n\n");
  return { text: text === "" ? undefined : text, missing };
}

/** The first user turn: the run-first prefix, a blank line, then the message (as pi's args). */
export function withRunFirst(prefix: string | undefined, message: string): string {
  if (prefix === undefined) return message;
  const rest = message.trim();
  return rest === "" ? prefix : `${prefix}\n\n${rest}`;
}
