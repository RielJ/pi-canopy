import { z } from "zod";

/** The repository paths a Build node owns (thread-structure FR-P2). */

const GLOB_CHARACTERS = /[*?[\]{}!]/;

/**
 * FR-P4: one `owns` entry, normalized: no leading `./`, no trailing `/`, no empty or `.` segments.
 * A leading `/` (an absolute path), a `..` segment or a glob character is rejected (§8).
 */
export const OwnedPathSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((raw, ctx) => {
    if (raw.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(raw)) {
      ctx.addIssue({ code: "custom", message: `"${raw}" is absolute; use a repository path` });
    }
    if (GLOB_CHARACTERS.test(raw)) {
      ctx.addIssue({ code: "custom", message: `"${raw}" has a glob character; use a path prefix` });
    }
    if (raw.split(/[\\/]/).includes("..")) {
      ctx.addIssue({ code: "custom", message: `"${raw}" leaves its directory with ..` });
    }
  })
  .transform(normalizeOwnedPath)
  .pipe(z.string().min(1, { message: "an owned path names a file or directory" }));

/** FR-P4: the path's segments joined by `/`, without `.` and empty segments. */
export function normalizeOwnedPath(path: string): string {
  return path
    .trim()
    .split(/[\\/]/)
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

/**
 * A node's whole `owns`: its plan branch's paths, then the ones its parent granted after Launch
 * (`ThreadDoc.ownsGranted`). Normalized, first occurrence kept.
 */
export function ownsWithGranted(input: {
  readonly planned: readonly string[] | undefined;
  readonly granted: readonly string[] | undefined;
}): string[] {
  const all = [...(input.planned ?? []), ...(input.granted ?? [])]
    .map(normalizeOwnedPath)
    .filter((path) => path !== "");
  return [...new Set(all)];
}

/** FR-P3: `a` equals `b`, or one is a path-segment prefix of the other (`a/b` ⊃ `a/b/c`). */
export function ownedPathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}
