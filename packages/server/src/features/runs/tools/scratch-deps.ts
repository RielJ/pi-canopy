/**
 * Dependencies for a new scratch worktree. A `git worktree add` checkout holds no node_modules, so
 * the repo's test and typecheck commands could not run there. Once, at creation:
 *
 * 1. With a known lockfile, install offline from the package manager's local store. No network,
 *    and the worktree gets its own node_modules, so a test run cannot touch the user's checkout.
 * 2. When that fails, or there is no lockfile, link the checkout's node_modules into the worktree
 *    for every folder with a tracked package.json. Commands then share the checkout's installed
 *    packages, which may be newer or older than the worktree's commit.
 *
 * A build worktree passes `link: false`: its agent writes, and `pnpm add` through a link would
 * change the user's checkout. A failed install is reported instead, for the agent to install.
 */
import { lstat, rm, stat, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { capture } from "./exec";
import { safeGitArgv } from "./git-safety";

export type DependencyOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "installed"; readonly manager: string }
  | { readonly kind: "linked"; readonly count: number; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string };

/** Runs one install command; injected by tests so they need no package manager or store. */
export type RunInstall = (input: {
  readonly argv: readonly [string, ...string[]];
  readonly cwd: string;
  readonly context: Context;
}) => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;

type Installer = {
  readonly lockfile: string;
  readonly manager: string;
  readonly argv: readonly [string, ...string[]];
};

/** Lockfiles with an offline, lockfile-exact install, in the order they are checked. */
const INSTALLERS: readonly Installer[] = [
  {
    lockfile: "pnpm-lock.yaml",
    manager: "pnpm",
    argv: ["pnpm", "install", "--offline", "--frozen-lockfile"],
  },
  { lockfile: "package-lock.json", manager: "npm", argv: ["npm", "ci", "--offline"] },
];

/** Lockfile names `prepareDependencies` installs from; a scratch move that changes one reinstalls. */
export const LOCKFILES: readonly string[] = INSTALLERS.map(({ lockfile }) => lockfile);

const INSTALL_TIMEOUT_MS = 180_000;

/** The real installer: the command's last stderr line is the reason on failure. */
export const runInstall: RunInstall = async ({ argv, cwd, context }) => {
  const result = await capture({
    argv,
    cwd,
    maxStdoutBytes: 16 * 1024 * 1024,
    timeoutMs: INSTALL_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed") return { ok: false, reason: result.message };
  if (result.exitCode === 0) return { ok: true };
  const lines = result.stderr.trim().split("\n");
  return { ok: false, reason: lines.at(-1) ?? `exit code ${result.exitCode}` };
};

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );
}

/** Folders (repo-relative, "." for the root) that hold a tracked package.json. */
async function packageDirs(worktree: string, context: Context): Promise<string[]> {
  const listed = await capture({
    argv: safeGitArgv("ls-files", ["-z"]),
    cwd: worktree,
    maxStdoutBytes: 64 * 1024 * 1024,
    timeoutMs: 30_000,
    context,
  });
  if (listed.kind !== "exited" || listed.exitCode !== 0) return [];
  return listed.stdout
    .toString("utf8")
    .split("\0")
    .filter((file) => file === "package.json" || file.endsWith("/package.json"))
    .map((file) => dirname(file));
}

/** Replace each package folder's node_modules with a link to the checkout's; returns the count. */
async function linkFromCheckout(input: {
  readonly checkout: string;
  readonly worktree: string;
  readonly dirs: readonly string[];
}): Promise<number> {
  let count = 0;
  for (const dir of input.dirs) {
    const source = join(input.checkout, dir, "node_modules");
    const target = join(input.worktree, dir, "node_modules");
    // A failed install can leave a partial folder; rm removes a link itself, never its target.
    await rm(target, { recursive: true, force: true });
    if (!(await isDirectory(source))) continue;
    await symlink(source, target, "dir");
    count += 1;
  }
  return count;
}

export async function prepareDependencies(input: {
  /** The user's checkout, whose node_modules are linked when an install is not possible. */
  readonly checkout: string;
  readonly worktree: string;
  readonly context: Context;
  readonly run?: RunInstall;
  /** `false` for a build worktree: report a failed install instead of linking. Default `true`. */
  readonly link?: boolean;
}): Promise<DependencyOutcome> {
  const { checkout, worktree, context } = input;
  const dirs = await packageDirs(worktree, context);
  if (dirs.length === 0) return { kind: "none" };
  const link = async (reason: string): Promise<DependencyOutcome> => {
    if (input.link === false) {
      // A failed install can leave a partial folder; the agent's own install starts clean.
      for (const dir of dirs) {
        await rm(join(worktree, dir, "node_modules"), { recursive: true, force: true });
      }
      return { kind: "failed", reason };
    }
    return { kind: "linked", count: await linkFromCheckout({ checkout, worktree, dirs }), reason };
  };

  let installer: Installer | undefined;
  for (const candidate of INSTALLERS) {
    if (await exists(join(worktree, candidate.lockfile))) {
      installer = candidate;
      break;
    }
  }
  if (installer === undefined) return link("no lockfile");
  const installed = await (input.run ?? runInstall)({
    argv: installer.argv,
    cwd: worktree,
    context,
  });
  if (installed.ok) return { kind: "installed", manager: installer.manager };
  // The command without its last flag reads well enough: "pnpm install --offline failed: …".
  return link(`${installer.argv.slice(0, 3).join(" ")} failed: ${installed.reason}`);
}

/**
 * One line for the model about the worktree's dependencies, or undefined when there are none.
 * `lead` says what just happened to the worktree, e.g. "scratch worktree created".
 */
export function dependencyNotice(
  outcome: DependencyOutcome,
  lead = "scratch worktree created",
): string | undefined {
  switch (outcome.kind) {
    case "none":
      return undefined;
    case "installed":
      return `[${lead}; dependencies installed offline with ${outcome.manager}]`;
    case "linked":
      return outcome.count === 0
        ? `[${lead}; no dependencies (${outcome.reason}, and the checkout has no node_modules)]`
        : `[${lead}; ${outcome.reason}, so node_modules is linked from the user's checkout and may not match this commit]`;
    case "failed":
      return `[${lead}; dependencies not installed (${outcome.reason}). Install them before running the repo's scripts.]`;
    default: {
      const _exhaustive: never = outcome;
      return String(_exhaustive);
    }
  }
}
