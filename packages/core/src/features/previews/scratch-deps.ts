/**
 * Dependencies for a preview's scratch worktree, which `git worktree add` leaves without any:
 *
 * 1. With a known lockfile, an install from the package manager's local store, without network.
 * 2. When that fails, or there is no lockfile, links to the checkout's `node_modules` for every
 *    folder with a tracked `package.json`. Those packages may differ from the commit's.
 */
import { lstat, rm, stat, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runGit } from "@/lib/git/run-git";
import { previewEnv, spawnPreview } from "./preview-process";

const INSTALLERS = [
  { lockfile: "bun.lock", command: "bun install --offline --frozen-lockfile" },
  { lockfile: "pnpm-lock.yaml", command: "pnpm install --offline --frozen-lockfile" },
  { lockfile: "package-lock.json", command: "npm ci --offline" },
] as const;

/** A scratch worktree that moves between commits installs again only when one of these changed. */
export const LOCKFILES: readonly string[] = INSTALLERS.map(({ lockfile }) => lockfile);

const INSTALL_TIMEOUT_MS = 180_000;

async function isPresent(path: string): Promise<boolean> {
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

/** Folders, relative to the worktree, that hold a tracked `package.json`. */
async function packageDirs(worktree: string): Promise<string[]> {
  const args = ["ls-files", "-z", "--", "package.json", "**/package.json"];
  const listed = await runGit({ cwd: worktree, args });
  if (listed.kind !== "ok") return [];
  return listed.stdout
    .split("\0")
    .filter((file) => file !== "")
    .map(dirname);
}

/** True when the install worked. An abort or the timeout stops the installer's whole group. */
async function install(input: {
  readonly command: string;
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly log: (line: string) => void;
}): Promise<boolean> {
  const either = AbortSignal.any([input.signal, AbortSignal.timeout(INSTALL_TIMEOUT_MS)]);
  if (either.aborted) return false;
  input.log(`[pi-canopy] ${input.command}`);
  const process = spawnPreview({
    command: input.command,
    cwd: input.cwd,
    env: previewEnv(),
    onLine: input.log,
  });
  const stop = (): void => void process.stop();
  either.addEventListener("abort", stop, { once: true });
  const exit = await process.exited;
  either.removeEventListener("abort", stop);
  await process.stop();
  return exit.code === 0;
}

/** Throws when `signal` aborted, so a stopped preview never goes on to start its command. */
export async function prepareDependencies(input: {
  /** The user's checkout. */
  readonly checkout: string;
  readonly worktree: string;
  readonly signal: AbortSignal;
  readonly log: (line: string) => void;
}): Promise<void> {
  const { checkout, worktree, signal, log } = input;
  const dirs = await packageDirs(worktree);
  if (dirs.length === 0) return;

  // A link from an earlier commit points at the checkout: an install through it would change that.
  for (const dir of dirs) {
    const modules = join(worktree, dir, "node_modules");
    const isLink = await lstat(modules).then(
      (found) => found.isSymbolicLink(),
      () => false,
    );
    if (isLink) await rm(modules);
  }

  for (const { lockfile, command } of INSTALLERS) {
    if (!(await isPresent(join(worktree, lockfile)))) continue;
    if (await install({ command, cwd: worktree, signal, log })) return;
    signal.throwIfAborted();
    log("[pi-canopy] The offline install failed");
    break;
  }

  let linked = 0;
  for (const dir of dirs) {
    const source = join(checkout, dir, "node_modules");
    const target = join(worktree, dir, "node_modules");
    // A failed install can leave a partial folder.
    await rm(target, { recursive: true, force: true });
    if (!(await isDirectory(source))) continue;
    await symlink(source, target, "dir");
    linked += 1;
  }
  log(
    linked === 0
      ? "[pi-canopy] No dependencies: the checkout has no node_modules either"
      : "[pi-canopy] Using the checkout's node_modules, which may not match this commit",
  );
}
