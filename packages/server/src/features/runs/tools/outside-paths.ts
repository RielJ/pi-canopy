/**
 * Outside paths for the discuss tools: a path that starts with `/` or `~/` names a file on the live
 * filesystem outside the repository. The secret deny-list refuses some paths always; every other
 * outside path is readable once the user grants a folder above it (`outsideReadGrants` on the
 * thread doc). Without a grant the tool returns an `outside-read-request` result that ends the turn.
 */
import { realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import {
  OUTSIDE_READ_REQUEST_KIND,
  type OutsideReadRequestDetails,
} from "@pi-canopy/shared/api/endpoints";
import { isSecretPath } from "@/features/files/secret-files";
import { capture } from "./exec";
import { safeGitArgv } from "./git-safety";
import { isWithin } from "./paths";

/** What a discuss tool needs to decide on outside paths for one thread. */
export type OutsideAccess = {
  /** The home directory `~` expands to. */
  readonly home: string;
  /** Server config, data dir, and `auth.json` (the files feature's protected paths). */
  readonly protectedPaths: readonly string[];
  /** Real folders the user allowed for this thread. */
  readonly grants: readonly string[];
};

/** Folders under home that are never readable. */
const HOME_SECRET_DIRS = [".pi/agent/sessions", ".ssh", ".aws", ".gnupg", ".config/gh"];
/** Files under home that are never readable. */
const HOME_SECRET_FILES = [".netrc", ".npmrc", ".docker/config.json"];

/** True for `/…`, `~`, and `~/…`: the forms the discuss tools read from the live filesystem. */
export function isOutsidePath(raw: string): boolean {
  return raw.startsWith("/") || raw === "~" || raw.startsWith("~/");
}

/** Expand a leading `~` and normalize; `raw` must satisfy `isOutsidePath`. */
export function expandOutsidePath(raw: string, home: string): string {
  if (raw === "~") return resolve(home);
  return raw.startsWith("~/") ? resolve(home, raw.slice(2)) : resolve(raw);
}

export type DenyList = {
  /** Folders whose contents are never readable (lexical and real forms). */
  readonly dirs: readonly string[];
  /** Exact files that are never readable (lexical and real forms). */
  readonly files: readonly string[];
};

async function withRealForm(paths: readonly string[]): Promise<string[]> {
  const real = await Promise.all(paths.map((p) => realpath(p).catch(() => p)));
  return [...new Set([...paths.map((p) => resolve(p)), ...real])];
}

/**
 * Build the deny-list for `home` and the protected paths. Each root is kept in its written and its
 * real form, so `/var/…` and `/private/var/…` on macOS both match.
 */
export async function buildDenyList(input: {
  readonly home: string;
  readonly protectedPaths: readonly string[];
}): Promise<DenyList> {
  const dirs = await withRealForm([
    ...HOME_SECRET_DIRS.map((d) => join(input.home, d)),
    ...input.protectedPaths,
  ]);
  const files = await withRealForm(HOME_SECRET_FILES.map((f) => join(input.home, f)));
  return { dirs, files };
}

/** Why an absolute path is never readable, or undefined when the deny-list does not cover it. */
export function deniedReason(path: string, deny: DenyList): string | undefined {
  const refused = `${path} is a secret path and is never readable.`;
  if (isSecretPath(path)) return refused;
  if (path.split(sep).includes(".git")) return refused;
  if (deny.files.includes(path)) return refused;
  if (deny.dirs.some((dir) => isWithin(dir, path))) return refused;
  return undefined;
}

export type OutsideResolution =
  | { readonly kind: "refused"; readonly reason: string }
  | ({ readonly kind: "request" } & Omit<OutsideReadRequestDetails, "kind">)
  | { readonly kind: "allowed"; readonly path: string; readonly isDirectory: boolean };

/**
 * Resolve an outside path. Order: deny-list on the expanded path, real path, deny-list on the real
 * path (a symlink cannot launder a secret), paths inside the repo checkout, then the grants. Inside
 * the checkout, git-ignored paths (node_modules, build output) are allowed without a grant, since no
 * commit holds them; everything else there is refused toward the repo-relative tools.
 * `dir` of a request is the folder itself for a directory and the parent folder for a file.
 */
export async function resolveOutsidePath(input: {
  readonly raw: string;
  readonly access: OutsideAccess;
  /** The repository checkout; outside paths into it are refused. */
  readonly repoPath: string;
}): Promise<OutsideResolution> {
  const { raw, access } = input;
  if (raw.includes("\0")) return { kind: "refused", reason: "Path contains a NUL byte." };
  const deny = await buildDenyList(access);
  const expanded = expandOutsidePath(raw, access.home);
  const lexical = deniedReason(expanded, deny);
  if (lexical !== undefined) return { kind: "refused", reason: lexical };
  let real: string;
  let isDirectory: boolean;
  try {
    real = await realpath(expanded);
    isDirectory = (await stat(real)).isDirectory();
  } catch {
    return { kind: "refused", reason: `${raw} does not exist.` };
  }
  const denied = deniedReason(real, deny);
  if (denied !== undefined) return { kind: "refused", reason: denied };
  const repo = await realpath(input.repoPath).catch(() => resolve(input.repoPath));
  if (isWithin(repo, real)) {
    if (await isIgnored(repo, real)) return { kind: "allowed", path: real, isDirectory };
    return {
      kind: "refused",
      reason: `${raw} is inside the repository; use a repo-relative path. Only git-ignored paths there, like node_modules, are read by absolute path.`,
    };
  }
  if (access.grants.some((grant) => isWithin(grant, real))) {
    return { kind: "allowed", path: real, isDirectory };
  }
  return { kind: "request", path: raw, dir: isDirectory ? real : dirname(real) };
}

/** True when git ignores `path` in the `repo` checkout. Any git failure counts as not ignored. */
async function isIgnored(repo: string, path: string): Promise<boolean> {
  const result = await capture({
    argv: safeGitArgv("check-ignore", ["--quiet", "--", relative(repo, path)]),
    cwd: repo,
    maxStdoutBytes: 4096,
    timeoutMs: 5000,
    context: BACKGROUND_CONTEXT,
  });
  return result.kind === "exited" && result.exitCode === 0;
}

/** Text of the result that asks for approval; the model must stop and wait. */
function outsideRequestText(dir: string): string {
  return (
    `Reading ${dir} needs the user's approval. Stop here and wait; the user sees an Allow / Deny ` +
    "card, and their answer arrives as the next message."
  );
}

/** The result that asks the user to allow `dir`; `terminate` ends the run after this round. */
export function outsideRequest(
  path: string,
  dir: string,
): ToolExecutionResult<OutsideReadRequestDetails> {
  return {
    output: [{ type: "text", text: outsideRequestText(dir) }],
    details: { kind: OUTSIDE_READ_REQUEST_KIND, path, dir },
    control: { terminate: true },
  };
}

/**
 * rg `--glob` exclusions for the name-based secrets (`isSecretPath` names and `.git`), at any depth.
 * `id_*` drops `id_*.pub` too, which is stricter than `isSecretPath`.
 */
export const RG_SECRET_GLOBS: readonly string[] = [
  ".git",
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "id_*",
].flatMap((glob) => ["--glob", `!${glob}`]);

/**
 * A deny-list folder or file inside `dir`, or undefined. rg globs cannot anchor an absolute path,
 * so a search over a folder that holds one is refused instead of filtered.
 */
export function deniedWithin(dir: string, deny: DenyList): string | undefined {
  return [...deny.dirs, ...deny.files].find((entry) => isWithin(dir, entry));
}
