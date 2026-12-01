/**
 * File links (spec W10.7): resolve a path an agent wrote against a thread's tool directory and
 * read it, read-only. Never runs a shell; the only child process is the git listing.
 *
 * Resolution:
 * 1. Absolute paths must lie inside the directory and are made relative to it.
 * 2. An exact repo-relative path wins.
 * 3. Otherwise a relative path is a suffix of whole segments, matched over `git ls-files --cached
 *    --others --exclude-standard`: one match resolves, several are `ambiguous`.
 *
 * Refused (`invalid`): paths that leave the directory (`..`, absolute paths outside it, symlinks
 * whose target is outside it), anything under `.git`, and the protected config and secret paths
 * (spec §8). The symlink and protected checks run on the real path, so a link cannot reach them.
 *
 * Refused (`secret`): secret files (`secret-files.ts`) unless `allowSecrets`.
 */
import { open, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { FILE_AMBIGUOUS_CANDIDATES_MAX } from "@pi-canopy/shared/api/endpoints";
import type { FileLister } from "./file-list";
import { isSecretPath } from "./secret-files";

/** Text past this many bytes is cut, and the result says `truncated`. */
export const FILE_CONTENT_MAX_BYTES = 512 * 1024;
/** A NUL byte in this many leading bytes marks a file binary, as git's own check does. */
const BINARY_SNIFF_BYTES = 8 * 1024;
/** An image file up to this size carries its bytes, so the viewer can show it. */
export const IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/** Image types a browser shows in `<img>`, by lowercase extension. */
const IMAGE_MIME_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".ico", "image/x-icon"],
  // Safe as a preview: the web app shows it through `<img>`, where an SVG's scripts never run.
  [".svg", "image/svg+xml"],
]);

function imageMimeType(path: string): string | undefined {
  return IMAGE_MIME_BY_EXTENSION.get(extname(path).toLowerCase());
}

/** How many leading bytes to read: an image whole (up to its cap), anything else its text cap. */
export function fileReadLimit(path: string): number {
  return imageMimeType(path) === undefined ? FILE_CONTENT_MAX_BYTES : IMAGE_PREVIEW_MAX_BYTES;
}

export type FileResult =
  | {
      readonly kind: "ok";
      /** Repo-relative, as resolved (the link's path, not a symlink's target). */
      readonly path: string;
      readonly content: string;
      readonly truncated: boolean;
      readonly binary: boolean;
      readonly size: number;
      /** A whole image file, base64, for a preview (see {@link IMAGE_PREVIEW_MAX_BYTES}). */
      readonly image?: { readonly mimeType: string; readonly data: string };
    }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "secret"; readonly message: string }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "ambiguous"; readonly message: string; readonly candidates: string[] };

export type ReadThreadFileInput = {
  /** The thread's tool directory: its build worktree, else the root's repo. */
  readonly dir: string;
  /** The path as the agent wrote it. */
  readonly path: string;
  readonly lister: FileLister;
  /** Absolute files or directories that are never read, even through a link (spec §8). */
  readonly protectedPaths: readonly string[];
  /** `config.json` `files.allowSecrets`: read secret files ({@link isSecretPath}) too. */
  readonly allowSecrets: boolean;
};

const OUTSIDE = "The path is outside the thread's directory";

function invalid(message: string): FileResult {
  return { kind: "invalid", message };
}

/** The `secret` refusal for `rel`, or undefined when it may be read. */
export function secretRefusal(rel: string, allowSecrets: boolean): FileResult | undefined {
  if (allowSecrets || !isSecretPath(rel)) return undefined;
  return {
    kind: "secret",
    message: `${rel} looks like a secret file; the viewer does not open it`,
  };
}

function notFound(path: string): FileResult {
  return { kind: "not_found", message: `No file matches ${path}` };
}

/** `child` relative to `parent`, or undefined when it is not inside it (or is `parent` itself). */
function inside(parent: string, child: string): string | undefined {
  const rel = relative(parent, child);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return rel;
}

/** Whether absolute `path` lies inside `dir`, as given or as its real path (macOS `/var`). */
export async function isInsideDir(dir: string, path: string): Promise<boolean> {
  if (!isAbsolute(path)) return false;
  const target = normalize(path);
  return inside(dir, target) !== undefined || inside(await realOrSelf(dir), target) !== undefined;
}

function underGit(rel: string): boolean {
  return rel.split(sep).includes(".git");
}

async function realOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function readThreadFile(input: ReadThreadFileInput): Promise<FileResult> {
  if (input.path.includes("\0")) return invalid("The path contains a NUL byte");
  let root: string;
  try {
    root = await realpath(input.dir);
  } catch {
    return { kind: "not_found", message: "The thread's directory does not exist" };
  }

  let rel: string;
  if (isAbsolute(input.path)) {
    // Accept the directory as given or its real path (macOS `/var` is `/private/var`).
    const found = inside(input.dir, normalize(input.path)) ?? inside(root, normalize(input.path));
    if (found === undefined) return invalid(OUTSIDE);
    rel = found;
  } else {
    const found = inside(root, join(root, input.path));
    if (found === undefined) return invalid(OUTSIDE);
    rel = found;
  }
  if (underGit(rel)) return invalid("Paths under .git are not readable");

  if (await isFile(join(root, rel))) return readChecked({ root, rel, input });
  if (isAbsolute(input.path)) return notFound(input.path);

  const suffix = `${sep}${rel}`;
  const matches = (await input.lister.list(root)).filter(
    (file) => file === rel || file.endsWith(suffix),
  );
  const [only, ...rest] = matches;
  if (only === undefined) return notFound(input.path);
  if (rest.length > 0) {
    return {
      kind: "ambiguous",
      message: `${matches.length} files match ${input.path}`,
      candidates: matches.slice(0, FILE_AMBIGUOUS_CANDIDATES_MAX),
    };
  }
  if (underGit(only)) return invalid("Paths under .git are not readable");
  return readChecked({ root, rel: only, input });
}

/** Check the real path against the directory and the protected paths, then read it. */
async function readChecked({
  root,
  rel,
  input,
}: {
  root: string;
  rel: string;
  input: ReadThreadFileInput;
}): Promise<FileResult> {
  let real: string;
  try {
    real = await realpath(join(root, rel));
  } catch {
    return notFound(input.path);
  }
  const realRel = inside(root, real);
  if (realRel === undefined) return invalid(`${rel} links outside the thread's directory`);
  if (underGit(realRel)) return invalid("Paths under .git are not readable");
  // The link's name and its target's both count, so a link cannot rename a secret readable.
  const secret =
    secretRefusal(rel, input.allowSecrets) ?? secretRefusal(realRel, input.allowSecrets);
  if (secret !== undefined) return secret;
  for (const path of input.protectedPaths) {
    const guarded = await realOrSelf(path);
    // A protected path that holds the thread's directory guards what is around it, not the
    // thread's own files: build worktrees live under dataDir. Links out were refused above.
    if (root === guarded || inside(guarded, root) !== undefined) continue;
    if (real === guarded || inside(guarded, real) !== undefined) {
      return invalid(`${rel} is a protected config or secret path`);
    }
  }
  return readContent(real, rel, input.path);
}

async function readContent(real: string, rel: string, asked: string): Promise<FileResult> {
  let handle;
  try {
    handle = await open(real, "r");
  } catch {
    return notFound(asked);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return notFound(asked);
    const length = Math.min(info.size, fileReadLimit(rel));
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return fileContent({
      path: rel.split(sep).join("/"),
      bytes: buffer.subarray(0, bytesRead),
      size: info.size,
    });
  } finally {
    await handle.close();
  }
}

/**
 * The `ok` result for a file's leading bytes (at most {@link fileReadLimit}) and its full size:
 * binary when a NUL shows up early, else UTF-8 text cut at {@link FILE_CONTENT_MAX_BYTES},
 * truncated when bytes are missing. An image file read whole also carries its bytes as `image`.
 */
export function fileContent({
  path,
  bytes,
  size,
}: {
  path: string;
  bytes: Buffer;
  size: number;
}): FileResult {
  const binary = bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0);
  const text = bytes.subarray(0, FILE_CONTENT_MAX_BYTES);
  // `write` alone keeps a multi-byte character cut by the limit back instead of mangling it.
  const content = binary ? "" : new StringDecoder("utf8").write(text);
  const result: Extract<FileResult, { kind: "ok" }> = {
    kind: "ok",
    path,
    content,
    truncated: !binary && size > text.length,
    binary,
    size,
  };
  const mimeType = imageMimeType(path);
  if (mimeType === undefined || bytes.length !== size) return result;
  return { ...result, image: { mimeType, data: bytes.toString("base64") } };
}
