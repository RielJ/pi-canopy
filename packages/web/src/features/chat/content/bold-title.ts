/**
 * A bold title: a top-level paragraph that is nothing but one short bold run, which models write
 * in place of a markdown heading (`**Why this is weak**`). The outline lists it as a heading below
 * h6, and the rendered paragraph carries `data-outline-heading` so scrolling can find it. A bold
 * lead-in followed by more text, a bold list item and a long bold sentence are not titles.
 */

/** The outline level of a bold title: one below h6, so it nests under every real heading. */
export const BOLD_TITLE_LEVEL = 7;

/** Longer bold runs are emphasis, not titles. */
const MAX_TITLE_LENGTH = 80;

/** The attribute the renderer puts on a bold title's paragraph. */
export const BOLD_TITLE_ATTRIBUTE = "data-outline-heading";

/** The title's outline label (a trailing colon dropped), or undefined when `text` can't be one. */
export function boldTitleLabel(text: string): string | undefined {
  const label = text.replaceAll(/\s+/g, " ").trim().replace(/:$/, "").trim();
  return label === "" || label.length > MAX_TITLE_LENGTH ? undefined : label;
}

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  children?: HastNode[];
  properties?: Record<string, string | number | boolean | readonly (string | number)[] | null>;
};

function hastText(node: HastNode): string {
  return node.value ?? node.children?.map(hastText).join("") ?? "";
}

function isBlankText(node: HastNode): boolean {
  return node.type === "text" && (node.value ?? "").trim() === "";
}

/**
 * Rehype step: marks each top-level bold-title `<p>` with `data-outline-heading`. It runs after
 * streamdown's sanitizer, which strips the attribute when an earlier step sets it.
 */
export function markBoldTitles(root: HastNode): void {
  for (const node of root.children ?? []) {
    if (node.type !== "element" || node.tagName !== "p") continue;
    const parts = (node.children ?? []).filter((child) => !isBlankText(child));
    const only = parts.length === 1 ? parts[0] : undefined;
    if (only?.tagName !== "strong" || boldTitleLabel(hastText(only)) === undefined) continue;
    node.properties = { ...node.properties, dataOutlineHeading: "" };
  }
}
