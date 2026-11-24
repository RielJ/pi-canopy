import { Badge } from "@/components/ui/badge";
import { PuzzleIcon } from "lucide-react";

/**
 * F26: a `/skill:name` reference in a user message renders as a chip. The server inlines the skill
 * for the model (`server/src/features/skills/skill-refs.ts`, same token pattern; keep in step).
 * The message text keeps the short reference.
 */
const SKILL_REF = /(?<![^\s(])\/skill:([A-Za-z0-9][\w-]*)/g;

/**
 * The remark step parks each reference as a link to this path (as the thread links do: streamdown's
 * sanitizer keeps a path) and `skillRefName` reads it back.
 */
const SKILL_PATH = "/~skill/";

type MdastNode = { type: string; value?: string; url?: string; children?: MdastNode[] };

function splitText(value: string): MdastNode[] {
  const out: MdastNode[] = [];
  let last = 0;
  for (const match of value.matchAll(SKILL_REF)) {
    const start = match.index;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    out.push({
      type: "link",
      url: `${SKILL_PATH}${match[1] ?? ""}`,
      children: [{ type: "text", value: match[0] }],
    });
    last = start + match[0].length;
  }
  if (out.length === 0) return [{ type: "text", value }];
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** Turns `/skill:name` in text (not in code or an existing link) into a parked link. */
export function parkSkillRefs(node: MdastNode): void {
  if (node.type === "link" || node.children === undefined) return;
  node.children = node.children.flatMap((child) =>
    child.type === "text" && child.value !== undefined ? splitText(child.value) : [child],
  );
  for (const child of node.children) parkSkillRefs(child);
}

/** The skill name of a parked reference link, or undefined for any other href. */
export function skillRefName(href: string | undefined): string | undefined {
  if (href?.startsWith(SKILL_PATH) !== true) return undefined;
  return href.slice(SKILL_PATH.length) || undefined;
}

/**
 * The chip a reference renders as. Two texts (F54): a screen reader reads "skill tdd"
 * (`select-none` keeps it out of a copied selection), and a selection copies `/skill:tdd` as
 * typed (`aria-hidden` keeps it from the reader; the `/skill:` prefix is visually hidden).
 */
export function SkillRefChip({ name }: { name: string }) {
  return (
    <Badge
      variant="outline"
      className="mx-0.5 max-w-full align-middle font-mono"
      title={`/skill:${name}`}
    >
      <PuzzleIcon data-icon="inline-start" aria-hidden />
      <span className="sr-only select-none">skill {name}</span>
      <span aria-hidden className="truncate">
        <span className="sr-only">/skill:</span>
        {name}
      </span>
    </Badge>
  );
}
