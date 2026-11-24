import { z } from "zod";

/**
 * Short thread ids (spec W11.1, W12.5): the shortest prefix of a thread id, at least
 * `MIN_SHORT_ID_LENGTH` characters, that no other thread id starts with. The server computes them
 * over all threads (deleted ones excluded) and sends them as `shortId`. An id shorter than the
 * minimum is its own short id. When one id is a prefix of another, the shorter one's short id is
 * the whole id.
 */

export const MIN_SHORT_ID_LENGTH = 4;

export const ShortIdSchema = z.string().min(1);
export type ShortId = z.infer<typeof ShortIdSchema>;

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i += 1;
  return i;
}

/** Maps each id to its short id. Duplicate ids map to themselves. Runs in O(n log n). */
export function shortIds(ids: Iterable<string>): Map<string, string> {
  const sorted = [...new Set(ids)].sort();
  const result = new Map<string, string>();
  sorted.forEach((id, i) => {
    const prev = sorted[i - 1];
    const next = sorted[i + 1];
    const shared = Math.max(
      prev === undefined ? 0 : commonPrefixLength(prev, id),
      next === undefined ? 0 : commonPrefixLength(id, next),
    );
    const length = Math.min(id.length, Math.max(MIN_SHORT_ID_LENGTH, shared + 1));
    result.set(id, id.slice(0, length));
  });
  return result;
}

/** The thread link target `thread:<shortId>` (W12.5), or `null` when `href` is not one. */
export function parseThreadLinkShortId(href: string): string | null {
  const match = /^thread:([^\s/]+)$/.exec(href);
  return match?.[1] ?? null;
}
