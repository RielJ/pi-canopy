/**
 * SP-15: muted hues for tag pills. Each pairs a light (100 bg / 800 text) and a dark (950 bg / 200
 * text) Tailwind step; both pairs clear 4.5:1 text contrast on their own background. Full class
 * strings, so Tailwind sees them.
 */
export const TAG_PALETTE = [
  "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  "bg-lime-100 text-lime-800 dark:bg-lime-950 dark:text-lime-200",
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  "bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-200",
  "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
  "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950 dark:text-fuchsia-200",
] as const;

/** 32-bit FNV-1a over the UTF-16 code units of `text`. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** The pill classes for `tag`: the same name always gets the same color. */
export function tagColor(tag: string): (typeof TAG_PALETTE)[number] {
  return TAG_PALETTE[fnv1a(tag) % TAG_PALETTE.length] ?? TAG_PALETTE[0];
}
