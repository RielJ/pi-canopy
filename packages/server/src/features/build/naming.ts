/**
 * Names for a build thread's worktree and branch (FR-23):
 * `<dataDir>/worktrees/<rootId>/<thread-slug>-<id6>` on branch `pi-canopy/<thread-slug>-<id6>`.
 *
 * The slug comes from the thread title, so renaming a thread changes the name. Callers compute the
 * location once, when the worktree is first created, and keep it with the thread.
 */
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import slugify from "@sindresorhus/slugify";

/** Longest slug kept, so the path and the branch name stay short. */
export const MAX_SLUG_LENGTH = 40;

/** The slug used when the title has no ASCII letters or digits left (empty, emoji, CJK). */
export const FALLBACK_SLUG = "thread";

/** Branch prefix for every build branch. The app never deletes or pushes these (FR-26). */
export const BRANCH_PREFIX = "pi-canopy/";

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Lowercase ASCII letters, digits and single dashes, at most `MAX_SLUG_LENGTH` characters, with
 * no leading or trailing dash. Non-Latin scripts are transliterated where `slugify` can (Cyrillic,
 * Greek, accented Latin); anything left over is dropped. An empty result becomes `FALLBACK_SLUG`.
 */
export function threadSlug(title: string): string {
  const slug = slugify(title, { decamelize: false })
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug === "" ? FALLBACK_SLUG : slug;
}

/**
 * Six lowercase characters from the thread id. Pi Durable conversation ids are integers, so a
 * short id is zero-padded ("42" → "000042") and stays unique up to 999,999 threads. Any other id
 * (longer, or with characters outside `[a-z0-9]`) uses the first six hex digits of its SHA-256.
 */
export function shortThreadId(threadId: string): string {
  if (/^[a-z0-9]{1,6}$/.test(threadId)) return threadId.padStart(6, "0");
  return createHash("sha256").update(threadId).digest("hex").slice(0, 6);
}

export type BuildLocation = {
  /** Absolute worktree path: `<dataDir>/worktrees/<rootId>/<slug>-<id6>`. */
  readonly path: string;
  /** Branch name without `refs/heads/`: `pi-canopy/<slug>-<id6>`. */
  readonly branch: string;
};

export type BuildLocationResult =
  | ({ readonly kind: "ok" } & BuildLocation)
  | { readonly kind: "invalid"; readonly message: string };

/** The worktree path and branch for one build thread (FR-23). */
export function buildLocation(input: {
  readonly dataDir: string;
  readonly rootId: string;
  readonly threadId: string;
  readonly title: string;
}): BuildLocationResult {
  if (!SAFE_SEGMENT.test(input.rootId))
    return { kind: "invalid", message: `Invalid root id for a worktree path: "${input.rootId}".` };
  if (input.threadId === "")
    return { kind: "invalid", message: "Empty thread id for a worktree path." };
  const name = `${threadSlug(input.title)}-${shortThreadId(input.threadId)}`;
  return {
    kind: "ok",
    path: join(resolve(input.dataDir), "worktrees", input.rootId, name),
    branch: `${BRANCH_PREFIX}${name}`,
  };
}
