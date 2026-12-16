/**
 * Private copies of pi releases for hosts to import from (SP10). `pi update` prunes old release
 * folders, and a host whose release disappears fails its next lazy import (the first call to a
 * provider it had not used, any extension it had not loaded). So hosts never import from
 * `~/.pi/agent/install/releases/<v>`: the server clones the release into
 * `<dataDir>/pi-runtime/<v>/` and deletes a clone once no host uses it.
 */
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Written last into a finished snapshot; a folder without it is an interrupted copy. */
const COMPLETE_MARKER = ".canopy-snapshot-complete";

export function snapshotsDir(dataDir: string): string {
  return join(dataDir, "pi-runtime");
}

/**
 * The snapshot of `releaseDir` for `version`, copying it the first time. `cp -c` clones on APFS
 * (2.5 s and almost no disk for the 162 MB release); other filesystems fall back to `cp -R`.
 * Symlinks inside the release stay symlinks.
 */
export async function snapshotRelease(options: {
  dataDir: string;
  releaseDir: string;
  version: string;
}): Promise<string> {
  const root = snapshotsDir(options.dataDir);
  const target = join(root, options.version);
  if (existsSync(join(target, COMPLETE_MARKER))) return target;

  mkdirSync(root, { recursive: true });
  // `~/.pi` is often a symlink into dotfiles; copy the real folder, not the link.
  const source = realpathSync(options.releaseDir);
  const staging = join(root, `.${options.version}.${process.pid}.${Date.now()}`);
  try {
    await copyTree(source, staging);
    writeFileSync(join(staging, COMPLETE_MARKER), "");
    // An interrupted earlier copy may sit at `target`; a finished one cannot (checked above,
    // and only this process writes snapshots).
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return target;
}

async function copyTree(source: string, destination: string): Promise<void> {
  try {
    await run("cp", ["-cR", source, destination]);
  } catch {
    rmSync(destination, { recursive: true, force: true });
    await run("cp", ["-R", source, destination]);
  }
}

/** Deletes every snapshot (and interrupted copy) not in `inUse`. Returns the removed folders. */
export function pruneSnapshots(dataDir: string, inUse: ReadonlySet<string>): string[] {
  const root = snapshotsDir(dataDir);
  if (!existsSync(root)) return [];
  const removed: string[] = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    if (inUse.has(path)) continue;
    rmSync(path, { recursive: true, force: true });
    removed.push(path);
  }
  return removed;
}
