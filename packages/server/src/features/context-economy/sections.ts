/**
 * Constant system-prompt sections: the caveman-milk mode text and the condensed-milk explainer.
 * Each text is computed once per mode and returned unchanged on every request, so the prompt-cache
 * prefix stays byte-stable (context-economy-port skill, "Keep the cache prefix byte-stable").
 */
import { section, type PromptSection } from "@earendil-works/pi-durable";
import { type CavemanMode, computeInjection } from "./vendor/caveman-milk/injection";
import { CAVEMAN_SKILL_MD } from "./vendor/caveman-milk/skill";

export type { CavemanMode } from "./vendor/caveman-milk/injection";
export { VALID_MODES as CAVEMAN_MODES } from "./vendor/caveman-milk/injection";

/** Name of the recall tool the explainer points at. */
export const RECALL_TOOL_NAME = "recall";

/**
 * condensed-milk's explainer (@tomooshi/condensed-milk-pi@1.14.0 index.ts:320, `CM_EXPLAINER_BODY`),
 * adapted to pi-canopy: the tool is `recall`, and filtered results carry a `[raw: <sha256>]`
 * marker. Any edit busts every thread's prompt cache once.
 */
export const EXPLAINER_TEXT =
  "condensed-milk: some command output is shown filtered, ending in `[raw: <sha256>]`; old tool\n" +
  "results and long tool-call arguments can appear as `[cm-masked bash|read|recall|arg #id] …` to\n" +
  `keep the prompt cache stable. To see one exactly as it was first shown, call \`${RECALL_TOOL_NAME}\`\n` +
  "with the id or the sha256 (add `grep`, or `offset`/`limit`, for part of it; `raw` for the text\n" +
  "from before a filter). To see the current state, re-run the command or re-read the file. Each\n" +
  "costs one step, so do it only when the next step needs the content. Never copy a placeholder\n" +
  "into a new tool call.";

export const EXPLAINER_SECTION_KEY = "condensed_milk";
export const CAVEMAN_SECTION_KEY = "caveman";

/** The caveman text for `mode`, "" for "off". Upstream prefixes "\n\n" for appending to a prompt; a section has no need. */
export function cavemanText(mode: CavemanMode): string {
  return computeInjection(mode, CAVEMAN_SKILL_MD).replace(/^\n+/, "");
}

export type SectionText = { readonly key: string; readonly text: string };

/** The section texts in prompt order: caveman (omitted for "off"), then the explainer. */
export function sectionTexts(mode: CavemanMode): readonly SectionText[] {
  const caveman = cavemanText(mode);
  const explainer = { key: EXPLAINER_SECTION_KEY, text: EXPLAINER_TEXT };
  return caveman === "" ? [explainer] : [{ key: CAVEMAN_SECTION_KEY, text: caveman }, explainer];
}

/** `sectionTexts(mode)` as Durable sections; each renders its constant text and ignores its input. */
export function buildSections(mode: CavemanMode): readonly PromptSection[] {
  return sectionTexts(mode).map(({ key, text }) => section(key, () => text));
}
