/** One page of a list, and where it sits: `first`/`last` count from 1 (0 for an empty list). */
export type Page<T> = {
  readonly items: readonly T[];
  /** Zero-based, clamped into range. */
  readonly page: number;
  /** At least 1, so an empty list still has a page. */
  readonly pageCount: number;
  readonly first: number;
  readonly last: number;
  readonly total: number;
};

/**
 * Cuts page `page` of `size` from `items`. A page past the end (the list shrank after an uninstall
 * or a narrower filter) clamps to the last page, so the caller never shows an empty page.
 */
export function pageOf<T>({
  items,
  page,
  size,
}: {
  items: readonly T[];
  page: number;
  size: number;
}): Page<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(0, page), pageCount - 1);
  const start = current * size;
  const slice = items.slice(start, start + size);
  return {
    items: slice,
    page: current,
    pageCount,
    first: slice.length === 0 ? 0 : start + 1,
    last: start + slice.length,
    total,
  };
}
