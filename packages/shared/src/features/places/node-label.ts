/**
 * A node's ID, such as `4B`, or `3A.4A` inside `3A`: its lead's ID, the row it was added in, and a
 * letter for the order of adding. It is given once and never changes, so its row can be old.
 */

export const HEAD_LABEL = "HEAD";

/** 1 is `A`, 26 is `Z`, 27 is `AA`. */
function letters(nth: number): string {
  let rest = nth;
  let text = "";
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    text = String.fromCharCode(65 + digit) + text;
    rest = (rest - 1 - digit) / 26;
  }
  return text;
}

/** All of an ID but its letters. Letters are counted per tree and prefix. */
export const labelPrefix = ({ leadLabel, row }: { leadLabel: string; row: number }): string =>
  leadLabel === HEAD_LABEL ? String(row) : `${leadLabel}.${row}`;

/** The ID of the `nth` node ever added with this prefix, from 1. */
export const nodeLabel = ({ prefix, nth }: { prefix: string; nth: number }): string =>
  `${prefix}${letters(nth)}`;

export type NodeRef =
  | { readonly kind: "label"; readonly label: string }
  | { readonly kind: "number"; readonly number: number };

const LABEL = /^(?:HEAD|[1-9]\d*[A-Z]+(?:\.[1-9]\d*[A-Z]+)*)$/;

/**
 * Reads `3A.4A` or `HEAD` in any letter case, `#14` and `14`. Null for anything else, which can
 * still be a thread id or a title.
 */
export function parseNodeRef(text: string): NodeRef | null {
  const bare = text.trim();
  const number = /^#?(\d+)$/.exec(bare)?.[1];
  if (number !== undefined) return { kind: "number", number: Number(number) };
  const label = bare.toUpperCase();
  return LABEL.test(label) ? { kind: "label", label } : null;
}
