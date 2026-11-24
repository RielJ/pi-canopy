/**
 * `/skill:name` references in a user message (F26). The composer's skill picker inserts the short
 * reference; the message is stored and shown with it. Only the model sees the skill's text: the
 * skills extension's `beforeRequest` hook (`section.ts`) puts one `<skill>` block per referenced
 * skill (`skillBlock`, pi's `/skill:name` format) before the message text, once per name.
 *
 * A name that is not an enabled skill of the thread's project stays plain text; the send writes
 * its notice (`SkillsFeature.skillsAtSend`, FR-S7 and F18 rules).
 *
 * The web chip parses the same token (`web/src/features/chat/content/skill-refs.ts`); keep the two
 * patterns in step.
 */
import type { UserMessage } from "@earendil-works/pi-ai";
import { prefixUserInput } from "./send-skills";

/** A `/skill:` token at the start of the text or after whitespace or `(`. */
const SKILL_REF = /(?<![^\s(])\/skill:([A-Za-z0-9][\w-]*)/g;
/** Blocks already inlined (the run-first prefix); a `/skill:` inside a skill body is not a reference. */
const SKILL_BLOCK = /<skill name="[^"]*" location="[^"]*">[\s\S]*?<\/skill>/g;

/** The `/skill:` names in `text`, each once, in first-seen order. */
export function skillRefs(text: string): string[] {
  const outside = text.replace(SKILL_BLOCK, "");
  return [...new Set([...outside.matchAll(SKILL_REF)].map((match) => match[1] ?? ""))];
}

/** `text` without its `/skill:` references, spaces collapsed where they stood. */
export function withoutSkillRefs(text: string): string {
  return text
    .replace(SKILL_REF, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** The text parts of a user message, joined. */
export function userMessageText(message: UserMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/**
 * `message` with a block for each referenced name that `blockFor` resolves, before its text.
 * The same object when nothing resolves, so a caller can tell nothing changed.
 */
export function expandSkillRefs(
  message: UserMessage,
  blockFor: (name: string) => string | undefined,
): UserMessage {
  const blocks = skillRefs(userMessageText(message)).flatMap((name) => {
    const block = blockFor(name);
    return block === undefined ? [] : [block];
  });
  if (blocks.length === 0) return message;
  return { ...message, content: prefixUserInput(blocks.join("\n\n"), message.content) };
}
